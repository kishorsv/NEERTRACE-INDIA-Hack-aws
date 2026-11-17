import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import { computeReliabilityAssessment, deriveEffectiveStatus } from '../shared/nrie';
import type {
  AuditLogRecord,
  DataSourceRecord,
  DeviceTelemetryRecord,
  IncidentRecord,
  MaintenanceJob,
  NotificationRecord,
  ReportRecord,
  UserRecord,
  VerificationRecord,
  WaterPoint,
} from '../shared/types';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = process.env.NEERTRACE_DB_PATH || path.join(DATA_DIR, 'neertrace.db');
export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
db.pragma('temp_store = MEMORY');
db.pragma('cache_size = -16000');
db.pragma('foreign_keys = ON');

let dbLatencyRecorder: ((durationMs: number) => void) | null = null;

export function setDbLatencyRecorder(recorder: ((durationMs: number) => void) | null): void {
  dbLatencyRecorder = recorder;
}

export function measureDb<T>(fn: () => T): T {
  const start = performance.now();
  try {
    return fn();
  } finally {
    if (dbLatencyRecorder) {
      dbLatencyRecorder(performance.now() - start);
    }
  }
}

export function getDatabasePath(): string {
  return DB_PATH;
}

export function runWalCheckpoint(): { busy: number; log: number; checkpointed: number } {
  const res = db.pragma('wal_checkpoint(TRUNCATE)') as Array<{
    busy: number;
    log: number;
    checkpointed: number;
  }>;
  return res[0] || { busy: 0, log: 0, checkpointed: 0 };
}

export function quickIntegrityCheck(): string {
  const res = db.pragma('quick_check') as Array<{ quick_check: string }>;
  return res[0]?.quick_check || 'unknown';
}

export async function createDatabaseBackup(targetPath?: string): Promise<{
  backupPath: string;
  sizeBytes: number;
  durationMs: number;
}> {
  const backupDir = path.join(path.dirname(DB_PATH), 'backups');
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }
  const resolvedPath =
    targetPath ||
    path.join(backupDir, `neertrace-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  const start = performance.now();
  await db.backup(resolvedPath);
  const durationMs = Number((performance.now() - start).toFixed(2));
  const stats = fs.statSync(resolvedPath);
  return {
    backupPath: resolvedPath,
    sizeBytes: stats.size,
    durationMs,
  };
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      passwordHash TEXT NOT NULL,
      role TEXT NOT NULL,
      ward TEXT NOT NULL DEFAULT 'Ward 24 - Devaraja',
      emailVerified INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS water_points (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      ward TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      category TEXT NOT NULL,
      operatingSchedule TEXT NOT NULL,
      verificationStatus TEXT NOT NULL,
      reportedStatus TEXT NOT NULL,
      sensorStatus TEXT NOT NULL DEFAULT 'NO_SENSOR',
      adminVerifiedStatus TEXT NOT NULL,
      effectiveStatus TEXT NOT NULL,
      lastVerifiedAt TEXT,
      reliabilityScore INTEGER NOT NULL DEFAULT 50,
      confidencePct INTEGER NOT NULL DEFAULT 30,
      confidenceLabel TEXT NOT NULL DEFAULT 'LOW',
      evidenceCount INTEGER NOT NULL DEFAULT 0,
      dataSource TEXT NOT NULL,
      isDemoData INTEGER NOT NULL DEFAULT 0,
      uptimeObservedPct REAL,
      observationCount INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      waterPointId TEXT NOT NULL,
      incidentId TEXT,
      userId TEXT NOT NULL,
      userName TEXT NOT NULL,
      userRole TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      distanceMeters INTEGER,
      photoUrl TEXT,
      confidence REAL NOT NULL,
      flagsJson TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'ACCEPTED',
      idempotencyKey TEXT UNIQUE,
      isDemoData INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      waterPointId TEXT NOT NULL,
      stage TEXT NOT NULL,
      severity TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      reportCount INTEGER NOT NULL DEFAULT 1,
      uniqueReporterCount INTEGER NOT NULL DEFAULT 1,
      assignedToUserId TEXT,
      overrideReason TEXT,
      anomalyFlagsJson TEXT NOT NULL DEFAULT '[]',
      restorationConfidence INTEGER,
      aiSummary TEXT,
      isDemoData INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      resolvedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS verification_records (
      id TEXT PRIMARY KEY,
      waterPointId TEXT NOT NULL,
      incidentId TEXT,
      verifierId TEXT NOT NULL,
      verifierName TEXT NOT NULL,
      verifierRole TEXT NOT NULL,
      verificationType TEXT NOT NULL,
      outcome TEXT NOT NULL,
      checklistJson TEXT NOT NULL DEFAULT '{}',
      photoUrl TEXT,
      notes TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS maintenance_jobs (
      id TEXT PRIMARY KEY,
      incidentId TEXT NOT NULL,
      waterPointId TEXT NOT NULL,
      assignedToId TEXT NOT NULL,
      assignedToName TEXT NOT NULL,
      status TEXT NOT NULL,
      beforePhotoUrl TEXT,
      afterPhotoUrl TEXT,
      workNotes TEXT NOT NULL DEFAULT '',
      checklistJson TEXT NOT NULL DEFAULT '{}',
      startedAt TEXT,
      completedAt TEXT,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      userId TEXT,
      targetRole TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      entityId TEXT,
      deliveryStatus TEXT NOT NULL DEFAULT 'DELIVERED',
      retries INTEGER NOT NULL DEFAULT 0,
      read INTEGER NOT NULL DEFAULT 0,
      expiresAt TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actorId TEXT NOT NULL,
      actorName TEXT NOT NULL,
      actorRole TEXT NOT NULL,
      action TEXT NOT NULL,
      targetType TEXT NOT NULL,
      targetId TEXT NOT NULL,
      reason TEXT,
      detailsJson TEXT NOT NULL DEFAULT '{}',
      requestId TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS data_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      adapterType TEXT NOT NULL,
      status TEXT NOT NULL,
      lastSyncAt TEXT,
      recordCount INTEGER NOT NULL DEFAULT 0,
      reliabilityNote TEXT NOT NULL,
      errorMessage TEXT
    );

    CREATE TABLE IF NOT EXISTS device_telemetry (
      id TEXT PRIMARY KEY,
      waterPointId TEXT NOT NULL,
      flowLpm REAL NOT NULL,
      pressureBar REAL NOT NULL,
      tdsPpm REAL NOT NULL,
      sensorConfirmedOperational INTEGER NOT NULL,
      recordedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      token TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      expiresAt TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_reports_wp ON reports(waterPointId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_reports_user ON reports(userId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_reports_incident ON reports(incidentId, status);
    CREATE INDEX IF NOT EXISTS idx_incidents_wp ON incidents(waterPointId, stage);
    CREATE INDEX IF NOT EXISTS idx_incidents_stage ON incidents(stage, updatedAt DESC);
    CREATE INDEX IF NOT EXISTS idx_verif_wp ON verification_records(waterPointId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(userId, read, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_role ON notifications(targetRole, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_maint_assigned ON maintenance_jobs(assignedToId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_maint_incident ON maintenance_jobs(incidentId);
    CREATE INDEX IF NOT EXISTS idx_tel_wp ON device_telemetry(waterPointId, recordedAt DESC);
    CREATE INDEX IF NOT EXISTS idx_wp_status_score ON water_points(effectiveStatus, reliabilityScore DESC);
    CREATE INDEX IF NOT EXISTS idx_wp_ward ON water_points(ward);
  `);

  seedPilotDataIfEmpty();

  const allWaterPoints = db.prepare('SELECT id FROM water_points').all() as Array<{ id: string }>;
  for (const row of allWaterPoints) {
    recalculateAndPersistWaterPoint(row.id);
  }
}

