import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BackgroundJobQueue,
  CircuitBreaker,
  CircuitOpenError,
  MetricsRegistry,
  TtlCache,
  withRetry,
} from './resilience';

test('TtlCache stores, evicts LRU beyond capacity, expires, and invalidates by prefix', async () => {
  const cache = new TtlCache<number>(2);
  cache.set('wp:1', 100, 5000);
  cache.set('other:1', 300, 5000);
  assert.equal(cache.get('wp:1'), 100); // wp:1 becomes MRU; other:1 is LRU
  cache.set('wp:2', 200, 5000); // evicts other:1
  assert.equal(cache.get('other:1'), undefined, 'LRU entry should evict when maxEntries exceeded');
  assert.equal(cache.get('wp:1'), 100);

  cache.clear();
  cache.set('wp:temp', 42, 15);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(cache.get('wp:temp'), undefined, 'Expired entry must return undefined');

  cache.set('wp:3', 99, 5000);
  cache.set('other:2', 500, 5000);
  const removed = cache.invalidatePrefix('wp:');
  assert.equal(removed, 1);
  assert.equal(cache.get('other:2'), 500);
});

test('CircuitBreaker trips OPEN after threshold, rejects fast, and resets via HALF_OPEN', async () => {
  const breaker = new CircuitBreaker({ name: 'test-upstream', failureThreshold: 2, resetTimeoutMs: 550 });

  await assert.rejects(() =>
    breaker.execute(async () => {
      throw new Error('Upstream 503');
    })
  );
  assert.equal(breaker.getState(), 'CLOSED');

  await assert.rejects(() =>
    breaker.execute(async () => {
      throw new Error('Upstream 503 again');
    })
  );
  assert.equal(breaker.getState(), 'OPEN');

  await assert.rejects(
    () => breaker.execute(async () => 'should not run'),
    (err: unknown) => err instanceof CircuitOpenError && err.breakerName === 'test-upstream'
  );

  await new Promise((r) => setTimeout(r, 600));
  assert.equal(breaker.getState(), 'HALF_OPEN');

  const recovered = await breaker.execute(async () => 'recovered-ok');
  assert.equal(recovered, 'recovered-ok');
  assert.equal(breaker.getState(), 'CLOSED');
});

test('withRetry retries transient errors with backoff and respects non-retryable predicate', async () => {
  let attempts = 0;
  const val = await withRetry(
    async () => {
      attempts++;
      if (attempts < 3) throw new Error('429 rate limited');
      return 'ok';
    },
    { maxRetries: 3, baseDelayMs: 12, maxDelayMs: 30 }
  );
  assert.equal(val, 'ok');
  assert.equal(attempts, 3);

  let nonRetryAttempts = 0;
  await assert.rejects(() =>
    withRetry(
      async () => {
        nonRetryAttempts++;
        throw new Error('400 bad request');
      },
      { maxRetries: 3, baseDelayMs: 10, shouldRetry: (e) => !(e instanceof Error && e.message.includes('400')) }
    )
  );
  assert.equal(nonRetryAttempts, 1);
});

test('BackgroundJobQueue bounds concurrency and deduplicates identical in-flight keys', async () => {
  const queue = new BackgroundJobQueue({ concurrency: 2, maxQueueSize: 10 });
  let executions = 0;

  const task = async () => {
    executions++;
    await new Promise((r) => setTimeout(r, 25));
    return `done-${executions}`;
  };

  const [a, b, c] = await Promise.all([
    queue.enqueue(task, 'same-key'),
    queue.enqueue(task, 'same-key'),
    queue.enqueue(async () => 'independent', 'other-key'),
  ]);

  assert.equal(a, b);
  assert.equal(executions, 1, 'In-flight dedupe key must share single execution');
  assert.equal(c, 'independent');
  assert.equal(queue.stats().activeCount, 0);
});

test('MetricsRegistry computes accurate concurrency and p50/p95/p99 latency percentiles', () => {
  const metrics = new MetricsRegistry(100);
  const latencies = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  for (const ms of latencies) {
    metrics.beginRequest();
    metrics.endRequest(200, ms);
  }
  metrics.beginRequest();
  metrics.endRequest(500, 200);
  metrics.recordDbLatency(4.2);

  const snap = metrics.snapshot();
  assert.equal(snap.requests.total, 11);
  assert.equal(snap.requests.status2xx, 10);
  assert.equal(snap.requests.status5xx, 1);
  assert.ok(snap.latencyMs.p50 >= 50 && snap.latencyMs.p50 <= 60);
  assert.ok(snap.latencyMs.p95 >= 100);
  assert.equal(snap.database.measuredQueries, 1);
});
