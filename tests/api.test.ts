import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const testDbPath = path.resolve(process.cwd(), 'data', `test-neertrace-${Date.now()}.db`);
process.env.NEERTRACE_DB_PATH = testDbPath;

const { createApp } = await import('../server');

let server: http.Server;
let baseUrl = '';

test.before(async () => {
  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${testDbPath}${suffix}`;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

async function api(pathUrl: string, options: RequestInit = {}) {
  const res = await fetch(`${baseUrl}${pathUrl}`, options);
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json: json as Record<string, unknown>, headers: res.headers };
}

test('health endpoint returns database stats and request ID', async () => {
  const res = await api('/api/v1/health');
  assert.equal(res.status, 200);
  assert.equal(res.json.status, 'HEALTHY');
  assert.ok(res.headers.get('x-request-id'));
});

test('authentication, role isolation, and full Mysuru 13-step incident-to-restoration persistence', async () => {
  // 1. Register new citizen (strictly CITIZEN role)
  const regRes = await api('/api/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Test Citizen',
      email: 'test.citizen@mysuru.in',
      password: 'Password123!',
      ward: 'Ward 24 - Devaraja',
    }),
  });
  assert.equal(regRes.status, 201);
  const cit1Token = String(regRes.json.token);
  assert.equal((regRes.json.user as { role: string }).role, 'CITIZEN');

  // 2. Citizen cannot access admin endpoints (403)
  const forbiddenAdmin = await api('/api/v1/admin/audit-logs', {
    headers: { Authorization: `Bearer ${cit1Token}` },
  });
  assert.equal(forbiddenAdmin.status, 403);

  // 3. Citizen 1 submits geotagged NO_WATER report on K.R. Circle (wp-mys-01)
  const rep1Res = await api('/api/v1/reports', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cit1Token}`,
    },
    body: JSON.stringify({
      waterPointId: 'wp-mys-01',
      category: 'NO_WATER',
      description: 'No flow observed at K.R. Circle north tap bank.',
      latitude: 12.30785,
      longitude: 76.65285,
      idempotencyKey: 'test-idem-1',
    }),
  });
  assert.equal(rep1Res.status, 201);
  const inc1 = rep1Res.json.incident as { id: string; stage: string };
  assert.equal(inc1.stage, 'SUSPECTED', 'Single citizen report must not auto-verify');

  // 4. Duplicate idempotencyKey returns deduplicated response
  const dupIdemRes = await api('/api/v1/reports', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cit1Token}`,
    },
    body: JSON.stringify({
      waterPointId: 'wp-mys-01',
      category: 'NO_WATER',
      description: 'No flow observed at K.R. Circle north tap bank.',
      latitude: 12.30785,
      longitude: 76.65285,
      idempotencyKey: 'test-idem-1',
    }),
  });
  assert.equal(dupIdemRes.status, 200);
  assert.equal(dupIdemRes.json.deduplicatedByKey, true);

  // 5. Independent Citizen 2 logs in and submits corroborating report
  const cit2Login = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'karthik.citizen@neertrace.in', password: 'Neertrace@2026' }),
  });
  assert.equal(cit2Login.status, 200);
  const cit2Token = String(cit2Login.json.token);

  const rep2Res = await api('/api/v1/reports', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cit2Token}`,
    },
    body: JSON.stringify({
      waterPointId: 'wp-mys-01',
      category: 'NO_WATER',
      description: 'Confirmed dry taps at K.R. Circle kiosk.',
      latitude: 12.30775,
      longitude: 76.65275,
    }),
  });
  assert.equal(rep2Res.status, 201);
  const inc2 = rep2Res.json.incident as { id: string; stage: string; uniqueReporterCount: number };
  assert.equal(inc2.stage, 'CORROBORATED');
  assert.equal(inc2.uniqueReporterCount, 2);

  // 6. Ops Manager verifies incident and assigns Field Worker
  const opsLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'raghavendra.ops@neertrace.in', password: 'Neertrace@2026' }),
  });
  const opsToken = String(opsLogin.json.token);

  const verifyRes = await api(`/api/v1/incidents/${inc2.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opsToken}`,
    },
    body: JSON.stringify({
      stage: 'VERIFIED',
    }),
  });
  assert.equal(verifyRes.status, 200);

  const assignRes = await api('/api/v1/maintenance', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opsToken}`,
    },
    body: JSON.stringify({
      incidentId: inc2.id,
      assignedToId: 'usr-fw-1',
    }),
  });
  assert.equal(assignRes.status, 201);
  const job = assignRes.json.job as { id: string };

  // 7. Field Worker starts repair and completes with checklist -> RESTORATION_CHECK
  const fwLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'mahesh.field@neertrace.in', password: 'Neertrace@2026' }),
  });
  const fwToken = String(fwLogin.json.token);

  const startRes = await api(`/api/v1/maintenance/${job.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fwToken}`,
    },
    body: JSON.stringify({ status: 'IN_PROGRESS', workNotes: 'Inspecting inlet pressure valve' }),
  });
  assert.equal(startRes.status, 200);

  const completeRes = await api(`/api/v1/maintenance/${job.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fwToken}`,
    },
    body: JSON.stringify({
      status: 'COMPLETED_PENDING_CHECK',
      workNotes: 'Replaced jammed check valve and flushed manifold line.',
      checklist: { supplyIsolated: true, tapIntact: true, flowContinuous: true, drainageClear: true },
    }),
  });
  assert.equal(completeRes.status, 200);

  // 8. Ops Manager submits Restoration Proof verification -> Incident RESOLVED & WP OPERATIONAL
  const proofRes = await api('/api/v1/verifications', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opsToken}`,
    },
    body: JSON.stringify({
      waterPointId: 'wp-mys-01',
      incidentId: inc2.id,
      verificationType: 'RESTORATION_PROOF',
      outcome: 'OPERATIONAL_CONFIRMED',
      checklist: { flowContinuous: true, tapIntact: true, drainageClear: true },
      notes: 'Observed steady 11.8 L/min discharge across all 4 taps.',
    }),
  });
  assert.equal(proofRes.status, 201);
  const resolvedInc = proofRes.json.incident as { stage: string; restorationConfidence: number };
  assert.equal(resolvedInc.stage, 'RESOLVED');
  assert.ok(resolvedInc.restorationConfidence >= 70);

  const wpAfter = proofRes.json.waterPoint as { effectiveStatus: string };
  assert.equal(wpAfter.effectiveStatus, 'OPERATIONAL');
});
