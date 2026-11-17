import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';

const testDbPath = path.resolve(process.cwd(), 'data', `test-neertrace-${Date.now()}.db`);
process.env.NEERTRACE_DB_PATH = testDbPath;

const { createApp } = await import('../server');
const { attachRealtimeWebSocket, closeRealtimeWebSocket } = await import('../server/realtime');

let server: http.Server;
let baseUrl = '';
let wsBaseUrl = '';

test.before(async () => {
  const app = createApp();
  server = http.createServer(app);
  attachRealtimeWebSocket(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;
      resolve();
    });
  });
});

test.after(async () => {
  closeRealtimeWebSocket();
  server.closeAllConnections?.();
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

test('Phase 2 P0 security & workflow integrity: mine=true auth, GPS privacy redaction, FK/enum guards, and RBAC separation of duties', async () => {
  // 1. GET /api/v1/reports?mine=true without token returns 401 (no silent leak of all reports)
  const unauthMine = await api('/api/v1/reports?mine=true');
  assert.equal(unauthMine.status, 401);

  // 2. Authenticate Citizen & Field Worker & Ops Manager
  const citLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ananya.citizen@neertrace.in', password: 'Neertrace@2026' }),
  });
  const citToken = String(citLogin.json.token);

  const otherCitLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'karthik.citizen@neertrace.in', password: 'Neertrace@2026' }),
  });
  const otherCitToken = String(otherCitLogin.json.token);

  const fwLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'mahesh.field@neertrace.in', password: 'Neertrace@2026' }),
  });
  const fwToken = String(fwLogin.json.token);

  // 3. Invalid category or half-specified coordinates on POST /api/v1/reports rejected (400)
  const badCat = await api('/api/v1/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${citToken}` },
    body: JSON.stringify({
      waterPointId: 'wp-mys-02',
      category: 'FAKE_CATEGORY',
      description: 'Should fail enum check.',
    }),
  });
  assert.equal(badCat.status, 400);

  const halfCoords = await api('/api/v1/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${citToken}` },
    body: JSON.stringify({
      waterPointId: 'wp-mys-02',
      category: 'LOW_FLOW',
      description: 'Missing longitude paired coordinate.',
      latitude: 12.31,
    }),
  });
  assert.equal(halfCoords.status, 400);

  // 4. Citizen submits geotagged report -> verify own view retains coords, while public & other citizen see redacted GPS
  const submitRes = await api('/api/v1/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${citToken}` },
    body: JSON.stringify({
      waterPointId: 'wp-mys-05',
      category: 'LOW_FLOW',
      description: 'Low morning trickle near Mysuru Zoo approach.',
      latitude: 12.3025,
      longitude: 76.6638,
      idempotencyKey: 'privacy-test-key-1',
    }),
  });
  assert.equal(submitRes.status, 201);
  const createdRepId = (submitRes.json.report as { id: string }).id;

  const publicReportRes = await api(`/api/v1/reports/${createdRepId}`);
  assert.equal(publicReportRes.status, 200);
  const pubRep = publicReportRes.json.report as { latitude: number | null; longitude: number | null; idempotencyKey: string | null };
  assert.equal(pubRep.latitude, null);
  assert.equal(pubRep.longitude, null);
  assert.equal(pubRep.idempotencyKey, null);

  const otherCitReportRes = await api(`/api/v1/reports/${createdRepId}`, {
    headers: { Authorization: `Bearer ${otherCitToken}` },
  });
  assert.equal(otherCitReportRes.status, 200);
  assert.equal((otherCitReportRes.json.report as { latitude: number | null }).latitude, null);

  const ownerMineRes = await api('/api/v1/reports?mine=true', {
    headers: { Authorization: `Bearer ${citToken}` },
  });
  assert.equal(ownerMineRes.status, 200);
  const mineRep = (ownerMineRes.json.reports as Array<{ id: string; latitude: number | null }>).find((r) => r.id === createdRepId);
  assert.ok(mineRep && mineRep.latitude === 12.3025);

  const publicWpDetail = await api('/api/v1/water-points/wp-mys-05');
  assert.equal(publicWpDetail.status, 200);
  const wpReports = publicWpDetail.json.reports as Array<{ id: string; latitude: number | null }>;
  const foundPublicWpRep = wpReports.find((r) => r.id === createdRepId);
  assert.ok(foundPublicWpRep && foundPublicWpRep.latitude === null);

  // 5. Same-user duplicate report within 6 hours is flagged as FLAGGED_DUPLICATE without creating duplicate count inflation
  const dupRepeatRes = await api('/api/v1/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${citToken}` },
    body: JSON.stringify({
      waterPointId: 'wp-mys-05',
      category: 'LOW_FLOW',
      description: 'Submitting a second report from the same account immediately.',
      latitude: 12.3025,
      longitude: 76.6638,
    }),
  });
  assert.equal(dupRepeatRes.status, 201);
  assert.equal((dupRepeatRes.json.report as { status: string }).status, 'FLAGGED_DUPLICATE');

  // 6. Field Worker cannot bypass RBAC to submit RESTORATION_PROOF (403) or mark job VERIFIED_RESTORED (403)
  const fwProofAttempt = await api('/api/v1/verifications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fwToken}` },
    body: JSON.stringify({
      waterPointId: 'wp-mys-01',
      verificationType: 'RESTORATION_PROOF',
      outcome: 'OPERATIONAL_CONFIRMED',
      notes: 'Attempted self-approval by field worker.',
    }),
  });
  assert.equal(fwProofAttempt.status, 403);

  // Nonexistent waterPointId & cross-point incidentId validation on verifications
  const opsLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'raghavendra.ops@neertrace.in', password: 'Neertrace@2026' }),
  });
  const opsToken = String(opsLogin.json.token);

  const missingWpVerif = await api('/api/v1/verifications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opsToken}` },
    body: JSON.stringify({
      waterPointId: 'wp-nonexistent-999',
      verificationType: 'ROUTINE_AUDIT',
      outcome: 'OPERATIONAL_CONFIRMED',
      notes: 'Should return 404 for unknown waterPointId.',
    }),
  });
  assert.equal(missingWpVerif.status, 404);

  const fwJobsRes = await api('/api/v1/maintenance', {
    headers: { Authorization: `Bearer ${fwToken}` },
  });
  const fwJobs = fwJobsRes.json.jobs as Array<{ id: string }>;
  assert.ok(fwJobs.length >= 1);

  const fwVerifyRestoreJob = await api(`/api/v1/maintenance/${fwJobs[0].id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fwToken}` },
    body: JSON.stringify({ status: 'VERIFIED_RESTORED' }),
  });
  assert.equal(fwVerifyRestoreJob.status, 403);

  const badStatusJob = await api(`/api/v1/maintenance/${fwJobs[0].id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opsToken}` },
    body: JSON.stringify({ status: 'ARBITRARY_STATUS' }),
  });
  assert.equal(badStatusJob.status, 400);

  // 7. PATCH /api/v1/water-points/:id & PATCH /api/v1/profile persistence
  const wpPatchRes = await api('/api/v1/water-points/wp-mys-05', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opsToken}` },
    body: JSON.stringify({ operatingSchedule: '05:30 - 21:30 IST', reason: 'Updated summer timings' }),
  });
  assert.equal(wpPatchRes.status, 200);
  assert.equal((wpPatchRes.json.waterPoint as { operatingSchedule: string }).operatingSchedule, '05:30 - 21:30 IST');

  const profPatchRes = await api('/api/v1/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${citToken}` },
    body: JSON.stringify({ name: 'Ananya S. (Verified Citizen)', ward: 'Ward 24 - Devaraja' }),
  });
  assert.equal(profPatchRes.status, 200);
  assert.equal((profPatchRes.json.user as { name: string }).name, 'Ananya S. (Verified Citizen)');
});

