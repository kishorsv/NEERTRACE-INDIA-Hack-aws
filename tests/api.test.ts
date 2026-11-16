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

test('background 500m proximity check persists push notification for field worker on entry and deduplicates', async () => {
  const fwLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'mahesh.field@neertrace.in', password: 'Neertrace@2026' }),
  });
  assert.equal(fwLogin.status, 200);
  const fwToken = String(fwLogin.json.token);

  // 1. Outside 500m (at K.R. Circle ~817m from Suburb Bus Stand HIGH incident)
  const farCheck = await api('/api/v1/notifications/proximity-check', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fwToken}`,
    },
    body: JSON.stringify({
      latitude: 12.3078,
      longitude: 76.6528,
      insideIncidentIds: [],
    }),
  });
  assert.equal(farCheck.status, 200);
  assert.equal((farCheck.json.triggeredAlerts as unknown[]).length, 0);
  assert.equal(farCheck.json.persistedNotificationsCount, 0);

  // 2. Enter within 500m of Suburb KSRTC Bus Stand Standpost (~110m away)
  const enterCheck = await api('/api/v1/notifications/proximity-check', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fwToken}`,
    },
    body: JSON.stringify({
      latitude: 12.3125,
      longitude: 76.6572,
      insideIncidentIds: [],
    }),
  });
  assert.equal(enterCheck.status, 200);
  const triggered = enterCheck.json.triggeredAlerts as Array<{ waterPointId: string; distanceMeters: number }>;
  assert.ok(triggered.length >= 1);
  assert.ok(triggered[0].distanceMeters <= 500);
  assert.ok(Number(enterCheck.json.persistedNotificationsCount) >= 1);

  // 3. Notification appears in user's GET /api/v1/notifications feed
  const notifsRes = await api('/api/v1/notifications', {
    headers: { Authorization: `Bearer ${fwToken}` },
  });
  assert.equal(notifsRes.status, 200);
  const notifs = notifsRes.json.notifications as Array<{ type: string }>;
  assert.ok(notifs.some((n) => n.type === 'HIGH_URGENCY_PROXIMITY'));

  // 4. Subsequent check within cooldown deduplicates server-side even with empty insideIncidentIds
  const repeatCheck = await api('/api/v1/notifications/proximity-check', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fwToken}`,
    },
    body: JSON.stringify({
      latitude: 12.3125,
      longitude: 76.6572,
      insideIncidentIds: [],
    }),
  });
  assert.equal(repeatCheck.status, 200);
  assert.equal((repeatCheck.json.triggeredAlerts as unknown[]).length, 0);
  assert.equal(repeatCheck.json.persistedNotificationsCount, 0);
});

test('P0 security & integrity guards: forgot-password, notification IDOR, input bounds, cascade delete, and CSV formula safety', async () => {
  // 1. Forgot-password must never leak reset tokens in response body
  const forgotRes = await api('/api/v1/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'kavitha.admin@neertrace.in' }),
  });
  assert.equal(forgotRes.status, 501);
  assert.equal(forgotRes.json.pilotResetToken, undefined);

  // 2. Notification IDOR: citizen cannot mark Field Worker's job notification as read
  const citLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ananya.citizen@neertrace.in', password: 'Neertrace@2026' }),
  });
  const citToken = String(citLogin.json.token);

  const idorRead = await api('/api/v1/notifications/not-02/read', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${citToken}` },
  });
  assert.equal(idorRead.status, 403);

  // 3. Coordinate & telemetry bounds + nonexistent waterPointId 404 guards
  const adminLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'kavitha.admin@neertrace.in', password: 'Neertrace@2026' }),
  });
  const adminToken = String(adminLogin.json.token);

  const badCoordRes = await api('/api/v1/water-points', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Invalid Coord Kiosk',
      address: 'Mysuru',
      latitude: 199,
      longitude: 76.6,
    }),
  });
  assert.equal(badCoordRes.status, 400);

  const missingTelRes = await api('/api/v1/telemetry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ waterPointId: 'wp-does-not-exist', flowLpm: 8, pressureBar: 1.5 }),
  });
  assert.equal(missingTelRes.status, 404);

  const negTelRes = await api('/api/v1/telemetry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ waterPointId: 'wp-mys-01', flowLpm: -2, pressureBar: 1.0 }),
  });
  assert.equal(negTelRes.status, 400);

  const missingIncRes = await api('/api/v1/incidents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ waterPointId: 'wp-does-not-exist', title: 'Missing', summary: 'Should fail 404' }),
  });
  assert.equal(missingIncRes.status, 404);

  // 4. Create water point with formula-like name, verify CSV export escapes leading '=', add incident, then cascade delete
  const createRes = await api('/api/v1/water-points', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: '=CMD() Test Kiosk',
      address: 'Mysuru Pilot',
      ward: 'Ward 24 - Devaraja',
      latitude: 12.311,
      longitude: 76.651,
    }),
  });
  assert.equal(createRes.status, 201);
  const createdWpId = (createRes.json.waterPoint as { id: string }).id;

  const csvRes = await fetch(`${baseUrl}/api/v1/analytics/export.csv`);
  assert.equal(csvRes.status, 200);
  const csvBody = await csvRes.text();
  assert.ok(csvBody.includes(`"'=CMD() Test Kiosk"`), 'CSV export must neutralize leading formula characters');

  const incCreateRes = await api('/api/v1/incidents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      waterPointId: createdWpId,
      title: 'Test Cascade Failure',
      summary: 'Created to verify cascade deletion cleanup.',
    }),
  });
  assert.equal(incCreateRes.status, 201);
  const createdIncId = (incCreateRes.json.incident as { id: string }).id;

  const delRes = await api(`/api/v1/water-points/${createdWpId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(delRes.status, 200);

  const incsAfter = await api('/api/v1/incidents');
  const allIncs = incsAfter.json.incidents as Array<{ id: string }>;
  assert.ok(!allIncs.some((i) => i.id === createdIncId), 'Deleted water point child incidents must be cascade removed');
});

