import type {
  AlternativeWaterPoint,
  ConfidenceLabel,
  IncidentRecord,
  IncidentSeverity,
  IncidentStage,
  ProximityAlertMatch,
  ReliabilityAssessment,
  ReportCategory,
  ReportRecord,
  ScoreFactor,
  UserRole,
  VerificationRecord,
  WaterPoint,
  WaterPointStatus,
} from './types';

export const DEFAULT_PROXIMITY_RADIUS_METERS = 500;
export const PROXIMITY_HYSTERESIS_METERS = 50;
export const DEFAULT_PROXIMITY_COOLDOWN_MS = 30 * 60 * 1000;

export const NRIE_SCORE_WEIGHTS = {
  recentOperationalObservations: 0.30,
  currentVerifiedAvailability: 0.25,
  incidentAbsence: 0.20,
  maintenanceTrackRecord: 0.15,
  historicalUptime: 0.10,
} as const;

export const ALLOWED_INCIDENT_TRANSITIONS: Record<IncidentStage, IncidentStage[]> = {
  SUBMITTED: ['SUSPECTED', 'CORROBORATED', 'VERIFIED', 'RESOLVED'],
  SUSPECTED: ['CORROBORATED', 'VERIFIED', 'RESOLVED'],
  CORROBORATED: ['VERIFIED', 'ASSIGNED', 'RESOLVED'],
  VERIFIED: ['ASSIGNED', 'REPAIR_IN_PROGRESS', 'RESOLVED'],
  ASSIGNED: ['REPAIR_IN_PROGRESS', 'RESTORATION_CHECK', 'RESOLVED'],
  REPAIR_IN_PROGRESS: ['RESTORATION_CHECK', 'RESOLVED'],
  RESTORATION_CHECK: ['RESOLVED', 'REPAIR_IN_PROGRESS'],
  RESOLVED: ['SUBMITTED'],
};

/**
 * Great-circle Haversine distance in meters between two WGS84 coordinates.
 */
export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

export function hoursBetween(isoA: string | null | undefined, nowMs: number): number | null {
  if (!isoA) return null;
  const parsed = Date.parse(isoA);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, (nowMs - parsed) / (1000 * 60 * 60));
}

export interface ReportEvaluationInput {
  userId: string;
  userRole: UserRole;
  category: ReportCategory;
  latitude: number | null;
  longitude: number | null;
  photoUrl: string | null;
  clientTimestampIso?: string;
  nowMs?: number;
}

export interface ReportEvaluationResult {
  status: 'ACCEPTED' | 'FLAGGED_DUPLICATE' | 'FLAGGED_SUSPICIOUS';
  distanceMeters: number | null;
  confidence: number;
  flags: string[];
  severityHint: IncidentSeverity;
  shouldCorroborate: boolean;
}

/**
 * Module A — Multi-Signal Failure Intelligence
 * Evaluates an incoming report against proximity, duplicates, timestamp skew,
 * and independent-user corroboration rules.
 * A single unverified citizen report never promotes an incident directly to VERIFIED.
 */
