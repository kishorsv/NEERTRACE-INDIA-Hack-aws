import crypto from 'crypto';

export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Bounded in-memory TTL cache with prefix invalidation for hot public read endpoints.
 */
export class TtlCache<T = unknown> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 250) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU insertion order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (ttlMs <= 0) return;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  name: string;
  failureThreshold?: number;
  resetTimeoutMs?: number;
}

export class CircuitOpenError extends Error {
  readonly breakerName: string;
  readonly retryAfterMs: number;

  constructor(breakerName: string, retryAfterMs: number) {
    super(`Service circuit '${breakerName}' is temporarily open; retry in ${Math.ceil(retryAfterMs / 1000)}s.`);
    this.name = 'CircuitOpenError';
    this.breakerName = breakerName;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Circuit breaker for unreliable external providers (Gemini API, Overpass OSM).
 */
export class CircuitBreaker {
  readonly name: string;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private state: CircuitState = 'CLOSED';
  private consecutiveFailures = 0;
  private openedAt = 0;
  private halfOpenProbeInFlight = false;
  private totalTrips = 0;

  constructor(options: CircuitBreakerOptions) {
    this.name = options.name;
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
    this.resetTimeoutMs = Math.max(500, options.resetTimeoutMs ?? 30_000);
  }

  getState(): CircuitState {
    if (this.state === 'OPEN' && Date.now() - this.openedAt >= this.resetTimeoutMs) {
      return 'HALF_OPEN';
    }
    return this.state;
  }

  snapshot() {
    return {
      name: this.name,
      state: this.getState(),
      consecutiveFailures: this.consecutiveFailures,
      totalTrips: this.totalTrips,
      resetTimeoutMs: this.resetTimeoutMs,
    };
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const currentState = this.getState();
    if (currentState === 'OPEN') {
      const remaining = Math.max(0, this.resetTimeoutMs - (Date.now() - this.openedAt));
      throw new CircuitOpenError(this.name, remaining);
    }

    if (currentState === 'HALF_OPEN') {
      if (this.halfOpenProbeInFlight) {
        throw new CircuitOpenError(this.name, 1000);
      }
      this.state = 'HALF_OPEN';
      this.halfOpenProbeInFlight = true;
    }

    try {
      const result = await fn();
      this.consecutiveFailures = 0;
      this.state = 'CLOSED';
      this.halfOpenProbeInFlight = false;
      return result;
    } catch (err) {
      this.halfOpenProbeInFlight = false;
      this.consecutiveFailures++;
      if (this.state === 'HALF_OPEN' || this.consecutiveFailures >= this.failureThreshold) {
        if (this.state !== 'OPEN') {
          this.totalTrips++;
        }
        this.state = 'OPEN';
        this.openedAt = Date.now();
      }
      throw err;
    }
  }
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (err: unknown) => boolean;
}

/**
 * Exponential backoff with full jitter to avoid thundering-herd retries.
 */
export async function withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const baseDelayMs = Math.max(10, options.baseDelayMs ?? 150);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 2500);
  const shouldRetry = options.shouldRetry ?? (() => true);

  let attempt = 0;
  let lastError: unknown;

  while (attempt <= maxRetries) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries || !shouldRetry(err)) {
        break;
      }
      const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
      const jitter = Math.floor(Math.random() * Math.max(1, exp * 0.4));
      await new Promise((resolve) => setTimeout(resolve, exp + jitter));
      attempt++;
    }
  }

  throw lastError;
}

export interface QueuedJobResult<T> {
  id: string;
  result: T;
}

interface InternalJob<T> {
  id: string;
  dedupeKey?: string;
  run: () => Promise<T>;
  resolve: (val: T) => void;
  reject: (err: unknown) => void;
}

/**
 * Bounded async worker queue with in-flight deduplication so heavy background/AI tasks
 * do not overwhelm memory or external upstream quotas.
 */
export class BackgroundJobQueue {
  private readonly concurrency: number;
  private readonly maxQueueSize: number;
  private readonly queue: Array<InternalJob<unknown>> = [];
  private readonly inFlightByKey = new Map<string, Promise<unknown>>();
  private activeCount = 0;
  private completedCount = 0;
  private failedCount = 0;

  constructor(options: { concurrency?: number; maxQueueSize?: number } = {}) {
    this.concurrency = Math.max(1, options.concurrency ?? 4);
    this.maxQueueSize = Math.max(10, options.maxQueueSize ?? 200);
  }

