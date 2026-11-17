import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';

const loadDbPath = path.resolve(process.cwd(), 'data', `load-test-neertrace-${Date.now()}.db`);
process.env.NEERTRACE_DB_PATH = loadDbPath;
process.env.NODE_ENV = 'test';

const { createApp } = await import('../../server');
const { attachRealtimeWebSocket, closeRealtimeWebSocket } = await import('../../server/realtime');
const { db } = await import('../../server/db');

interface TierResult {
  vus: number;
  requestsPerVu: number;
  totalRequests: number;
  durationSec: number;
  rps: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  ok2xx: number;
  rateLimited429: number;
  error5xx: number;
  otherErrors: number;
  serverApiP95Ms: number;
  serverDbAvgMs: number;
  rssMb: number;
}

function percentile(sorted: number[], pct: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function run() {
  const app = createApp();
  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  attachRealtimeWebSocket(server);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
  const wsClients: WebSocket[] = [];

  try {
    // 1. Login Ops Manager for metrics polling + Register 20 distinct test citizens for realistic user pools
    const opsLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'raghavendra.ops@neertrace.in', password: 'Neertrace@2026' }),
    });
    const opsToken = ((await opsLoginRes.json()) as { token: string }).token;

    const citizenTokens: string[] = [];
    for (let i = 0; i < 20; i++) {
      const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `Load Citizen ${i}`,
          email: `load.citizen.${i}@mysuru.in`,
          password: 'Password123!',
          ward: 'Ward 24 - Devaraja',
        }),
      });
      const regJson = (await regRes.json()) as { token?: string };
      if (regJson.token) citizenTokens.push(regJson.token);
    }

    // 2. Maintain 25 concurrent WebSocket subscribers during load test
    for (let i = 0; i < 25; i++) {
      const ws = new WebSocket(wsUrl);
      ws.on('error', () => {
        // ignore transient close during teardown
      });
      wsClients.push(ws);
    }
    await new Promise((r) => setTimeout(r, 150));

    // Warm up public read caches once
    await fetch(`${baseUrl}/api/v1/water-points?limit=25`);
    await fetch(`${baseUrl}/api/v1/analytics/overview`);

    // Progressive VU tiers: 10, 50, 100, 250, 500 concurrent virtual users
    const tiers: Array<{ vus: number; requestsPerVu: number }> = [
      { vus: 10, requestsPerVu: 10 },
      { vus: 50, requestsPerVu: 6 },
      { vus: 100, requestsPerVu: 4 },
      { vus: 250, requestsPerVu: 3 },
      { vus: 500, requestsPerVu: 2 },
    ];

    const results: TierResult[] = [];
    const wpIds = ['wp-mys-01', 'wp-mys-02', 'wp-mys-03', 'wp-mys-04', 'wp-mys-05', 'wp-mys-06'];

    for (const tier of tiers) {
      const latencies: number[] = [];
      let ok2xx = 0;
      let rateLimited429 = 0;
      let error5xx = 0;
      let otherErrors = 0;

      const tStart = performance.now();

      await Promise.all(
        Array.from({ length: tier.vus }, async (_, vuIdx) => {
          const token = citizenTokens[vuIdx % citizenTokens.length];
          for (let step = 0; step < tier.requestsPerVu; step++) {
            const selector = (vuIdx + step) % 12;
            const wpId = wpIds[(vuIdx + step) % wpIds.length];
            const reqStart = performance.now();
            try {
              let res: globalThis.Response;
              if (selector <= 3) {
                res = await fetch(`${baseUrl}/api/v1/water-points?page=1&limit=20`, {
                  headers: { 'Accept-Encoding': 'gzip' },
                });
              } else if (selector <= 5) {
                res = await fetch(`${baseUrl}/api/v1/water-points/${wpId}`);
              } else if (selector <= 7) {
                res = await fetch(`${baseUrl}/api/v1/analytics/overview`);
              } else if (selector <= 9) {
                res = await fetch(`${baseUrl}/api/v1/incidents?page=1&limit=20`);
              } else if (selector === 10) {
                res = await fetch(`${baseUrl}/api/v1/notifications`, {
                  headers: { Authorization: `Bearer ${token}` },
                });
              } else {
                // ~8% authenticated report writes (isolated per VU idempotencyKey to exercise SQLite WAL write path)
                res = await fetch(`${baseUrl}/api/v1/reports`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                  },
                  body: JSON.stringify({
                    waterPointId: wpId,
                    category: 'LOW_FLOW',
                    description: `Load test flow check VU-${vuIdx} step-${step}`,
                    latitude: 12.3078,
                    longitude: 76.6528,
                    idempotencyKey: `lt-${tier.vus}-${vuIdx}-${step}`,
                  }),
                });
              }
              await res.arrayBuffer();
              latencies.push(performance.now() - reqStart);
              if (res.status >= 200 && res.status < 300) ok2xx++;
              else if (res.status === 429) rateLimited429++;
              else if (res.status >= 500) error5xx++;
              else otherErrors++;
            } catch {
              latencies.push(performance.now() - reqStart);
              otherErrors++;
            }
          }
        })
      );

      const durationSec = Math.max(0.001, (performance.now() - tStart) / 1000);
      latencies.sort((a, b) => a - b);
      const totalRequests = tier.vus * tier.requestsPerVu;
      const sumMs = latencies.reduce((a, b) => a + b, 0);

      const metricsRes = await fetch(`${baseUrl}/api/v1/system/metrics`, {
        headers: { Authorization: `Bearer ${opsToken}` },
      });
      const metricsJson = (await metricsRes.json()) as {
        metrics: { latencyMs: { p95: number }; database: { avgLatencyMs: number } };
      };
      const healthRes = await fetch(`${baseUrl}/api/v1/health`);
      const healthJson = (await healthRes.json()) as { runtime: { rssMb: number } };

      results.push({
        vus: tier.vus,
        requestsPerVu: tier.requestsPerVu,
        totalRequests,
        durationSec: Number(durationSec.toFixed(2)),
        rps: Number((totalRequests / durationSec).toFixed(1)),
        avgMs: Number((sumMs / Math.max(1, latencies.length)).toFixed(2)),
        p50Ms: percentile(latencies, 50),
        p95Ms: percentile(latencies, 95),
        p99Ms: percentile(latencies, 99),
        ok2xx,
        rateLimited429,
        error5xx,
        otherErrors,
        serverApiP95Ms: metricsJson.metrics.latencyMs.p95,
        serverDbAvgMs: metricsJson.metrics.database.avgLatencyMs,
        rssMb: healthJson.runtime.rssMb,
      });
    }

    console.log('\n=== NEERTRACE INDIA LOCAL LOAD TEST RESULTS (10 -> 500 VUs, Mixed Read/Write + 25 WS Clients) ===');
    console.table(results);
    console.log('RAW_JSON:', JSON.stringify(results));

    const total5xx = results.reduce((s, r) => s + r.error5xx + r.otherErrors, 0);
    if (total5xx > 0) {
      process.exitCode = 1;
    }
  } finally {
    for (const ws of wsClients) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    closeRealtimeWebSocket();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      db.close();
    } catch {
      // ignore
    }
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${loadDbPath}${suffix}`;
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }
}

run().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