export function evaluateReportSubmission(
  input: ReportEvaluationInput,
  existingReports: ReportRecord[],
  waterPoint: WaterPoint
): ReportEvaluationResult {
  const nowMs = input.nowMs ?? Date.now();
  const flags: string[] = [];

  let distanceMeters: number | null = null;
  if (input.latitude !== null && input.longitude !== null) {
    distanceMeters = haversineMeters(
      input.latitude,
      input.longitude,
      waterPoint.latitude,
      waterPoint.longitude
    );
    if (distanceMeters > 750) {
      flags.push('LOCATION_MISMATCH_GT_750M');
    } else if (distanceMeters <= 120) {
      flags.push('PROXIMITY_MATCH_HIGH');
    }
  } else {
    flags.push('NO_GPS_CONSENT');
  }

  if (input.clientTimestampIso) {
    const clientMs = Date.parse(input.clientTimestampIso);
    if (!Number.isNaN(clientMs) && Math.abs(nowMs - clientMs) > 24 * 60 * 60 * 1000) {
      flags.push('TIMESTAMP_SKEW_GT_24H');
    }
  }

  // Duplicate check: same user on same water point within 6 hours
  const sixHoursAgo = nowMs - 6 * 60 * 60 * 1000;
  const duplicateBySameUser = existingReports.some(
    (r) =>
      r.waterPointId === waterPoint.id &&
      r.userId === input.userId &&
      r.status === 'ACCEPTED' &&
      Date.parse(r.createdAt) >= sixHoursAgo
  );

  if (duplicateBySameUser) {
    flags.push('DUPLICATE_WITHIN_6H');
  }

  // Burst / suspicious spam check: >= 5 reports in last 10 minutes on same point
  const tenMinutesAgo = nowMs - 10 * 60 * 1000;
  const recentBurst = existingReports.filter(
    (r) => r.waterPointId === waterPoint.id && Date.parse(r.createdAt) >= tenMinutesAgo
  );
  if (recentBurst.length >= 5) {
    flags.push('BURST_ANOMALY');
  }

  // Calculate evidence confidence (0..1)
  let confidence = 0.42;
  if (input.userRole === 'FIELD_WORKER' || input.userRole === 'OPS_MANAGER' || input.userRole === 'SUPER_ADMIN') {
    confidence += 0.28;
  }
  if (distanceMeters !== null && distanceMeters <= 150) {
    confidence += 0.2;
  } else if (distanceMeters !== null && distanceMeters > 750) {
    confidence -= 0.25;
  }
  if (input.photoUrl) {
    confidence += 0.14;
    if (input.category === 'SUSPECTED_CONTAMINATION') {
      flags.push('PHOTO_NOT_LAB_PROOF_OF_QUALITY');
    }
  }
  if (flags.includes('TIMESTAMP_SKEW_GT_24H')) confidence -= 0.15;
  if (flags.includes('BURST_ANOMALY')) confidence -= 0.2;
  confidence = Number(Math.max(0.05, Math.min(0.98, confidence)).toFixed(2));

  let status: ReportEvaluationResult['status'] = 'ACCEPTED';
  if (duplicateBySameUser) {
    status = 'FLAGGED_DUPLICATE';
  } else if (
    (distanceMeters !== null && distanceMeters > 2500) ||
    (flags.includes('BURST_ANOMALY') && confidence < 0.35)
  ) {
    status = 'FLAGGED_SUSPICIOUS';
  }

  // Independent corroboration requires >= 2 distinct users with ACCEPTED reports
  const priorAcceptedUsers = new Set(
    existingReports
      .filter((r) => r.waterPointId === waterPoint.id && r.status === 'ACCEPTED')
      .map((r) => r.userId)
  );
  const shouldCorroborate =
    status === 'ACCEPTED' &&
    !priorAcceptedUsers.has(input.userId) &&
    priorAcceptedUsers.size >= 1;

  let severityHint: IncidentSeverity = 'MEDIUM';
  if (input.category === 'SUSPECTED_CONTAMINATION') {
    severityHint = 'CRITICAL';
  } else if (input.category === 'NO_WATER' || input.category === 'DAMAGED_TAP') {
    severityHint = shouldCorroborate ? 'HIGH' : 'MEDIUM';
  } else if (input.category === 'LOW_FLOW' || input.category === 'MAINTENANCE_ISSUE') {
    severityHint = 'LOW';
  }

  return {
    status,
    distanceMeters,
    confidence,
    flags,
    severityHint,
    shouldCorroborate,
  };
}

/**
 * Module B — Transparent 0–100 Water Reliability Score
 * Explicitly reduces confidence when verification data is stale or unverified
 * instead of returning a false positive score.
 */