test('real-time WebSocket /ws streams system:connected and redacted live events on report submission', async () => {
  const received: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const ws = new WebSocket(wsBaseUrl);

  try {
    ws.on('message', (raw) => {
      try {
        received.push(JSON.parse(raw.toString()) as { event: string; payload: Record<string, unknown> });
      } catch {
        // ignore malformed
      }
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 5000);
      ws.on('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on('error', reject);
    });

    // Trigger a live geotagged report and verify WS broadcast arrives without GPS coordinates
    const citLogin = await api('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'karthik.citizen@neertrace.in', password: 'Neertrace@2026' }),
    });
    const citToken = String(citLogin.json.token);

    const repRes = await api('/api/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${citToken}` },
      body: JSON.stringify({
        waterPointId: 'wp-mys-06',
        category: 'DAMAGED_TAP',
        description: 'Spring push-cock leaking continuously at Railway Junction standpost.',
        latitude: 12.3164,
        longitude: 76.6458,
        idempotencyKey: 'ws-test-idem-1',
      }),
    });
    assert.equal(repRes.status, 201);

    // Wait up to 2s for WebSocket events to flush
    await new Promise<void>((resolve) => {
      const start = Date.now();
      const poll = setInterval(() => {
        const hasReport = received.some((m) => m.event === 'report:created');
        const hasWp = received.some((m) => m.event === 'water_point:updated');
        if ((hasReport && hasWp) || Date.now() - start > 2000) {
          clearInterval(poll);
          resolve();
        }
      }, 30);
    });
  } finally {
    ws.terminate();
  }

  assert.ok(received.some((m) => m.event === 'system:connected'), 'WS must emit system:connected handshake');
  const repEvent = received.find((m) => m.event === 'report:created');
  assert.ok(repEvent, 'WS must emit report:created live event');
  assert.equal(repEvent.payload.latitude, null, 'Public WS broadcast must redact reporter latitude');
  assert.equal(repEvent.payload.longitude, null, 'Public WS broadcast must redact reporter longitude');
  assert.equal(repEvent.payload.idempotencyKey, null, 'Public WS broadcast must redact idempotencyKey');
  assert.ok(received.some((m) => m.event === 'water_point:updated'), 'WS must emit water_point:updated');
  const notifEvent = received.find((m) => m.event === 'notification:created');
  assert.ok(notifEvent, 'WS must emit notification:created for Ops Manager');
  assert.equal(notifEvent.payload.message, undefined, 'Role-targeted notification WS event must redact message body');
});

