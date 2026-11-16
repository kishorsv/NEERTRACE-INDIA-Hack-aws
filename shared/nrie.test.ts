import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeReliabilityAssessment,
  detectStatisticalAnomalies,
  evaluateProximityAlerts,
  evaluateReportSubmission,
  evaluateRestorationProof,
  findVerifiedAlternatives,
  haversineMeters,
} from './nrie';
import type { IncidentRecord, ReportRecord, VerificationRecord, WaterPoint } from './types';

function makeWaterPoint(overrides: Partial<WaterPoint> = {}): WaterPoint {
  return {
    id: 'wp-1',
    code: 'MYS-KR-01',
    name: 'K.R. Circle Public Drinking Water Kiosk',
    address: 'K.R. Circle, Sayyaji Rao Road, Mysuru',
    ward: 'Ward 24 - Devaraja',
    latitude: 12.3078,
    longitude: 76.6528,
    category: 'PUBLIC_KIOSK',
    operatingSchedule: '06:00 - 21:00 IST',
    verificationStatus: 'OFFICIAL_VERIFIED',
    reportedStatus: 'OPERATIONAL',
    sensorStatus: 'NO_SENSOR',
    adminVerifiedStatus: 'OPERATIONAL',
    effectiveStatus: 'OPERATIONAL',
    lastVerifiedAt: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
    reliabilityScore: 88,
    confidencePct: 86,
    confidenceLabel: 'HIGH',
    evidenceCount: 4,
    dataSource: 'Mysuru Pilot Verified Registry',
    isDemoData: true,
    uptimeObservedPct: 94,
    observationCount: 12,
    createdAt: new Date(Date.now() - 30 * 86400 * 1000).toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

test('haversineMeters computes accurate Mysuru coordinate distances', () => {
  const d = haversineMeters(12.3078, 76.6528, 12.3051, 76.6552);
  assert.ok(d > 350 && d < 450, `Expected ~400m, got ${d}`);
});

test('Module A: single citizen report does not corroborate; second independent user corroborates', () => {
  const wp = makeWaterPoint();
  const first = evaluateReportSubmission(
    {
      userId: 'cit-1',
      userRole: 'CITIZEN',
      category: 'NO_WATER',
      latitude: 12.3079,
      longitude: 76.6529,
      photoUrl: null,
    },
    [],
    wp
  );
  assert.equal(first.status, 'ACCEPTED');
  assert.equal(first.shouldCorroborate, false);
  assert.ok(first.flags.includes('PROXIMITY_MATCH_HIGH'));

  const priorReport: ReportRecord = {
    id: 'rep-1',
    waterPointId: wp.id,
    incidentId: 'inc-1',
    userId: 'cit-1',
    userName: 'Ananya',
    userRole: 'CITIZEN',
    category: 'NO_WATER',
    description: 'No flow at tap 1',
    latitude: 12.3079,
    longitude: 76.6529,
    distanceMeters: 15,
    photoUrl: null,
    confidence: first.confidence,
    flags: first.flags,
    status: 'ACCEPTED',
    idempotencyKey: null,
    isDemoData: true,
    createdAt: new Date().toISOString(),
  };

  // Same user within 6h flagged duplicate
  const dup = evaluateReportSubmission(
    {
      userId: 'cit-1',
      userRole: 'CITIZEN',
      category: 'NO_WATER',
      latitude: 12.3079,
      longitude: 76.6529,
      photoUrl: null,
    },
    [priorReport],
    wp
  );
  assert.equal(dup.status, 'FLAGGED_DUPLICATE');
  assert.equal(dup.shouldCorroborate, false);

  // Second independent citizen corroborates
  const second = evaluateReportSubmission(
    {
      userId: 'cit-2',
      userRole: 'CITIZEN',
      category: 'NO_WATER',
      latitude: 12.3077,
      longitude: 76.6527,
      photoUrl: 'data:image/png;base64,abc',
    },
    [priorReport],
    wp
  );
  assert.equal(second.status, 'ACCEPTED');
  assert.equal(second.shouldCorroborate, true);
  assert.equal(second.severityHint, 'HIGH');
});

test('Module B: stale unverified OSM discovery point yields low confidence instead of false positive', () => {
  const staleOsm = makeWaterPoint({
    verificationStatus: 'OSM_DISCOVERY',
    adminVerifiedStatus: 'UNKNOWN',
    reportedStatus: 'UNKNOWN',
    lastVerifiedAt: null,
    evidenceCount: 0,
    observationCount: 1,
    uptimeObservedPct: null,
  });

  const assessment = computeReliabilityAssessment(staleOsm, [], []);
  assert.equal(assessment.confidenceLabel, 'LOW');
  assert.ok(assessment.confidencePct < 45);
  assert.ok(assessment.staleWarning !== null);
  assert.ok(assessment.score < 65);
});

test('Module C: restoration proof requires checklist, notes, and independent verification', () => {
  const inc: IncidentRecord = {
    id: 'inc-1',
    waterPointId: 'wp-1',
    stage: 'REPAIR_IN_PROGRESS',
    severity: 'HIGH',
    category: 'NO_WATER',
    title: 'Zero flow at main manifold',
    summary: 'Main valve jammed',
    reportCount: 2,
    uniqueReporterCount: 2,
    assignedToUserId: 'fw-1',
    overrideReason: null,
    anomalyFlags: [],
    restorationConfidence: null,
    aiSummary: null,
    isDemoData: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    resolvedAt: null,
  };

  const incomplete = evaluateRestorationProof(
    inc,
    [],
    'Fixed',
    false,
    { pressureNormal: true, tapIntact: false, flowContinuous: true }
  );
  assert.equal(incomplete.readyToResolve, false);
  assert.ok(incomplete.missingRequirements.length >= 2);

  const ver: VerificationRecord = {
    id: 'ver-1',
    waterPointId: 'wp-1',
    incidentId: 'inc-1',
    verifierId: 'ops-1',
    verifierName: 'Raghavendra K.',
    verifierRole: 'OPS_MANAGER',
    verificationType: 'RESTORATION_PROOF',
    outcome: 'OPERATIONAL_CONFIRMED',
    checklist: { pressureNormal: true, tapIntact: true, flowContinuous: true },
    photoUrl: 'data:image/png;base64,after',
    notes: 'Flow verified at 12 L/min across all 4 taps.',
    createdAt: new Date().toISOString(),
  };

  const ready = evaluateRestorationProof(
    inc,
    [ver],
    'Replaced damaged brass gate valve and flushed inlet line.',
    true,
    { pressureNormal: true, tapIntact: true, flowContinuous: true }
  );
  assert.equal(ready.readyToResolve, true);
  assert.ok(ready.restorationConfidence >= 85);
});

test('findVerifiedAlternatives excludes OSM discovery and unavailable points', () => {
  const failed = makeWaterPoint({ id: 'wp-failed', effectiveStatus: 'UNAVAILABLE' });
  const osmCandidate = makeWaterPoint({
    id: 'wp-osm',
    verificationStatus: 'OSM_DISCOVERY',
    latitude: 12.3079,
    longitude: 76.6529,
  });
  const verifiedFar = makeWaterPoint({
    id: 'wp-ok-far',
    verificationStatus: 'FIELD_VERIFIED',
    effectiveStatus: 'OPERATIONAL',
    latitude: 12.315,
    longitude: 76.66,
  });
  const verifiedNear = makeWaterPoint({
    id: 'wp-ok-near',
    verificationStatus: 'OFFICIAL_VERIFIED',
    effectiveStatus: 'OPERATIONAL',
    latitude: 12.309,
    longitude: 76.654,
  });

  const alts = findVerifiedAlternatives(failed, [failed, osmCandidate, verifiedFar, verifiedNear]);
  assert.equal(alts.length, 2);
  assert.equal(alts[0].waterPoint.id, 'wp-ok-near');
  assert.equal(alts[1].waterPoint.id, 'wp-ok-far');
});

test('detectStatisticalAnomalies flags repeat failures in 14 days', () => {
  const now = Date.now();
  const incidents: IncidentRecord[] = [1, 2, 3].map((idx) => ({
    id: `inc-${idx}`,
    waterPointId: 'wp-repeat',
    ward: 'Ward 24',
    stage: 'RESOLVED',
    severity: 'MEDIUM',
    category: 'LOW_FLOW',
    title: 'Low pressure',
    summary: 'Repeated low flow',
    reportCount: 2,
    uniqueReporterCount: 2,
    assignedToUserId: null,
    overrideReason: null,
    anomalyFlags: [],
    restorationConfidence: 85,
    aiSummary: null,
    isDemoData: true,
    createdAt: new Date(now - idx * 86400 * 1000).toISOString(),
    updatedAt: new Date(now - idx * 86400 * 1000).toISOString(),
    resolvedAt: new Date(now - idx * 86400 * 1000).toISOString(),
  }));

  const flags = detectStatisticalAnomalies('wp-repeat', 'Ward 24', incidents, now);
  assert.ok(flags.includes('ANOMALY_REPEAT_FAILURE_14D'));
});

test('evaluateProximityAlerts triggers on 500m entry for open High/Critical failures with hysteresis & cooldown', () => {
  const now = Date.now();
  const busStand = makeWaterPoint({
    id: 'wp-high',
    name: 'Suburb Bus Stand',
    latitude: 12.3132,
    longitude: 76.6579,
    effectiveStatus: 'UNAVAILABLE',
  });
  const krCircle = makeWaterPoint({
    id: 'wp-ok',
    name: 'K.R. Circle Kiosk',
    latitude: 12.3078,
    longitude: 76.6528,
    effectiveStatus: 'OPERATIONAL',
    verificationStatus: 'OFFICIAL_VERIFIED',
  });
  const lowPoint = makeWaterPoint({
    id: 'wp-low',
    name: 'Low Severity Tap',
    latitude: 12.3126,
    longitude: 76.6573,
    effectiveStatus: 'DEGRADED',
  });

  const incidents: IncidentRecord[] = [
    {
      id: 'inc-high',
      waterPointId: 'wp-high',
      ward: 'Ward 21',
      stage: 'VERIFIED',
      severity: 'HIGH',
      category: 'NO_WATER',
      title: 'Supply cut at Suburb Bus Stand',
      summary: 'Dry taps',
      reportCount: 2,
      uniqueReporterCount: 2,
      assignedToUserId: null,
      overrideReason: null,
      anomalyFlags: [],
      restorationConfidence: null,
      aiSummary: null,
      isDemoData: true,
      createdAt: new Date(now - 3600_000).toISOString(),
      updatedAt: new Date(now - 3600_000).toISOString(),
      resolvedAt: null,
    },
    {
      id: 'inc-low',
      waterPointId: 'wp-low',
      ward: 'Ward 21',
      stage: 'SUSPECTED',
      severity: 'LOW',
      category: 'LOW_FLOW',
      title: 'Minor trickle',
      summary: 'Low flow',
      reportCount: 1,
      uniqueReporterCount: 1,
      assignedToUserId: null,
      overrideReason: null,
      anomalyFlags: [],
      restorationConfidence: null,
      aiSummary: null,
      isDemoData: true,
      createdAt: new Date(now - 3600_000).toISOString(),
      updatedAt: new Date(now - 3600_000).toISOString(),
      resolvedAt: null,
    },
    {
      id: 'inc-resolved',
      waterPointId: 'wp-ok',
      ward: 'Ward 24',
      stage: 'RESOLVED',
      severity: 'CRITICAL',
      category: 'SUSPECTED_CONTAMINATION',
      title: 'Resolved issue',
      summary: 'Fixed',
      reportCount: 2,
      uniqueReporterCount: 2,
      assignedToUserId: null,
      overrideReason: null,
      anomalyFlags: [],
      restorationConfidence: 95,
      aiSummary: null,
      isDemoData: true,
      createdAt: new Date(now - 7200_000).toISOString(),
      updatedAt: new Date(now - 3600_000).toISOString(),
      resolvedAt: new Date(now - 3600_000).toISOString(),
    },
  ];

  // 1. Far away (>500m): should not trigger
  const farRes = evaluateProximityAlerts({
    latitude: 12.3078,
    longitude: 76.6528,
    incidents,
    waterPoints: [busStand, krCircle, lowPoint],
    nowMs: now,
  });
  assert.equal(farRes.triggeredAlerts.length, 0);
  assert.ok((farRes.nearestHighUrgencyDistanceMeters ?? 0) > 700);

  // 2. Enter within 500m (~110m from wp-high): triggers ONLY inc-high (ignores inc-low and inc-resolved)
  const enterRes = evaluateProximityAlerts({
    latitude: 12.3125,
    longitude: 76.6572,
    incidents,
    waterPoints: [busStand, krCircle, lowPoint],
    nowMs: now,
  });
  assert.equal(enterRes.triggeredAlerts.length, 1);
  assert.equal(enterRes.triggeredAlerts[0].incidentId, 'inc-high');
  assert.ok(enterRes.triggeredAlerts[0].distanceMeters <= 500);
  assert.equal(enterRes.triggeredAlerts[0].alternatives[0].waterPoint.id, 'wp-ok');

  // 3. Still inside geofence: should not re-trigger
  const stayRes = evaluateProximityAlerts({
    latitude: 12.3124,
    longitude: 76.6571,
    incidents,
    waterPoints: [busStand, krCircle, lowPoint],
    insideIncidentIds: enterRes.nextInsideIncidentIds,
    lastAlertedAtByIncident: enterRes.updatedAlertTimestamps,
    nowMs: now + 60_000,
  });
  assert.equal(stayRes.triggeredAlerts.length, 0);
  assert.equal(stayRes.activeInsideAlerts.length, 1);

  // 4. Exit (>550m) then quick re-entry within cooldown: cooldown prevents spam
  const exitRes = evaluateProximityAlerts({
    latitude: 12.3078,
    longitude: 76.6528,
    incidents,
    waterPoints: [busStand, krCircle, lowPoint],
    insideIncidentIds: stayRes.nextInsideIncidentIds,
    lastAlertedAtByIncident: stayRes.updatedAlertTimestamps,
    nowMs: now + 120_000,
  });
  assert.equal(exitRes.nextInsideIncidentIds.length, 0);

  const quickReenter = evaluateProximityAlerts({
    latitude: 12.3125,
    longitude: 76.6572,
    incidents,
    waterPoints: [busStand, krCircle, lowPoint],
    insideIncidentIds: exitRes.nextInsideIncidentIds,
    lastAlertedAtByIncident: exitRes.updatedAlertTimestamps,
    nowMs: now + 180_000,
  });
  assert.equal(quickReenter.triggeredAlerts.length, 0);
});