export function computeReliabilityAssessment(
  waterPoint: Pick<
    WaterPoint,
    | 'verificationStatus'
    | 'adminVerifiedStatus'
    | 'reportedStatus'
    | 'sensorStatus'
    | 'lastVerifiedAt'
    | 'evidenceCount'
    | 'uptimeObservedPct'
    | 'observationCount'
  >,
  verifications: VerificationRecord[],
  incidents: IncidentRecord[],
  nowMs: number = Date.now()
): ReliabilityAssessment {
  const reasons: string[] = [];
  const ageHours = hoursBetween(waterPoint.lastVerifiedAt, nowMs);
  let staleWarning: string | null = null;

  // 1. Recent verified operational observations (0..100)
  const thirtyDaysAgo = nowMs - 30 * 24 * 60 * 60 * 1000;
  const recentVerifications = verifications.filter(
    (v) => Date.parse(v.createdAt) >= thirtyDaysAgo
  );
  let operationalObsRatio = 55;
  if (recentVerifications.length > 0) {
    const okCount = recentVerifications.filter(
      (v) => v.outcome === 'OPERATIONAL_CONFIRMED'
    ).length;
    operationalObsRatio = Math.round((okCount / recentVerifications.length) * 100);
    reasons.push(
      `${okCount} of ${recentVerifications.length} recent verification records confirmed operational`
    );
  } else {
    reasons.push('No recent verification inspections in the past 30 days (baseline neutral)');
  }

  // 2. Current verified availability status (0..100)
  let availabilityScore = 50;
  const statusForScoring: WaterPointStatus =
    waterPoint.adminVerifiedStatus !== 'UNKNOWN'
      ? waterPoint.adminVerifiedStatus
      : waterPoint.reportedStatus;

  if (statusForScoring === 'OPERATIONAL') {
    availabilityScore = 100;
  } else if (statusForScoring === 'DEGRADED') {
    availabilityScore = 60;
    reasons.push('Current status indicates degraded flow or partial tap availability');
  } else if (statusForScoring === 'MAINTENANCE') {
    availabilityScore = 30;
    reasons.push('Water point is currently under scheduled or active maintenance');
  } else if (statusForScoring === 'UNAVAILABLE') {
    availabilityScore = 5;
    reasons.push('Water point is currently confirmed or reported unavailable');
  } else {
    availabilityScore = 40;
    reasons.push('Current operational availability is unknown');
  }

  // Freshness attenuation on availability score when stale
  if (ageHours === null) {
    availabilityScore = Math.min(availabilityScore, 45);
    staleWarning = 'Never field-verified — operational availability unconfirmed';
    reasons.push(staleWarning);
  } else if (ageHours > 72) {
    availabilityScore = Math.max(20, Math.round(availabilityScore * 0.72));
    staleWarning = `Last verification was ${Math.round(ageHours)}h ago (>72h freshness threshold)`;
    reasons.push(staleWarning);
  }

  // 3. Absence of recent confirmed failure incidents (0..100)
  const sixtyDaysAgo = nowMs - 60 * 24 * 60 * 60 * 1000;
  const recentConfirmedIncidents = incidents.filter(
    (inc) =>
      Date.parse(inc.createdAt) >= sixtyDaysAgo &&
      ['VERIFIED', 'ASSIGNED', 'REPAIR_IN_PROGRESS', 'RESTORATION_CHECK', 'RESOLVED'].includes(
        inc.stage
      )
  );
  const openCriticalOrHigh = incidents.filter(
    (inc) => inc.stage !== 'RESOLVED' && (inc.severity === 'CRITICAL' || inc.severity === 'HIGH')
  );
  const incidentAbsenceScore = Math.max(
    0,
    100 - recentConfirmedIncidents.length * 18 - openCriticalOrHigh.length * 22
  );
  if (recentConfirmedIncidents.length > 0) {
    reasons.push(
      `${recentConfirmedIncidents.length} confirmed failure incident(s) in past 60 days`
    );
  } else {
    reasons.push('Zero confirmed failure incidents in past 60 days');
  }

  // 4. Maintenance & restoration track record (0..100)
  const resolvedIncidents = incidents.filter((inc) => inc.stage === 'RESOLVED');
  const openIncidents = incidents.filter((inc) => inc.stage !== 'RESOLVED');
  let maintenanceScore = 75;
  if (resolvedIncidents.length > 0 || openIncidents.length > 0) {
    const ratio = resolvedIncidents.length / Math.max(1, resolvedIncidents.length + openIncidents.length);
    maintenanceScore = Math.round(40 + ratio * 60);
  }

  // 5. Historical uptime (requires >= 5 observations; otherwise neutral 50 without inflating confidence)
  const hasSufficientHistory = waterPoint.observationCount >= 5 && waterPoint.uptimeObservedPct !== null;
  const uptimeScore = hasSufficientHistory ? Math.round(waterPoint.uptimeObservedPct!) : 50;
  if (!hasSufficientHistory) {
    reasons.push('Insufficient historical observations (<5) for statistically validated uptime trend');
  }

  const factors: ScoreFactor[] = [
    {
      key: 'recentOperationalObservations',
      label: 'Recent Verified Observations',
      weight: NRIE_SCORE_WEIGHTS.recentOperationalObservations,
      rawValue: operationalObsRatio,
      weightedContribution: Number(
        (operationalObsRatio * NRIE_SCORE_WEIGHTS.recentOperationalObservations).toFixed(1)
      ),
      note: `${recentVerifications.length} verification record(s) in 30d`,
    },
    {
      key: 'currentVerifiedAvailability',
      label: 'Current Verified Availability',
      weight: NRIE_SCORE_WEIGHTS.currentVerifiedAvailability,
      rawValue: availabilityScore,
      weightedContribution: Number(
        (availabilityScore * NRIE_SCORE_WEIGHTS.currentVerifiedAvailability).toFixed(1)
      ),
      note: staleWarning ? 'Attenuated by stale verification' : `Status: ${statusForScoring}`,
    },
    {
      key: 'incidentAbsence',
      label: 'Failure Incident Absence (60d)',
      weight: NRIE_SCORE_WEIGHTS.incidentAbsence,
      rawValue: incidentAbsenceScore,
      weightedContribution: Number(
        (incidentAbsenceScore * NRIE_SCORE_WEIGHTS.incidentAbsence).toFixed(1)
      ),
      note: `${recentConfirmedIncidents.length} confirmed incident(s)`,
    },
    {
      key: 'maintenanceTrackRecord',
      label: 'Restoration & Maintenance Record',
      weight: NRIE_SCORE_WEIGHTS.maintenanceTrackRecord,
      rawValue: maintenanceScore,
      weightedContribution: Number(
        (maintenanceScore * NRIE_SCORE_WEIGHTS.maintenanceTrackRecord).toFixed(1)
      ),
      note: `${resolvedIncidents.length} resolved / ${openIncidents.length} active`,
    },
    {
      key: 'historicalUptime',
      label: 'Historical Observed Uptime',
      weight: NRIE_SCORE_WEIGHTS.historicalUptime,
      rawValue: uptimeScore,
      weightedContribution: Number(
        (uptimeScore * NRIE_SCORE_WEIGHTS.historicalUptime).toFixed(1)
      ),
      note: hasSufficientHistory
        ? `${waterPoint.observationCount} observations`
        : 'Baseline only (<5 observations)',
    },
  ];

  const totalScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(factors.reduce((sum, f) => sum + f.weightedContribution, 0))
    )
  );

  // Confidence computation (strictly penalized by unverified source & stale age)
  let confidencePct = 30;
  if (waterPoint.verificationStatus === 'OFFICIAL_VERIFIED') confidencePct += 32;
  else if (waterPoint.verificationStatus === 'FIELD_VERIFIED') confidencePct += 24;
  else if (waterPoint.verificationStatus === 'COMMUNITY_CANDIDATE') confidencePct += 8;
  else confidencePct += 2; // OSM_DISCOVERY

  if (ageHours !== null) {
    if (ageHours <= 24) confidencePct += 24;
    else if (ageHours <= 72) confidencePct += 14;
    else if (ageHours <= 168) confidencePct -= 8;
    else confidencePct -= 22;
  } else {
    confidencePct -= 18;
  }

  confidencePct += Math.min(14, waterPoint.evidenceCount * 2);
  if (waterPoint.sensorStatus !== 'NO_SENSOR') confidencePct += 8;
  if (!hasSufficientHistory) confidencePct -= 5;

  confidencePct = Math.max(10, Math.min(98, Math.round(confidencePct)));

  let confidenceLabel: ConfidenceLabel = 'LOW';
  if (confidencePct >= 75) confidenceLabel = 'HIGH';
  else if (confidencePct >= 48) confidenceLabel = 'MEDIUM';

  return {
    score: totalScore,
    confidencePct,
    confidenceLabel,
    formulaVersion: 'NRIE-Score-1.0',
    factors,
    reasons,
    staleWarning,
  };
}