test('high-scale optimizations: readiness probe, gzip compression, SQL pagination, metrics telemetry, rate-limit 429, and online SQLite backup', async () => {
  // 1. Readiness probe returns ready=true and SQLite integrity=ok
  const readyRes = await api('/api/v1/ready');
  assert.equal(readyRes.status, 200);
  assert.equal(readyRes.json.ready, true);
  assert.equal(readyRes.json.integrity, 'ok');

  // 2. Gzip compression on >=1KB API JSON response & SQL pushdown pagination/search
  const rawGzipRes = await fetch(`${baseUrl}/api/v1/water-points?limit=25`, {
    headers: { 'Accept-Encoding': 'gzip' },
  });
  assert.equal(rawGzipRes.status, 200);
  assert.equal(rawGzipRes.headers.get('content-encoding'), 'gzip');
  const wpPayload = (await rawGzipRes.json()) as {
    waterPoints: Array<{ code: string; name: string }>;
    pagination: { page: number; limit: number; total: number; totalPages: number };
  };
  assert.ok(wpPayload.waterPoints.length >= 6);
  assert.ok(wpPayload.pagination.total >= wpPayload.waterPoints.length);

  const searchRes = await api('/api/v1/water-points?q=Suburb&page=1&limit=5');
  assert.equal(searchRes.status, 200);
  const searched = searchRes.json.waterPoints as Array<{ name: string }>;
  assert.ok(searched.some((w) => w.name.includes('Suburb')));

  // 3. System telemetry endpoint enforces OPS_MANAGER/SUPER_ADMIN RBAC and returns live p50/p95 + circuits
  const citLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ananya.citizen@neertrace.in', password: 'Neertrace@2026' }),
  });
  const citToken = String(citLogin.json.token);

  const opsLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'raghavendra.ops@neertrace.in', password: 'Neertrace@2026' }),
  });
  const opsToken = String(opsLogin.json.token);

  const adminLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'kavitha.admin@neertrace.in', password: 'Neertrace@2026' }),
  });
  const adminToken = String(adminLogin.json.token);

  const citMetrics = await api('/api/v1/system/metrics', {
    headers: { Authorization: `Bearer ${citToken}` },
  });
  assert.equal(citMetrics.status, 403);

  const opsMetrics = await api('/api/v1/system/metrics', {
    headers: { Authorization: `Bearer ${opsToken}` },
  });
  assert.equal(opsMetrics.status, 200);
  assert.equal(opsMetrics.json.storageMode, 'SQLITE_WAL_SINGLE_WRITER');
  assert.ok((opsMetrics.json.metrics as { requests: { total: number } }).requests.total >= 1);
  assert.ok((opsMetrics.json.ai as { breaker: { state: string } }).breaker.state);

  // 4. Online SQLite backup: OPS_MANAGER denied (403), SUPER_ADMIN succeeds (201) and produces verifiable file
  const opsBackup = await api('/api/v1/admin/backup', {
    method: 'POST',
    headers: { Authorization: `Bearer ${opsToken}` },
  });
  assert.equal(opsBackup.status, 403);

  const adminBackup = await api('/api/v1/admin/backup', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminBackup.status, 201);
  const backupFile = String(adminBackup.json.backupFile || '');
  assert.ok(backupFile.endsWith('.db'));
  assert.ok(Number(adminBackup.json.sizeBytes) > 4096);
  const fullBackupPath = path.resolve(process.cwd(), 'data', 'backups', backupFile);
  assert.ok(fs.existsSync(fullBackupPath), 'Backup snapshot file must exist on disk');
  fs.unlinkSync(fullBackupPath);

  // 5. Rate limiter enforces 429 + Retry-After after 15 calls/min on forgot-password
  let hit429 = false;
  let retryAfterHeader: string | null = null;
  for (let i = 0; i < 18; i++) {
    const r = await api('/api/v1/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `ratelimit-${i}@mysuru.in` }),
    });
    if (r.status === 429) {
      hit429 = true;
      retryAfterHeader = r.headers.get('retry-after');
      break;
    }
  }
  assert.equal(hit429, true, 'Endpoint must enforce 429 when burst exceeds configured limit');
  assert.ok(Number(retryAfterHeader) >= 1, '429 response must include Retry-After header');
});