  enqueue<T>(run: () => Promise<T>, dedupeKey?: string): Promise<T> {
    if (dedupeKey && this.inFlightByKey.has(dedupeKey)) {
      return this.inFlightByKey.get(dedupeKey) as Promise<T>;
    }

    if (this.queue.length >= this.maxQueueSize) {
      return Promise.reject(new Error('Background task queue is saturated; please retry shortly.'));
    }

    const promise = new Promise<T>((resolve, reject) => {
      this.queue.push({
        id: `job-${crypto.randomUUID().slice(0, 8)}`,
        dedupeKey,
        run,
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      this.drain();
    });

    if (dedupeKey) {
      this.inFlightByKey.set(dedupeKey, promise);
      promise.finally(() => {
        this.inFlightByKey.delete(dedupeKey);
      }).catch(() => undefined);
    }

    return promise;
  }

  private drain(): void {
    while (this.activeCount < this.concurrency && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.activeCount++;
      next
        .run()
        .then((res) => {
          this.completedCount++;
          this.activeCount--;
          next.resolve(res);
          this.drain();
        })
        .catch((err) => {
          this.failedCount++;
          this.activeCount--;
          next.reject(err);
          this.drain();
        });
    }
  }

  stats() {
    return {
      concurrency: this.concurrency,
      activeCount: this.activeCount,
      queuedDepth: this.queue.length,
      deduplicatedInFlight: this.inFlightByKey.size,
      completedCount: this.completedCount,
      failedCount: this.failedCount,
    };
  }
}

/**
 * Rolling latency & HTTP telemetry tracker for production monitoring (Cloud Monitoring / Cloud Logging).
 */
export class MetricsRegistry {
  private readonly startedAt = Date.now();
  private readonly samples: number[] = [];
  private readonly maxSamples: number;
  private activeRequests = 0;
  private peakConcurrentRequests = 0;
  private totalRequests = 0;
  private status2xx = 0;
  private status4xx = 0;
  private status5xx = 0;
  private authErrors = 0;
  private rateLimitHits = 0;
  private timeoutErrors = 0;
  private dbQueries = 0;
  private dbLatencyTotalMs = 0;
  private dbMaxLatencyMs = 0;

  constructor(maxSamples = 2000) {
    this.maxSamples = Math.max(100, maxSamples);
  }

  beginRequest(): void {
    this.activeRequests++;
    this.totalRequests++;
    if (this.activeRequests > this.peakConcurrentRequests) {
      this.peakConcurrentRequests = this.activeRequests;
    }
  }

  endRequest(statusCode: number, durationMs: number): void {
    if (this.activeRequests > 0) this.activeRequests--;
    if (this.samples.length >= this.maxSamples) {
      this.samples.shift();
    }
    this.samples.push(Math.max(0, durationMs));

    if (statusCode >= 500) {
      this.status5xx++;
    } else if (statusCode >= 400) {
      this.status4xx++;
      if (statusCode === 401 || statusCode === 403) this.authErrors++;
      if (statusCode === 429) this.rateLimitHits++;
    } else {
      this.status2xx++;
    }
  }

  recordTimeout(): void {
    this.timeoutErrors++;
  }

  recordDbLatency(durationMs: number): void {
    this.dbQueries++;
    this.dbLatencyTotalMs += durationMs;
    if (durationMs > this.dbMaxLatencyMs) this.dbMaxLatencyMs = durationMs;
  }

  private percentile(sorted: number[], pct: number): number {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
    return Number(sorted[idx].toFixed(2));
  }

  snapshot() {
    const sorted = [...this.samples].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const mem = process.memoryUsage();
    return {
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      requests: {
        total: this.totalRequests,
        activeConcurrent: this.activeRequests,
        peakConcurrent: this.peakConcurrentRequests,
        status2xx: this.status2xx,
        status4xx: this.status4xx,
        status5xx: this.status5xx,
        authErrors: this.authErrors,
        rateLimitHits: this.rateLimitHits,
        timeoutErrors: this.timeoutErrors,
      },
      latencyMs: {
        sampleSize: sorted.length,
        avg: sorted.length > 0 ? Number((sum / sorted.length).toFixed(2)) : 0,
        p50: this.percentile(sorted, 50),
        p95: this.percentile(sorted, 95),
        p99: this.percentile(sorted, 99),
      },
      database: {
        measuredQueries: this.dbQueries,
        avgLatencyMs: this.dbQueries > 0 ? Number((this.dbLatencyTotalMs / this.dbQueries).toFixed(2)) : 0,
        maxLatencyMs: Number(this.dbMaxLatencyMs.toFixed(2)),
      },
      runtime: {
        rssMb: Number((mem.rss / 1048576).toFixed(1)),
        heapUsedMb: Number((mem.heapUsed / 1048576).toFixed(1)),
        heapTotalMb: Number((mem.heapTotal / 1048576).toFixed(1)),
      },
    };
  }
}