/**
 * Module C — Restoration Proof Engine
 * Determines whether repair evidence and independent verification checks meet
 * the threshold to mark a water point operational again.
 */
export interface RestorationReadiness {
  readyToResolve: boolean;
  restorationConfidence: number;
  checklistPassed: boolean;
  independentCheckCount: number;
  missingRequirements: string[];
}

export function evaluateRestorationProof(
  incident: IncidentRecord,
  verifications: VerificationRecord[],
  maintenanceNotes: string,
  hasAfterEvidence: boolean,
  checklist: Record<string, boolean>
): RestorationReadiness {
  const missingRequirements: string[] = [];
  const checklistValues = Object.values(checklist);
  const checklistPassed =
    checklistValues.length >= 3 && checklistValues.every((v) => v === true);

  if (!checklistPassed) {
    missingRequirements.push('Complete all physical restoration checklist items');
  }
  if (!maintenanceNotes || maintenanceNotes.trim().length < 10) {
    missingRequirements.push('Provide detailed field maintenance repair notes (>=10 chars)');
  }

  const restorationChecks = verifications.filter(
    (v) =>
      v.incidentId === incident.id &&
      v.verificationType === 'RESTORATION_PROOF' &&
      v.outcome === 'OPERATIONAL_CONFIRMED'
  );

  const uniqueVerifiers = new Set(restorationChecks.map((v) => v.verifierId));
  if (uniqueVerifiers.size < 1) {
    missingRequirements.push('At least 1 independent restoration verification confirmation is required');
  }

  let restorationConfidence = 20;
  if (checklistPassed) restorationConfidence += 28;
  if (hasAfterEvidence) restorationConfidence += 18;
  if (maintenanceNotes.trim().length >= 10) restorationConfidence += 12;
  restorationConfidence += Math.min(22, uniqueVerifiers.size * 20);
  restorationConfidence = Math.min(99, restorationConfidence);

  return {
    readyToResolve: missingRequirements.length === 0,
    restorationConfidence,
    checklistPassed,
    independentCheckCount: uniqueVerifiers.size,
    missingRequirements,
  };
}