test('concurrent multi-user POST /api/v1/reports transactions enforce atomic idempotency and exact corroboration counts', async () => {
  const users: string[] = [];
  for (let i = 1; i <= 3; i++) {
    const reg = await api('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `Concurrent Citizen ${i}`,
        email: `concurrent.cit.${i}.${Date.now()}@mysuru.in`,
        password: 'Password123!',
        ward: 'Ward 24 - Devaraja',
      }),
    });
    assert.equal(reg.status, 201);
    users.push(String(reg.json.token));
  }

  // A) 5 parallel duplicate requests with identical idempotencyKey -> strictly 1 created (201) + 4 deduplicated (200)
  const sharedKey = `burst-idem-${Date.now()}`;
  const burstDupResults = await Promise.all(
    Array.from({ length: 5 }, () =>
      api('/api/v1/reports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${users[0]}`,
        },
        body: JSON.stringify({
          waterPointId: 'wp-mys-02',
          category: 'LOW_FLOW',
          description: 'Parallel retry burst check at Palace North Gate.',
          latitude: 12.3065,
          longitude: 76.6556,
          idempotencyKey: sharedKey,
        }),
      })
    )
  );
  const createdCount = burstDupResults.filter((r) => r.status === 201).length;
  const dedupCount = burstDupResults.filter((r) => r.status === 200 && r.json.deduplicatedByKey === true).length;
  assert.equal(createdCount, 1, 'Exactly one transaction should insert for identical idempotencyKey');
  assert.equal(dedupCount, 4, 'Remaining 4 concurrent calls should return deduplicatedByKey=true');

  // B) Simultaneous independent citizen corroboration from users[1] and users[2] on the same water point
  const corrResults = await Promise.all([
    api('/api/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${users[1]}` },
      body: JSON.stringify({
        waterPointId: 'wp-mys-02',
        category: 'LOW_FLOW',
        description: 'Citizen 2 simultaneous pressure drop report.',
        latitude: 12.30655,
        longitude: 76.65562,
      }),
    }),
    api('/api/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${users[2]}` },
      body: JSON.stringify({
        waterPointId: 'wp-mys-02',
        category: 'LOW_FLOW',
        description: 'Citizen 3 simultaneous pressure drop report.',
        latitude: 12.30648,
        longitude: 76.65558,
      }),
    }),
  ]);
  assert.ok(corrResults.every((r) => r.status === 201));

  const detail = await api('/api/v1/water-points/wp-mys-02');
  assert.equal(detail.status, 200);
  const openInc = (detail.json.incidents as Array<{ stage: string; reportCount: number; uniqueReporterCount: number }>).find(
    (inc) => inc.stage !== 'RESOLVED'
  );
  assert.ok(openInc, 'Open incident should exist on wp-mys-02');
  assert.equal(openInc.stage, 'CORROBORATED');
  assert.equal(openInc.uniqueReporterCount, 3);
  assert.equal(openInc.reportCount, 3);
});



