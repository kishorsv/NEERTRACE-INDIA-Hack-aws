export type UserRole = 'CITIZEN' | 'FIELD_WORKER' | 'OPS_MANAGER' | 'SUPER_ADMIN';

export type WaterPointStatus =
  | 'OPERATIONAL'
  | 'DEGRADED'
  | 'UNAVAILABLE'
  | 'MAINTENANCE'
  | 'UNKNOWN';

export type VerificationStatus =
  | 'OFFICIAL_VERIFIED'
  | 'FIELD_VERIFIED'
  | 'OSM_DISCOVERY'
  | 'COMMUNITY_CANDIDATE';

export type WaterPointCategory =
  | 'PUBLIC_KIOSK'
  | 'RO_ATM_PLANT'
  | 'STANDPOST_TAP'
  | 'TRANSIT_HUB_TAP'
  | 'HANDPUMP_BOREWELL';

export type IncidentStage =
  | 'SUBMITTED'
  | 'SUSPECTED'
  | 'CORROBORATED'
  | 'VERIFIED'
  | 'ASSIGNED'
  | 'REPAIR_IN_PROGRESS'
  | 'RESTORATION_CHECK'
  | 'RESOLVED';

export type IncidentSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type ReportCategory =
  | 'NO_WATER'
  | 'LOW_FLOW'
  | 'DAMAGED_TAP'
  | 'SUSPECTED_CONTAMINATION'
  | 'MAINTENANCE_ISSUE';

export type ConfidenceLabel = 'HIGH' | 'MEDIUM' | 'LOW';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  ward: string;
  emailVerified: boolean;
  createdAt: string;
}

export interface ScoreFactor {
  key: string;
  label: string;
  weight: number;
  rawValue: number;
  weightedContribution: number;
  note: string;
}

export interface ReliabilityAssessment {
  score: number;
  confidencePct: number;
  confidenceLabel: ConfidenceLabel;
  formulaVersion: string;
  factors: ScoreFactor[];
  reasons: string[];
  staleWarning: string | null;
}

export interface WaterPoint {
  id: string;
  code: string;
  name: string;
  address: string;
  ward: string;
  latitude: number;
  longitude: number;
  category: WaterPointCategory;
  operatingSchedule: string;
  verificationStatus: VerificationStatus;
  reportedStatus: WaterPointStatus;
  sensorStatus: WaterPointStatus | 'NO_SENSOR';
  adminVerifiedStatus: WaterPointStatus;
  effectiveStatus: WaterPointStatus;
  lastVerifiedAt: string | null;
  reliabilityScore: number;
  confidencePct: number;
  confidenceLabel: ConfidenceLabel;
  evidenceCount: number;
  dataSource: string;
  isDemoData: boolean;
  uptimeObservedPct: number | null;
  observationCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ReportRecord {
  id: string;
  waterPointId: string;
  waterPointName?: string;
  incidentId: string | null;
  userId: string;
  userName: string;
  userRole: UserRole;
  category: ReportCategory;
  description: string;
  latitude: number | null;
  longitude: number | null;
  distanceMeters: number | null;
  photoUrl: string | null;
  confidence: number;
  flags: string[];
  status: 'ACCEPTED' | 'FLAGGED_DUPLICATE' | 'FLAGGED_SUSPICIOUS' | 'MODERATED';
  idempotencyKey: string | null;
  isDemoData: boolean;
  createdAt: string;
}

export interface IncidentRecord {
  id: string;
  waterPointId: string;
  waterPointName?: string;
  ward?: string;
  stage: IncidentStage;
  severity: IncidentSeverity;
  category: ReportCategory;
  title: string;
  summary: string;
  reportCount: number;
  uniqueReporterCount: number;
  assignedToUserId: string | null;
  assignedToName?: string | null;
  overrideReason: string | null;
  anomalyFlags: string[];
  restorationConfidence: number | null;
  aiSummary: string | null;
  isDemoData: boolean;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface VerificationRecord {
  id: string;
  waterPointId: string;
  incidentId: string | null;
  verifierId: string;
  verifierName: string;
  verifierRole: UserRole;
  verificationType: 'INITIAL_INSPECTION' | 'RESTORATION_PROOF' | 'ROUTINE_AUDIT' | 'ADMIN_OVERRIDE';
  outcome: 'OPERATIONAL_CONFIRMED' | 'FAILURE_CONFIRMED' | 'DEGRADED_CONFIRMED' | 'INCONCLUSIVE';
  checklist: Record<string, boolean>;
  photoUrl: string | null;
  notes: string;
  createdAt: string;
}

export interface MaintenanceJob {
  id: string;
  incidentId: string;
  waterPointId: string;
  waterPointName?: string;
  ward?: string;
  latitude?: number;
  longitude?: number;
  assignedToId: string;
  assignedToName: string;
  status: 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED_PENDING_CHECK' | 'VERIFIED_RESTORED';
  beforePhotoUrl: string | null;
  afterPhotoUrl: string | null;
  workNotes: string;
  checklist: Record<string, boolean>;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  userId: string | null;
  targetRole: UserRole | 'ALL';
  type:
    | 'INCIDENT_NEW'
    | 'VERIFICATION_REQUIRED'
    | 'JOB_ASSIGNED'
    | 'MAINTENANCE_UPDATE'
    | 'RESTORATION_CHECK'
    | 'HIGH_URGENCY_PROXIMITY'
    | 'SYSTEM_ALERT';
  title: string;
  message: string;
  entityId: string | null;
  deliveryStatus: 'DELIVERED' | 'RETRY_QUEUED' | 'EXPIRED';
  retries: number;
  read: boolean;
  expiresAt: string;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole | 'SYSTEM';
  action: string;
  targetType: string;
  targetId: string;
  reason: string | null;
  details: Record<string, unknown>;
  requestId: string;
  createdAt: string;
}

export interface DataSourceRecord {
  id: string;
  name: string;
  adapterType: 'OSM_OVERPASS' | 'MANUAL_VERIFIED_IMPORT' | 'IOT_TELEMETRY' | 'CITIZEN_FIELD_STREAM';
  status: 'ACTIVE' | 'DEGRADED' | 'STANDBY';
  lastSyncAt: string | null;
  recordCount: number;
  reliabilityNote: string;
  errorMessage: string | null;
}

export interface DeviceTelemetryRecord {
  id: string;
  waterPointId: string;
  flowLpm: number;
  pressureBar: number;
  tdsPpm: number;
  sensorConfirmedOperational: boolean;
  recordedAt: string;
}

export interface AlternativeWaterPoint {
  waterPoint: WaterPoint;
  distanceMeters: number;
  walkingMinutes: number;
  freshnessHours: number | null;
  cautionNote: string | null;
}

export interface ProximityAlertMatch {
  incidentId: string;
  waterPointId: string;
  waterPointName: string;
  ward: string;
  severity: IncidentSeverity;
  stage: IncidentStage;
  category: ReportCategory;
  title: string;
  distanceMeters: number;
  latitude: number;
  longitude: number;
  alternatives: AlternativeWaterPoint[];
}

export interface ProximityCheckResponse {
  radiusMeters: number;
  triggeredAlerts: ProximityAlertMatch[];
  activeInsideAlerts: ProximityAlertMatch[];
  nextInsideIncidentIds: string[];
  nearestHighUrgencyDistanceMeters: number | null;
  persistedNotificationsCount: number;
}