/**
 * Statistical anomaly detection across incidents for a water point or ward.
 */
export function detectStatisticalAnomalies(
  waterPointId: string,
  ward: string,
  allIncidents: IncidentRecord[],
  nowMs: number = Date.now()
): string[] {
  const flags: string[] = [];
  const fourteenDaysAgo = nowMs - 14 * 24 * 60 * 60 * 1000;

  const pointIncidents14d = allIncidents.filter(
    (i) => i.waterPointId === waterPointId && Date.parse(i.createdAt) >= fourteenDaysAgo
  );
  if (pointIncidents14d.length >= 3) {
    flags.push('ANOMALY_REPEAT_FAILURE_14D');
  }

  const wardCounts = new Map<string, number>();
  for (const inc of allIncidents) {
    if (Date.parse(inc.createdAt) >= fourteenDaysAgo && inc.ward) {
      wardCounts.set(inc.ward, (wardCounts.get(inc.ward) ?? 0) + 1);
    }
  }
  const counts = Array.from(wardCounts.values());
  if (counts.length >= 2) {
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    const variance =
      counts.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / counts.length;
    const stdDev = Math.sqrt(variance);
    const currentWardCount = wardCounts.get(ward) ?? 0;
    if (stdDev > 0 && (currentWardCount - mean) / stdDev >= 1.4 && currentWardCount >= 3) {
      flags.push('ANOMALY_WARD_CLUSTER_ZSCORE');
    }
  }

  return flags;
}