function seedPilotDataIfEmpty(): void {
  const existingCount = (db.prepare('SELECT COUNT(*) as c FROM water_points').get() as { c: number }).c;
  if (existingCount > 0) return;

  const now = Date.now();
  const hoursAgo = (h: number) => new Date(now - h * 3600 * 1000).toISOString();
  const daysAgo = (d: number) => new Date(now - d * 86400 * 1000).toISOString();
  const demoPassHash = bcrypt.hashSync('Neertrace@2026', 8);

  const insertUser = db.prepare(`
    INSERT INTO users (id, email, name, passwordHash, role, ward, emailVerified, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)
  `);

  const seedUsers = [
    ['usr-cit-1', 'ananya.citizen@neertrace.in', 'Ananya Rao', demoPassHash, 'CITIZEN', 'Ward 24 - Devaraja', daysAgo(45)],
    ['usr-cit-2', 'karthik.citizen@neertrace.in', 'Karthik Gowda', demoPassHash, 'CITIZEN', 'Ward 24 - Devaraja', daysAgo(30)],
    ['usr-fw-1', 'mahesh.field@neertrace.in', 'Mahesh Kumar', demoPassHash, 'FIELD_WORKER', 'Ward 22 - Mandi Mohalla', daysAgo(60)],
    ['usr-ops-1', 'raghavendra.ops@neertrace.in', 'Raghavendra Kulkarni', demoPassHash, 'OPS_MANAGER', 'Mysuru Central Zone', daysAgo(90)],
    ['usr-admin-1', 'kavitha.admin@neertrace.in', 'Dr. Kavitha Murthy', demoPassHash, 'SUPER_ADMIN', 'Mysuru City Municipal', daysAgo(120)],
  ];
  for (const u of seedUsers) insertUser.run(...u);

  const insertWp = db.prepare(`
    INSERT INTO water_points (
      id, code, name, address, ward, latitude, longitude, category, operatingSchedule,
      verificationStatus, reportedStatus, sensorStatus, adminVerifiedStatus, effectiveStatus,
      lastVerifiedAt, reliabilityScore, confidencePct, confidenceLabel, evidenceCount,
      dataSource, isDemoData, uptimeObservedPct, observationCount, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `);

  const pilotPoints = [
    {
      id: 'wp-mys-01',
      code: 'MYS-DRJ-001',
      name: 'K.R. Circle Public Drinking Water Kiosk',
      address: 'K.R. Circle, Sayyaji Rao Road, Mysuru 570001',
      ward: 'Ward 24 - Devaraja',
      lat: 12.3078,
      lon: 76.6528,
      cat: 'PUBLIC_KIOSK',
      sched: '06:00 - 21:00 IST',
      ver: 'OFFICIAL_VERIFIED',
      rep: 'OPERATIONAL',
      sens: 'OPERATIONAL',
      adm: 'OPERATIONAL',
      lastVer: hoursAgo(3),
      ev: 9,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 96,
      obs: 18,
    },
    {
      id: 'wp-mys-02',
      code: 'MYS-PAL-002',
      name: 'Mysuru Palace North Gate Water Unit',
      address: 'Albert Victor Road, Palace North Gate, Mysuru 570001',
      ward: 'Ward 24 - Devaraja',
      lat: 12.3065,
      lon: 76.6556,
      cat: 'RO_ATM_PLANT',
      sched: '05:30 - 22:00 IST',
      ver: 'OFFICIAL_VERIFIED',
      rep: 'OPERATIONAL',
      sens: 'NO_SENSOR',
      adm: 'OPERATIONAL',
      lastVer: hoursAgo(6),
      ev: 7,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 92,
      obs: 14,
    },
    {
      id: 'wp-mys-03',
      code: 'MYS-BUS-003',
      name: 'Suburb KSRTC Bus Stand Standpost',
      address: 'Bangalore-Nilgiri Road, Lashkar Mohalla, Mysuru 570001',
      ward: 'Ward 21 - Lashkar',
      lat: 12.3132,
      lon: 76.6579,
      cat: 'TRANSIT_HUB_TAP',
      sched: '24 Hours',
      ver: 'FIELD_VERIFIED',
      rep: 'UNAVAILABLE',
      sens: 'NO_SENSOR',
      adm: 'UNAVAILABLE',
      lastVer: hoursAgo(4),
      ev: 6,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 68,
      obs: 11,
    },
    {
      id: 'wp-mys-04',
      code: 'MYS-RLY-004',
      name: 'Mysuru Junction Railway Forecourt Tap',
      address: 'Irwin Road, Railway Station Entrance, Mysuru 570001',
      ward: 'Ward 22 - Mandi Mohalla',
      lat: 12.3156,
      lon: 76.6458,
      cat: 'TRANSIT_HUB_TAP',
      sched: '24 Hours',
      ver: 'OFFICIAL_VERIFIED',
      rep: 'DEGRADED',
      sens: 'DEGRADED',
      adm: 'OPERATIONAL',
      lastVer: hoursAgo(10),
      ev: 5,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 81,
      obs: 9,
    },
    {
      id: 'wp-mys-05',
      code: 'MYS-DEV-005',
      name: 'Devaraja Market West Arcade Kiosk',
      address: 'Dhanavantri Road, Devaraja Market, Mysuru 570001',
      ward: 'Ward 24 - Devaraja',
      lat: 12.3095,
      lon: 76.6502,
      cat: 'PUBLIC_KIOSK',
      sched: '06:00 - 20:30 IST',
      ver: 'OFFICIAL_VERIFIED',
      rep: 'OPERATIONAL',
      sens: 'NO_SENSOR',
      adm: 'OPERATIONAL',
      lastVer: hoursAgo(12),
      ev: 6,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 91,
      obs: 12,
    },
    {
      id: 'wp-mys-06',
      code: 'MYS-KUK-006',
      name: 'Kukkarahalli Lake East Gate RO Station',
      address: 'Hunsur Road Gate, Kukkarahalli, Mysuru 570006',
      ward: 'Ward 36 - Saraswathipuram',
      lat: 12.3094,
      lon: 76.6334,
      cat: 'RO_ATM_PLANT',
      sched: '05:30 - 19:30 IST',
      ver: 'FIELD_VERIFIED',
      rep: 'OPERATIONAL',
      sens: 'NO_SENSOR',
      adm: 'OPERATIONAL',
      lastVer: hoursAgo(18),
      ev: 4,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 89,
      obs: 8,
    },
    {
      id: 'wp-mys-07',
      code: 'MYS-SAR-007',
      name: 'Saraswathipuram 4th Main Standpost',
      address: '4th Main Road, Saraswathipuram, Mysuru 570009',
      ward: 'Ward 36 - Saraswathipuram',
      lat: 12.3009,
      lon: 76.6368,
      cat: 'STANDPOST_TAP',
      sched: '06:00 - 11:00, 17:00 - 20:00 IST',
      ver: 'FIELD_VERIFIED',
      rep: 'MAINTENANCE',
      sens: 'NO_SENSOR',
      adm: 'MAINTENANCE',
      lastVer: hoursAgo(2),
      ev: 5,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 74,
      obs: 10,
    },
    {
      id: 'wp-mys-08',
      code: 'MYS-ZOO-008',
      name: 'Nazarbad Zoo Plaza Drinking Water Point',
      address: 'Indiranagar Main Rd, Nazarbad, Mysuru 570010',
      ward: 'Ward 51 - Nazarbad',
      lat: 12.3022,
      lon: 76.6641,
      cat: 'PUBLIC_KIOSK',
      sched: '08:00 - 18:30 IST',
      ver: 'OFFICIAL_VERIFIED',
      rep: 'OPERATIONAL',
      sens: 'OPERATIONAL',
      adm: 'OPERATIONAL',
      lastVer: hoursAgo(5),
      ev: 8,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 97,
      obs: 15,
    },
    {
      id: 'wp-mys-09',
      code: 'MYS-CHM-009',
      name: 'Chamundi Foothills Pilgrims Tap Point',
      address: 'Chamundi Hill Steps Base, Mysuru 570010',
      ward: 'Ward 54 - Chamundi Foothills',
      lat: 12.2837,
      lon: 76.6689,
      cat: 'PUBLIC_KIOSK',
      sched: '05:00 - 21:00 IST',
      ver: 'FIELD_VERIFIED',
      rep: 'OPERATIONAL',
      sens: 'NO_SENSOR',
      adm: 'OPERATIONAL',
      lastVer: hoursAgo(36),
      ev: 4,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 88,
      obs: 7,
    },
    {
      id: 'wp-mys-10',
      code: 'MYS-VJN-010',
      name: 'Vijayanagar Water Tank Circle Unit',
      address: '1st Stage Water Tank Rd, Vijayanagar, Mysuru 570017',
      ward: 'Ward 18 - Vijayanagar',
      lat: 12.3278,
      lon: 76.6209,
      cat: 'RO_ATM_PLANT',
      sched: '06:00 - 20:00 IST',
      ver: 'OSM_DISCOVERY',
      rep: 'UNKNOWN',
      sens: 'NO_SENSOR',
      adm: 'UNKNOWN',
      lastVer: null,
      ev: 0,
      src: 'OpenStreetMap Discovery Candidate',
      up: null,
      obs: 1,
    },
    {
      id: 'wp-mys-11',
      code: 'MYS-BNM-011',
      name: 'Bannimantap Depot Public Tap',
      address: 'Mysore-Bangalore Hwy, Bannimantap, Mysuru 570015',
      ward: 'Ward 14 - Bannimantap',
      lat: 12.3282,
      lon: 76.6548,
      cat: 'HANDPUMP_BOREWELL',
      sched: '06:00 - 21:00 IST',
      ver: 'FIELD_VERIFIED',
      rep: 'OPERATIONAL',
      sens: 'NO_SENSOR',
      adm: 'OPERATIONAL',
      lastVer: daysAgo(5),
      ev: 3,
      src: 'Mysuru Pilot Registry (Demo)',
      up: 79,
      obs: 6,
    },
    {
      id: 'wp-mys-12',
      code: 'MYS-HBL-012',
      name: 'Hebbal Industrial Gate Community Kiosk',
      address: 'KRS Road, Hebbal 2nd Stage, Mysuru 570016',
      ward: 'Ward 05 - Hebbal',
      lat: 12.3452,
      lon: 76.6122,
      cat: 'PUBLIC_KIOSK',
      sched: '06:30 - 20:00 IST',
      ver: 'OSM_DISCOVERY',
      rep: 'UNKNOWN',
      sens: 'NO_SENSOR',
      adm: 'UNKNOWN',
      lastVer: null,
      ev: 0,
      src: 'OpenStreetMap Discovery Candidate',
      up: null,
      obs: 0,
    },
  ];

  for (const p of pilotPoints) {
    const eff = deriveEffectiveStatus({
      adminVerifiedStatus: p.adm as WaterPoint['adminVerifiedStatus'],
      sensorStatus: p.sens as WaterPoint['sensorStatus'],
      reportedStatus: p.rep as WaterPoint['reportedStatus'],
      verificationStatus: p.ver as WaterPoint['verificationStatus'],
    });
    const assessment = computeReliabilityAssessment(
      {
        verificationStatus: p.ver as WaterPoint['verificationStatus'],
        adminVerifiedStatus: p.adm as WaterPoint['adminVerifiedStatus'],
        reportedStatus: p.rep as WaterPoint['reportedStatus'],
        sensorStatus: p.sens as WaterPoint['sensorStatus'],
        lastVerifiedAt: p.lastVer,
        evidenceCount: p.ev,
        uptimeObservedPct: p.up,
        observationCount: p.obs,
      },
      [],
      []
    );
    insertWp.run(
      p.id,
      p.code,
      p.name,
      p.address,
      p.ward,
      p.lat,
      p.lon,
      p.cat,
      p.sched,
      p.ver,
      p.rep,
      p.sens,
      p.adm,
      eff,
      p.lastVer,
      assessment.score,
      assessment.confidencePct,
      assessment.confidenceLabel,
      p.ev,
      p.src,
      p.up,
      p.obs,
      daysAgo(30),
      hoursAgo(1)
    );
  }

  // Seed incidents (one verified failure at Suburb Bus Stand, one maintenance in progress at Saraswathipuram, one suspected at Railway Forecourt, one historical resolved)
  const insertInc = db.prepare(`
    INSERT INTO incidents (
      id, waterPointId, stage, severity, category, title, summary,
      reportCount, uniqueReporterCount, assignedToUserId, overrideReason,
      anomalyFlagsJson, restorationConfidence, aiSummary, isDemoData, createdAt, updatedAt, resolvedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);

  insertInc.run(
    'inc-demo-01',
    'wp-mys-03',
    'VERIFIED',
    'HIGH',
    'NO_WATER',
    'Complete supply interruption at Suburb Bus Stand',
    'Two independent commuter reports confirmed zero discharge across all 3 taps; Operations verified isolation valve failure.',
    2,
    2,
    null,
    null,
    '["PROXIMITY_CORROBORATED"]',
    null,
    'Deterministic NRIE confirmed multi-signal corroboration (2 distinct reporters within 120m). Nearest verified operational alternative is K.R. Circle Kiosk (~780m).',
    hoursAgo(8),
    hoursAgo(4),
    null
  );

  insertInc.run(
    'inc-demo-02',
    'wp-mys-07',
    'REPAIR_IN_PROGRESS',
    'MEDIUM',
    'DAMAGED_TAP',
    'Leaking brass spindle and low pressure at Saraswathipuram 4th Main',
    'Field technician Mahesh Kumar dispatched; spindle replacement underway before restoration proof check.',
    2,
    2,
    'usr-fw-1',
    null,
    '[]',
    null,
    'Maintenance assigned and active. Awaiting post-repair flow verification and after-photo evidence.',
    hoursAgo(14),
    hoursAgo(2),
    null
  );

  insertInc.run(
    'inc-demo-03',
    'wp-mys-04',
    'SUSPECTED',
    'LOW',
    'LOW_FLOW',
    'Reduced pressure reported at Railway Forecourt Tap',
    'Single citizen report plus telemetry pressure dip (0.6 bar); awaiting independent corroboration.',
    1,
    1,
    null,
    null,
    '["SINGLE_REPORTER_AWAITING_CORROBORATION"]',
    null,
    'Unverified single report; NRIE retains SUSPECTED status until a second independent user or field check confirms.',
    hoursAgo(5),
    hoursAgo(5),
    null
  );

  insertInc.run(
    'inc-demo-04',
    'wp-mys-01',
    'RESOLVED',
    'MEDIUM',
    'MAINTENANCE_ISSUE',
    'Filter cartridge flush & tap seal replacement at K.R. Circle',
    'Scheduled preventive maintenance completed and confirmed by independent verification.',
    1,
    1,
    'usr-fw-1',
    null,
    '[]',
    94,
    'Restored with 94% verification confidence.',
    daysAgo(6),
    daysAgo(5),
    daysAgo(5)
  );

  // Seed reports
  const insertRep = db.prepare(`
    INSERT INTO reports (
      id, waterPointId, incidentId, userId, userName, userRole, category, description,
      latitude, longitude, distanceMeters, photoUrl, confidence, flagsJson, status,
      idempotencyKey, isDemoData, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACCEPTED', ?, 1, ?)
  `);

  insertRep.run(
    'rep-demo-01',
    'wp-mys-03',
    'inc-demo-01',
    'usr-cit-1',
    'Ananya Rao',
    'CITIZEN',
    'NO_WATER',
    'All three stainless steel push-taps at the Suburb Bus Stand bay are completely dry since morning.',
    12.3133,
    76.6580,
    16,
    null,
    0.72,
    '["PROXIMITY_MATCH_HIGH"]',
    'idem-demo-01',
    hoursAgo(8)
  );
  insertRep.run(
    'rep-demo-02',
    'wp-mys-03',
    'inc-demo-01',
    'usr-cit-2',
    'Karthik Gowda',
    'CITIZEN',
    'NO_WATER',
    'Confirmed no water flow from main standpost; nearby commuters directed elsewhere.',
    12.3130,
    76.6577,
    31,
    null,
    0.74,
    '["PROXIMITY_MATCH_HIGH"]',
    'idem-demo-02',
    hoursAgo(7)
  );
  insertRep.run(
    'rep-demo-03',
    'wp-mys-04',
    'inc-demo-03',
    'usr-cit-1',
    'Ananya Rao',
    'CITIZEN',
    'LOW_FLOW',
    'Very thin trickle at railway forecourt tap.',
    12.3155,
    76.6459,
    16,
    null,
    0.62,
    '["PROXIMITY_MATCH_HIGH"]',
    'idem-demo-03',
    hoursAgo(5)
  );

  // Seed verification records
  const insertVer = db.prepare(`
    INSERT INTO verification_records (
      id, waterPointId, incidentId, verifierId, verifierName, verifierRole,
      verificationType, outcome, checklistJson, photoUrl, notes, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertVer.run(
    'ver-demo-01',
    'wp-mys-01',
    'inc-demo-04',
    'usr-ops-1',
    'Raghavendra Kulkarni',
    'OPS_MANAGER',
    'RESTORATION_PROOF',
    'OPERATIONAL_CONFIRMED',
    JSON.stringify({ valveSealed: true, flowContinuous: true, drainageClear: true }),
    null,
    'Post-flush verification confirmed steady 11.4 L/min across all nozzles.',
    daysAgo(5)
  );
  insertVer.run(
    'ver-demo-02',
    'wp-mys-03',
    'inc-demo-01',
    'usr-ops-1',
    'Raghavendra Kulkarni',
    'OPS_MANAGER',
    'INITIAL_INSPECTION',
    'FAILURE_CONFIRMED',
    JSON.stringify({ supplyLineActive: false, tapMechanismIntact: true }),
    null,
    'Verified feeder gate valve failure at Suburb Bus Stand junction.',
    hoursAgo(4)
  );
  insertVer.run(
    'ver-demo-03',
    'wp-mys-08',
    null,
    'usr-fw-1',
    'Mahesh Kumar',
    'FIELD_WORKER',
    'ROUTINE_AUDIT',
    'OPERATIONAL_CONFIRMED',
    JSON.stringify({ flowContinuous: true, tapIntact: true, hygieneAcceptable: true }),
    null,
    'Routine morning check at Zoo Plaza kiosk passed.',
    hoursAgo(5)
  );

  // Seed maintenance job for inc-demo-02
  db.prepare(`
    INSERT INTO maintenance_jobs (
      id, incidentId, waterPointId, assignedToId, assignedToName, status,
      beforePhotoUrl, afterPhotoUrl, workNotes, checklistJson, startedAt, completedAt, createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'job-demo-01',
    'inc-demo-02',
    'wp-mys-07',
    'usr-fw-1',
    'Mahesh Kumar',
    'IN_PROGRESS',
    null,
    null,
    'Disassembled leaking tap bonnet; replacing 15mm brass spindle washer.',
    JSON.stringify({ supplyIsolated: true, tapIntact: false, flowContinuous: false, drainageClear: true }),
    hoursAgo(3),
    null,
    hoursAgo(12)
  );

  // Seed telemetry for sensor-equipped points
  const insertTel = db.prepare(`
    INSERT INTO device_telemetry (id, waterPointId, flowLpm, pressureBar, tdsPpm, sensorConfirmedOperational, recordedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertTel.run('tel-01', 'wp-mys-01', 11.4, 1.8, 142, 1, hoursAgo(1));
  insertTel.run('tel-02', 'wp-mys-04', 2.1, 0.6, 168, 1, hoursAgo(2));
  insertTel.run('tel-03', 'wp-mys-08', 10.8, 1.7, 134, 1, hoursAgo(1));

  // Seed data sources
  const insertSrc = db.prepare(`
    INSERT INTO data_sources (id, name, adapterType, status, lastSyncAt, recordCount, reliabilityNote, errorMessage)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertSrc.run(
    'src-pilot',
    'Mysuru Pilot Verified Registry (Demo)',
    'MANUAL_VERIFIED_IMPORT',
    'ACTIVE',
    hoursAgo(1),
    10,
    'Seeded pilot dataset explicitly labeled as demo data for end-to-end Mysuru testing.',
    null
  );
  insertSrc.run(
    'src-osm',
    'OpenStreetMap Overpass API (Mysuru)',
    'OSM_OVERPASS',
    'ACTIVE',
    hoursAgo(6),
    2,
    'Discovery candidates only — OSM nodes are never presented as officially verified availability without field/admin confirmation.',
    null
  );
  insertSrc.run(
    'src-iot',
    'IoT Flow & Pressure Telemetry Stream',
    'IOT_TELEMETRY',
    'STANDBY',
    hoursAgo(1),
    3,
    'Connected only to 3 instrumented kiosks; non-sensor points rely on field & citizen evidence.',
    null
  );
  insertSrc.run(
    'src-citizen',
    'Citizen & Field Evidence Adapter',
    'CITIZEN_FIELD_STREAM',
    'ACTIVE',
    hoursAgo(5),
    3,
    'Multi-signal ingestion with Haversine proximity validation and duplicate suppression.',
    null
  );

  // Seed initial notifications
  const insertNotif = db.prepare(`
    INSERT INTO notifications (id, userId, targetRole, type, title, message, entityId, deliveryStatus, retries, read, expiresAt, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'DELIVERED', 0, 0, ?, ?)
  `);
  insertNotif.run(
    'not-01',
    null,
    'OPS_MANAGER',
    'VERIFICATION_REQUIRED',
    'Verified failure awaiting assignment: Suburb Bus Stand',
    'Suburb KSRTC Bus Stand Standpost failure is verified; assign a field technician.',
    'inc-demo-01',
    daysAgo(-7),
    hoursAgo(4)
  );
  insertNotif.run(
    'not-02',
    'usr-fw-1',
    'FIELD_WORKER',
    'JOB_ASSIGNED',
    'Active repair: Saraswathipuram 4th Main Standpost',
    'Submit after-repair checklist & trigger Restoration Proof check once complete.',
    'job-demo-01',
    daysAgo(-7),
    hoursAgo(12)
  );

  // Seed audit log
  db.prepare(`
    INSERT INTO audit_logs (id, actorId, actorName, actorRole, action, targetType, targetId, reason, detailsJson, requestId, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'aud-01',
    'usr-ops-1',
    'Raghavendra Kulkarni',
    'OPS_MANAGER',
    'INCIDENT_VERIFIED',
    'INCIDENT',
    'inc-demo-01',
    'Confirmed via physical inspection and 2 corroborated citizen reports',
    JSON.stringify({ waterPointId: 'wp-mys-03' }),
    'req-seed-001',
    hoursAgo(4)
  );
}

export function rowToWaterPoint(row: Record<string, unknown>): WaterPoint {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    address: String(row.address),
    ward: String(row.ward),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    category: row.category as WaterPoint['category'],
    operatingSchedule: String(row.operatingSchedule),
    verificationStatus: row.verificationStatus as WaterPoint['verificationStatus'],
    reportedStatus: row.reportedStatus as WaterPoint['reportedStatus'],
    sensorStatus: row.sensorStatus as WaterPoint['sensorStatus'],
    adminVerifiedStatus: row.adminVerifiedStatus as WaterPoint['adminVerifiedStatus'],
    effectiveStatus: row.effectiveStatus as WaterPoint['effectiveStatus'],
    lastVerifiedAt: row.lastVerifiedAt ? String(row.lastVerifiedAt) : null,
    reliabilityScore: Number(row.reliabilityScore),
    confidencePct: Number(row.confidencePct),
    confidenceLabel: row.confidenceLabel as WaterPoint['confidenceLabel'],
    evidenceCount: Number(row.evidenceCount),
    dataSource: String(row.dataSource),
    isDemoData: Boolean(row.isDemoData),
    uptimeObservedPct: row.uptimeObservedPct !== null && row.uptimeObservedPct !== undefined ? Number(row.uptimeObservedPct) : null,
    observationCount: Number(row.observationCount),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export function rowToReport(row: Record<string, unknown>): ReportRecord {
  return {
    id: String(row.id),
    waterPointId: String(row.waterPointId),
    waterPointName: row.waterPointName ? String(row.waterPointName) : undefined,
    incidentId: row.incidentId ? String(row.incidentId) : null,
    userId: String(row.userId),
    userName: String(row.userName),
    userRole: row.userRole as ReportRecord['userRole'],
    category: row.category as ReportRecord['category'],
    description: String(row.description),
    latitude: row.latitude !== null && row.latitude !== undefined ? Number(row.latitude) : null,
    longitude: row.longitude !== null && row.longitude !== undefined ? Number(row.longitude) : null,
    distanceMeters: row.distanceMeters !== null && row.distanceMeters !== undefined ? Number(row.distanceMeters) : null,
    photoUrl: row.photoUrl ? String(row.photoUrl) : null,
    confidence: Number(row.confidence),
    flags: JSON.parse(String(row.flagsJson || '[]')),
    status: row.status as ReportRecord['status'],
    idempotencyKey: row.idempotencyKey ? String(row.idempotencyKey) : null,
    isDemoData: Boolean(row.isDemoData),
    createdAt: String(row.createdAt),
  };
}

export function rowToIncident(row: Record<string, unknown>): IncidentRecord {
  return {
    id: String(row.id),
    waterPointId: String(row.waterPointId),
    waterPointName: row.waterPointName ? String(row.waterPointName) : undefined,
    ward: row.ward ? String(row.ward) : undefined,
    stage: row.stage as IncidentRecord['stage'],
    severity: row.severity as IncidentRecord['severity'],
    category: row.category as IncidentRecord['category'],
    title: String(row.title),
    summary: String(row.summary),
    reportCount: Number(row.reportCount),
    uniqueReporterCount: Number(row.uniqueReporterCount),
    assignedToUserId: row.assignedToUserId ? String(row.assignedToUserId) : null,
    assignedToName: row.assignedToName ? String(row.assignedToName) : null,
    overrideReason: row.overrideReason ? String(row.overrideReason) : null,
    anomalyFlags: JSON.parse(String(row.anomalyFlagsJson || '[]')),
    restorationConfidence: row.restorationConfidence !== null && row.restorationConfidence !== undefined ? Number(row.restorationConfidence) : null,
    aiSummary: row.aiSummary ? String(row.aiSummary) : null,
    isDemoData: Boolean(row.isDemoData),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    resolvedAt: row.resolvedAt ? String(row.resolvedAt) : null,
  };
}

export function rowToVerification(row: Record<string, unknown>): VerificationRecord {
  return {
    id: String(row.id),
    waterPointId: String(row.waterPointId),
    incidentId: row.incidentId ? String(row.incidentId) : null,
    verifierId: String(row.verifierId),
    verifierName: String(row.verifierName),
    verifierRole: row.verifierRole as VerificationRecord['verifierRole'],
    verificationType: row.verificationType as VerificationRecord['verificationType'],
    outcome: row.outcome as VerificationRecord['outcome'],
    checklist: JSON.parse(String(row.checklistJson || '{}')),
    photoUrl: row.photoUrl ? String(row.photoUrl) : null,
    notes: String(row.notes),
    createdAt: String(row.createdAt),
  };
}

export function rowToMaintenance(row: Record<string, unknown>): MaintenanceJob {
  return {
    id: String(row.id),
    incidentId: String(row.incidentId),
    waterPointId: String(row.waterPointId),
    waterPointName: row.waterPointName ? String(row.waterPointName) : undefined,
    ward: row.ward ? String(row.ward) : undefined,
    latitude: row.latitude !== undefined && row.latitude !== null ? Number(row.latitude) : undefined,
    longitude: row.longitude !== undefined && row.longitude !== null ? Number(row.longitude) : undefined,
    assignedToId: String(row.assignedToId),
    assignedToName: String(row.assignedToName),
    status: row.status as MaintenanceJob['status'],
    beforePhotoUrl: row.beforePhotoUrl ? String(row.beforePhotoUrl) : null,
    afterPhotoUrl: row.afterPhotoUrl ? String(row.afterPhotoUrl) : null,
    workNotes: String(row.workNotes),
    checklist: JSON.parse(String(row.checklistJson || '{}')),
    startedAt: row.startedAt ? String(row.startedAt) : null,
    completedAt: row.completedAt ? String(row.completedAt) : null,
    createdAt: String(row.createdAt),
  };
}

export function rowToNotification(row: Record<string, unknown>): NotificationRecord {
  return {
    id: String(row.id),
    userId: row.userId ? String(row.userId) : null,
    targetRole: row.targetRole as NotificationRecord['targetRole'],
    type: row.type as NotificationRecord['type'],
    title: String(row.title),
    message: String(row.message),
    entityId: row.entityId ? String(row.entityId) : null,
    deliveryStatus: row.deliveryStatus as NotificationRecord['deliveryStatus'],
    retries: Number(row.retries),
    read: Boolean(row.read),
    expiresAt: String(row.expiresAt),
    createdAt: String(row.createdAt),
  };
}

export function rowToAuditLog(row: Record<string, unknown>): AuditLogRecord {
  return {
    id: String(row.id),
    actorId: String(row.actorId),
    actorName: String(row.actorName),
    actorRole: row.actorRole as AuditLogRecord['actorRole'],
    action: String(row.action),
    targetType: String(row.targetType),
    targetId: String(row.targetId),
    reason: row.reason ? String(row.reason) : null,
    details: JSON.parse(String(row.detailsJson || '{}')),
    requestId: String(row.requestId),
    createdAt: String(row.createdAt),
  };
}

export function rowToDataSource(row: Record<string, unknown>): DataSourceRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    adapterType: row.adapterType as DataSourceRecord['adapterType'],
    status: row.status as DataSourceRecord['status'],
    lastSyncAt: row.lastSyncAt ? String(row.lastSyncAt) : null,
    recordCount: Number(row.recordCount),
    reliabilityNote: String(row.reliabilityNote),
    errorMessage: row.errorMessage ? String(row.errorMessage) : null,
  };
}

export function rowToTelemetry(row: Record<string, unknown>): DeviceTelemetryRecord {
  return {
    id: String(row.id),
    waterPointId: String(row.waterPointId),
    flowLpm: Number(row.flowLpm),
    pressureBar: Number(row.pressureBar),
    tdsPpm: Number(row.tdsPpm),
    sensorConfirmedOperational: Boolean(row.sensorConfirmedOperational),
    recordedAt: String(row.recordedAt),
  };
}

export function rowToUser(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    role: row.role as UserRecord['role'],
    ward: String(row.ward),
    emailVerified: Boolean(row.emailVerified),
    createdAt: String(row.createdAt),
  };
}

export function recalculateAndPersistWaterPoint(waterPointId: string): WaterPoint | null {
  const row = db.prepare('SELECT * FROM water_points WHERE id = ?').get(waterPointId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const wp = rowToWaterPoint(row);
  const verifications = (db.prepare('SELECT * FROM verification_records WHERE waterPointId = ? ORDER BY createdAt DESC').all(waterPointId) as Record<string, unknown>[]).map(rowToVerification);
  const incidents = (db.prepare('SELECT * FROM incidents WHERE waterPointId = ? ORDER BY createdAt DESC').all(waterPointId) as Record<string, unknown>[]).map(rowToIncident);

  const effectiveStatus = deriveEffectiveStatus(wp);
  const assessment = computeReliabilityAssessment(wp, verifications, incidents);
  const nowIso = new Date().toISOString();

  db.prepare(`
    UPDATE water_points
    SET effectiveStatus = ?, reliabilityScore = ?, confidencePct = ?, confidenceLabel = ?, updatedAt = ?
    WHERE id = ?
  `).run(
    effectiveStatus,
    assessment.score,
    assessment.confidencePct,
    assessment.confidenceLabel,
    nowIso,
    waterPointId
  );

  const updated = db.prepare('SELECT * FROM water_points WHERE id = ?').get(waterPointId) as Record<string, unknown>;
  return rowToWaterPoint(updated);
}

export function queryNearbyOperationalCandidates(
  centerLat: number,
  centerLon: number,
  excludeId: string,
  deltaDegrees = 0.08
): WaterPoint[] {
  const rows = measureDb(
    () =>
      db
        .prepare(
          `SELECT * FROM water_points
           WHERE id != ?
             AND effectiveStatus IN ('OPERATIONAL', 'DEGRADED')
             AND verificationStatus != 'OSM_DISCOVERY'
             AND latitude BETWEEN ? AND ?
             AND longitude BETWEEN ? AND ?`
        )
        .all(
          excludeId,
          centerLat - deltaDegrees,
          centerLat + deltaDegrees,
          centerLon - deltaDegrees,
          centerLon + deltaDegrees
        ) as Record<string, unknown>[]
  );
  if (rows.length >= 4) {
    return rows.map(rowToWaterPoint);
  }
  const fallbackRows = measureDb(
    () =>
      db
        .prepare(
          `SELECT * FROM water_points
           WHERE id != ?
             AND effectiveStatus IN ('OPERATIONAL', 'DEGRADED')
             AND verificationStatus != 'OSM_DISCOVERY'
           LIMIT 50`
        )
        .all(excludeId) as Record<string, unknown>[]
  );
  return fallbackRows.map(rowToWaterPoint);
}