/**
 * Alternative Water Access Finder
 * Strictly excludes unverified discovery points and unavailable/maintenance points.
 */
export function findVerifiedAlternatives(
  targetPoint: WaterPoint,
  allPoints: WaterPoint[],
  limit: number = 4,
  nowMs: number = Date.now()
): AlternativeWaterPoint[] {
  return allPoints
    .filter(
      (p) =>
        p.id !== targetPoint.id &&
        p.effectiveStatus === 'OPERATIONAL' &&
        (p.verificationStatus === 'OFFICIAL_VERIFIED' ||
          p.verificationStatus === 'FIELD_VERIFIED')
    )
    .map((p) => {
      const distanceMeters = haversineMeters(
        targetPoint.latitude,
        targetPoint.longitude,
        p.latitude,
        p.longitude
      );
      const walkingMinutes = Math.max(1, Math.round(distanceMeters / 75));
      const freshnessHours = hoursBetween(p.lastVerifiedAt, nowMs);
      const roundedFreshness =
        freshnessHours !== null ? Math.round(freshnessHours) : null;
      let cautionNote: string | null = null;
      if (roundedFreshness === null || roundedFreshness > 72) {
        cautionNote =
          'Verification older than 72h — confirm availability on arrival';
      }
      return {
        waterPoint: p,
        distanceMeters,
        walkingMinutes,
        freshnessHours: roundedFreshness,
        cautionNote,
      };
    })
    .sort((a, b) => a.distanceMeters - b.distanceMeters)
    .slice(0, limit);
}

export function deriveEffectiveStatus(
  wp: Pick<
    WaterPoint,
    'adminVerifiedStatus' | 'sensorStatus' | 'reportedStatus' | 'verificationStatus'
  >
): WaterPointStatus {
  if (wp.verificationStatus === 'OSM_DISCOVERY' && wp.adminVerifiedStatus === 'UNKNOWN') {
    return wp.reportedStatus !== 'UNKNOWN' ? wp.reportedStatus : 'UNKNOWN';
  }
  if (wp.adminVerifiedStatus === 'MAINTENANCE' || wp.adminVerifiedStatus === 'UNAVAILABLE') {
    return wp.adminVerifiedStatus;
  }
  if (wp.sensorStatus !== 'NO_SENSOR' && wp.sensorStatus === 'UNAVAILABLE') {
    return 'UNAVAILABLE';
  }
  if (wp.reportedStatus === 'DEGRADED' && wp.adminVerifiedStatus === 'OPERATIONAL') {
    return 'DEGRADED';
  }
  return wp.adminVerifiedStatus !== 'UNKNOWN' ? wp.adminVerifiedStatus : wp.reportedStatus;
}

/**
 * High-Urgency Failure classification:
 * Unresolved incidents with HIGH or CRITICAL severity.
 */
export function isHighUrgencyIncident(
  incident: Pick<IncidentRecord, 'stage' | 'severity'>
): boolean {
  return (
    incident.stage !== 'RESOLVED' &&
    (incident.severity === 'HIGH' || incident.severity === 'CRITICAL')
  );
}

export interface ProximityEvaluationInput {
  latitude: number;
  longitude: number;
  incidents: IncidentRecord[];
  waterPoints: WaterPoint[];
  insideIncidentIds?: string[];
  lastAlertedAtByIncident?: Record<string, number>;
  radiusMeters?: number;
  hysteresisMeters?: number;
  cooldownMs?: number;
  nowMs?: number;
}

export interface ProximityEvaluationResult {
  triggeredAlerts: ProximityAlertMatch[];
  activeInsideAlerts: ProximityAlertMatch[];
  nextInsideIncidentIds: string[];
  updatedAlertTimestamps: Record<string, number>;
  nearestHighUrgencyDistanceMeters: number | null;
}

/**
 * Evaluates whether a user or field worker has entered a 500m radius of any
 * open High-Urgency water infrastructure failure, applying geofence hysteresis
 * and cooldown suppression so notifications trigger cleanly on entry.
 */
export function evaluateProximityAlerts(
  input: ProximityEvaluationInput
): ProximityEvaluationResult {
  const radiusMeters = input.radiusMeters ?? DEFAULT_PROXIMITY_RADIUS_METERS;
  const hysteresisMeters = input.hysteresisMeters ?? PROXIMITY_HYSTERESIS_METERS;
  const cooldownMs = input.cooldownMs ?? DEFAULT_PROXIMITY_COOLDOWN_MS;
  const nowMs = input.nowMs ?? Date.now();

  const previouslyInside = new Set(input.insideIncidentIds ?? []);
  const updatedAlertTimestamps: Record<string, number> = {
    ...(input.lastAlertedAtByIncident ?? {}),
  };

  const wpById = new Map<string, WaterPoint>();
  for (const wp of input.waterPoints) {
    wpById.set(wp.id, wp);
  }

  const triggeredAlerts: ProximityAlertMatch[] = [];
  const activeInsideAlerts: ProximityAlertMatch[] = [];
  const nextInsideSet = new Set<string>();
  let nearestHighUrgencyDistanceMeters: number | null = null;

  for (const inc of input.incidents) {
    if (!isHighUrgencyIncident(inc)) continue;
    const wp = wpById.get(inc.waterPointId);
    if (!wp) continue;

    const distanceMeters = haversineMeters(
      input.latitude,
      input.longitude,
      wp.latitude,
      wp.longitude
    );

    if (
      nearestHighUrgencyDistanceMeters === null ||
      distanceMeters < nearestHighUrgencyDistanceMeters
    ) {
      nearestHighUrgencyDistanceMeters = distanceMeters;
    }

    const wasInside = previouslyInside.has(inc.id);
    const exitThreshold = radiusMeters + hysteresisMeters;

    if (wasInside) {
      if (distanceMeters <= exitThreshold) {
        nextInsideSet.add(inc.id);
        activeInsideAlerts.push({
          incidentId: inc.id,
          waterPointId: wp.id,
          waterPointName: wp.name,
          ward: wp.ward,
          severity: inc.severity,
          stage: inc.stage,
          category: inc.category,
          title: inc.title,
          distanceMeters,
          latitude: wp.latitude,
          longitude: wp.longitude,
          alternatives: findVerifiedAlternatives(wp, input.waterPoints, 2, nowMs),
        });
      }
      continue;
    }

    if (distanceMeters <= radiusMeters) {
      nextInsideSet.add(inc.id);
      const match: ProximityAlertMatch = {
        incidentId: inc.id,
        waterPointId: wp.id,
        waterPointName: wp.name,
        ward: wp.ward,
        severity: inc.severity,
        stage: inc.stage,
        category: inc.category,
        title: inc.title,
        distanceMeters,
        latitude: wp.latitude,
        longitude: wp.longitude,
        alternatives: findVerifiedAlternatives(wp, input.waterPoints, 2, nowMs),
      };
      activeInsideAlerts.push(match);

      const lastAlertedMs = updatedAlertTimestamps[inc.id] ?? 0;
      if (nowMs - lastAlertedMs >= cooldownMs) {
        triggeredAlerts.push(match);
        updatedAlertTimestamps[inc.id] = nowMs;
      }
    }
  }

  triggeredAlerts.sort((a, b) => a.distanceMeters - b.distanceMeters);
  activeInsideAlerts.sort((a, b) => a.distanceMeters - b.distanceMeters);

  return {
    triggeredAlerts,
    activeInsideAlerts,
    nextInsideIncidentIds: Array.from(nextInsideSet),
    updatedAlertTimestamps,
    nearestHighUrgencyDistanceMeters,
  };
}
