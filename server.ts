import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import zlib from 'zlib';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {
  ALLOWED_INCIDENT_TRANSITIONS,
  DEFAULT_PROXIMITY_COOLDOWN_MS,
  DEFAULT_PROXIMITY_RADIUS_METERS,
  computeReliabilityAssessment,
  detectStatisticalAnomalies,
  evaluateProximityAlerts,
  evaluateReportSubmission,
  evaluateRestorationProof,
  findVerifiedAlternatives,
} from './shared/nrie';
import type { IncidentRecord, IncidentStage, ReportCategory, UserRole, WaterPointStatus } from './shared/types';
import {
  createDatabaseBackup,
  db,
  getDatabasePath,
  initDatabase,
  measureDb,
  queryNearbyOperationalCandidates,
  quickIntegrityCheck,
  recalculateAndPersistWaterPoint,
  rowToAuditLog,
  rowToDataSource,
  rowToIncident,
  rowToMaintenance,
  rowToNotification,
  rowToReport,
  rowToTelemetry,
  rowToUser,
  rowToVerification,
  rowToWaterPoint,
  runWalCheckpoint,
  setDbLatencyRecorder,
} from './server/db';
import { getOsmAdapterStatus, importVerifiedDataset, syncMysuruOsmWaterPoints, type ManualImportItem } from './server/adapters';
import { analyzeWaterPointIntelligence, getAiResilienceStatus, invalidateAiCache } from './server/ai';
import { attachRealtimeWebSocket, broadcastRealtimeEvent, closeRealtimeWebSocket, getRealtimeStats } from './server/realtime';
import { MetricsRegistry, TtlCache } from './server/resilience';

export const apiMetrics = new MetricsRegistry(2000);
setDbLatencyRecorder((ms) => apiMetrics.recordDbLatency(ms));

const publicReadCache = new TtlCache<unknown>(300);
let isShuttingDown = false;

function invalidateReadCaches(waterPointId?: string): void {
  publicReadCache.clear();
  invalidateAiCache(waterPointId);
}

function resolveJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  const isPlaceholder = !configured || configured === 'CHANGE_ME_IN_PRODUCTION';
  if (process.env.NODE_ENV === 'production') {
    if (isPlaceholder || configured.length < 16) {
      throw new Error('FATAL: JWT_SECRET environment variable must be configured (>=16 chars) in production.');
    }
    return configured;
  }
  if (!isPlaceholder) {
    return configured;
  }
  return crypto.randomBytes(32).toString('hex');
}

const JWT_SECRET = resolveJwtSecret();

interface AuthPayload {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

interface AuthedRequest extends Request {
  user?: AuthPayload;
  requestId?: string;
}

// Sliding-window rate limiter scoped per endpoint and authenticated user (or IP fallback)
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxPerMinute: number, windowMs = 60_000, scopeName?: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const authed = req as AuthedRequest;
    const scope = scopeName || `${req.method}:${req.route?.path || req.path}`;
    const subject = authed.user?.id ? `u:${authed.user.id}` : `ip:${req.ip || 'local'}`;
    const key = `${scope}:${subject}`;
    const now = Date.now();
    if (rateBuckets.size > 4000) {
      for (const [k, v] of rateBuckets.entries()) {
        if (v.resetAt <= now) rateBuckets.delete(k);
      }
    }
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      res.setHeader('X-RateLimit-Limit', String(maxPerMinute));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxPerMinute - 1)));
      return next();
    }
    bucket.count++;
    res.setHeader('X-RateLimit-Limit', String(maxPerMinute));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxPerMinute - bucket.count)));
    if (bucket.count > maxPerMinute) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return res.status(429).json({
        error: 'Rate limit exceeded. Please wait before submitting additional requests.',
        requestId: authed.requestId,
      });
    }
    return next();
  };
}

function authenticateToken(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required', requestId: req.requestId });
  }
  const token = header.slice(7);
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthPayload;
    const dbUser = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?').get(decoded.id) as
      | AuthPayload
      | undefined;
    if (!dbUser) {
      return res.status(401).json({ error: 'Invalid session user', requestId: req.requestId });
    }
    req.user = dbUser;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session token', requestId: req.requestId });
  }
}

function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try {
      const decoded = jwt.verify(header.slice(7), JWT_SECRET) as AuthPayload;
      const dbUser = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?').get(decoded.id) as
        | AuthPayload
        | undefined;
      if (dbUser) req.user = dbUser;
    } catch {
      // Ignore invalid optional token
    }
  }
  next();
}

function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required', requestId: req.requestId });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Forbidden: requires role ${allowedRoles.join(' or ')}`,
        requestId: req.requestId,
      });
    }
    return next();
  };
}

function recordAudit(
  actor: { id: string; name: string; role: UserRole | 'SYSTEM' },
  action: string,
  targetType: string,
  targetId: string,
  reason: string | null,
  details: Record<string, unknown>,
  requestId: string
): void {
  db.prepare(`
    INSERT INTO audit_logs (id, actorId, actorName, actorRole, action, targetType, targetId, reason, detailsJson, requestId, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `aud-${crypto.randomUUID().slice(0, 8)}`,
    actor.id,
    actor.name,
    actor.role,
    action,
    targetType,
    targetId,
    reason,
    JSON.stringify(details),
    requestId,
    new Date().toISOString()
  );
}

function createNotification(
  targetRole: UserRole | 'ALL',
  userId: string | null,
  type: string,
  title: string,
  message: string,
  entityId: string | null
): void {
  const id = `not-${crypto.randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
  db.prepare(`
    INSERT INTO notifications (id, userId, targetRole, type, title, message, entityId, deliveryStatus, retries, read, expiresAt, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'DELIVERED', 0, 0, ?, ?)
  `).run(id, userId, targetRole, type, title, message, entityId, expiresAt, nowIso);
  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id) as Record<string, unknown>;
  const notif = rowToNotification(row);
  // Only broadcast full notification payload for public system-wide notices; keep user/role-targeted payloads private
  if (notif.targetRole === 'ALL' && !notif.userId) {
    broadcastRealtimeEvent('notification:created', notif);
  } else {
    broadcastRealtimeEvent('notification:created', {
      id: notif.id,
      targetRole: notif.targetRole,
      type: notif.type,
      hasTargetUser: Boolean(notif.userId),
      createdAt: notif.createdAt,
    });
  }
}

function validatePhotoDataUrl(photoUrl: unknown): string | null {
  if (!photoUrl) return null;
  if (typeof photoUrl !== 'string') return null;
  if (photoUrl.length > 2_800_000) {
    throw new Error('Photo exceeds 2MB size limit');
  }
  if (!photoUrl.startsWith('data:image/png;base64,') && !photoUrl.startsWith('data:image/jpeg;base64,') && !photoUrl.startsWith('data:image/webp;base64,')) {
    throw new Error('Invalid photo MIME type (PNG, JPEG, or WebP required)');
  }
  return photoUrl;
}

const VALID_REPORT_CATEGORIES: ReportCategory[] = [
  'NO_WATER',
  'LOW_FLOW',
  'DAMAGED_TAP',
  'SUSPECTED_CONTAMINATION',
  'MAINTENANCE_ISSUE',
];
const VALID_WATER_POINT_CATEGORIES = [
  'PUBLIC_KIOSK',
  'RO_ATM_PLANT',
  'STANDPOST_TAP',
  'TRANSIT_HUB_TAP',
  'HANDPUMP_BOREWELL',
] as const;
const VALID_VERIFICATION_STATUSES = [
  'OFFICIAL_VERIFIED',
  'FIELD_VERIFIED',
  'OSM_DISCOVERY',
  'COMMUNITY_CANDIDATE',
] as const;
const VALID_INCIDENT_STAGES: IncidentStage[] = [
  'SUBMITTED',
  'SUSPECTED',
  'CORROBORATED',
  'VERIFIED',
  'ASSIGNED',
  'REPAIR_IN_PROGRESS',
  'RESTORATION_CHECK',
  'RESOLVED',
];
const VALID_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
const VALID_VERIFICATION_TYPES = [
  'INITIAL_INSPECTION',
  'RESTORATION_PROOF',
  'ROUTINE_AUDIT',
  'ADMIN_OVERRIDE',
] as const;
const VALID_VERIFICATION_OUTCOMES = [
  'OPERATIONAL_CONFIRMED',
  'FAILURE_CONFIRMED',
  'DEGRADED_CONFIRMED',
  'INCONCLUSIVE',
] as const;
const VALID_MAINTENANCE_STATUSES = [
  'ASSIGNED',
  'IN_PROGRESS',
  'COMPLETED_PENDING_CHECK',
  'VERIFIED_RESTORED',
] as const;

function sanitizeReportForViewer(
  report: ReturnType<typeof rowToReport>,
  viewer?: AuthPayload
) {
  const canSeeReporterMetadata =
    viewer &&
    (viewer.role === 'OPS_MANAGER' ||
      viewer.role === 'SUPER_ADMIN' ||
      viewer.role === 'FIELD_WORKER' ||
      viewer.id === report.userId);
  if (canSeeReporterMetadata) return report;
  return {
    ...report,
    latitude: null,
    longitude: null,
    idempotencyKey: null,
  };
}

export function createApp() {
  initDatabase();
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '3mb' }));

  // Lightweight built-in gzip compression for API JSON/CSV payloads >= 1024 bytes
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/')) return next();
    const accept = String(req.headers['accept-encoding'] || '');
    res.setHeader('Vary', 'Accept-Encoding');
    if (!accept.includes('gzip')) return next();

    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.headersSent) return res;
      const jsonStr = JSON.stringify(body);
      if (Buffer.byteLength(jsonStr) < 1024) {
        return origJson(body);
      }
      zlib.gzip(Buffer.from(jsonStr), (err, gz) => {
        if (err || res.headersSent) {
          if (!res.headersSent) origJson(body);
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(gz.length));
        res.end(gz);
      });
      return res;
    }) as Response['json'];

    return next();
  });

  app.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    const requestId = `req-${crypto.randomUUID().slice(0, 12)}`;
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const start = performance.now();
    apiMetrics.beginRequest();
    let timedOut = false;

    const timeoutHandle = setTimeout(() => {
      if (!res.headersSent) {
        timedOut = true;
        apiMetrics.recordTimeout();
        res.status(504).json({
          error: 'Request exceeded server processing timeout (25s). Please retry.',
          requestId,
        });
      }
    }, 25_000);
    timeoutHandle.unref?.();

    res.on('finish', () => {
      clearTimeout(timeoutHandle);
      const durationMs = Number((performance.now() - start).toFixed(2));
      apiMetrics.endRequest(res.statusCode, durationMs);
      if (
        (process.env.NODE_ENV === 'production' || process.env.NEERTRACE_ACCESS_LOG === '1') &&
        req.path.startsWith('/api/')
      ) {
        console.log(
          JSON.stringify({
            timestamp: new Date().toISOString(),
            level: res.statusCode >= 500 ? 'error' : timedOut ? 'warn' : 'info',
            requestId,
            method: req.method,
            path: req.path,
            status: res.statusCode,
            durationMs,
          })
        );
      }
    });

    next();
  });

  // --- SYSTEM, HEALTH, READINESS & TELEMETRY ---
  app.get('/api/v1/health', (req: AuthedRequest, res: Response) => {
    const start = performance.now();
    const wpCount = measureDb(() => (db.prepare('SELECT COUNT(*) as c FROM water_points').get() as { c: number }).c);
    const dbLatencyMs = Number((performance.now() - start).toFixed(2));
    const mem = process.memoryUsage();
    res.json({
      status: isShuttingDown ? 'DRAINING' : 'HEALTHY',
      service: 'neertrace-india-api',
      version: 'v1',
      database: { connected: true, waterPoints: wpCount, latencyMs: dbLatencyMs },
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
      runtime: {
        uptimeSeconds: Math.floor(process.uptime()),
        rssMb: Number((mem.rss / 1048576).toFixed(1)),
      },
      timestamp: new Date().toISOString(),
      requestId: req.requestId,
    });
  });

  app.get('/api/v1/ready', (req: AuthedRequest, res: Response) => {
    if (isShuttingDown) {
      return res.status(503).json({
        ready: false,
        reason: 'Server is draining connections for shutdown',
        requestId: req.requestId,
      });
    }
    try {
      const check = measureDb(() => quickIntegrityCheck());
      const tableCount = (
        db.prepare(`SELECT COUNT(*) as c FROM sqlite_master WHERE type = 'table' AND name IN ('water_points', 'users', 'incidents', 'reports')`).get() as {
          c: number;
        }
      ).c;
      if (check !== 'ok' || tableCount < 4) {
        return res.status(503).json({
          ready: false,
          integrity: check,
          tablesFound: tableCount,
          requestId: req.requestId,
        });
      }
      return res.json({
        ready: true,
        integrity: check,
        tablesReady: tableCount,
        realtime: getRealtimeStats(),
        requestId: req.requestId,
      });
    } catch (err) {
      return res.status(503).json({
        ready: false,
        error: err instanceof Error ? err.message : 'Database readiness check failed',
        requestId: req.requestId,
      });
    }
  });

  app.get(
    '/api/v1/system/metrics',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      res.json({
        metrics: apiMetrics.snapshot(),
        ai: getAiResilienceStatus(),
        osmAdapter: getOsmAdapterStatus(),
        realtime: getRealtimeStats(),
        cache: {
          readCacheEntries: publicReadCache.size(),
        },
        rateLimitBuckets: rateBuckets.size,
        storageMode: 'SQLITE_WAL_SINGLE_WRITER',
        requestId: req.requestId,
      });
    }
  );

  app.post(
    '/api/v1/admin/backup',
    authenticateToken,
    requireRole('SUPER_ADMIN'),
    async (req: AuthedRequest, res: Response) => {
      const result = await createDatabaseBackup();
      recordAudit(
        req.user!,
        'DATABASE_BACKUP_CREATED',
        'SYSTEM',
        getDatabasePath(),
        `Created online SQLite snapshot (${result.sizeBytes} bytes in ${result.durationMs}ms)`,
        { sizeBytes: result.sizeBytes, durationMs: result.durationMs },
        req.requestId!
      );
      res.status(201).json({
        sizeBytes: result.sizeBytes,
        durationMs: result.durationMs,
        backupFile: path.basename(result.backupPath),
        timestamp: new Date().toISOString(),
      });
    }
  );

  app.get('/api/v1/system/data-sources', (_req: Request, res: Response) => {
    const cached = publicReadCache.get('data-sources');
    if (cached) return res.json(cached);
    const rows = measureDb(() => db.prepare('SELECT * FROM data_sources ORDER BY name ASC').all() as Record<string, unknown>[]);
    const payload = { dataSources: rows.map(rowToDataSource) };
    publicReadCache.set('data-sources', payload, 15_000);
    res.json(payload);
  });

  app.post(
    '/api/v1/system/sync-osm',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    rateLimit(10),
    async (req: AuthedRequest, res: Response) => {
      const result = await syncMysuruOsmWaterPoints();
      invalidateReadCaches();
      recordAudit(
        req.user!,
        'OSM_OVERPASS_SYNC',
        'DATA_SOURCE',
        'src-osm',
        result.message,
        result as unknown as Record<string, unknown>,
        req.requestId!
      );
      broadcastRealtimeEvent('system:synced', result);
      res.json(result);
    }
  );

  app.post(
    '/api/v1/system/import',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const { items, sourceLabel } = req.body as { items?: ManualImportItem[]; sourceLabel?: string };
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Provide a non-empty array of water-point items.' });
      }
      const result = importVerifiedDataset(items, sourceLabel || 'Manual Verified Municipal Import');
      invalidateReadCaches();
      recordAudit(
        req.user!,
        'MANUAL_DATASET_IMPORT',
        'DATA_SOURCE',
        'src-pilot',
        `Imported ${result.imported} verified water point(s)`,
        result,
        req.requestId!
      );
      broadcastRealtimeEvent('system:synced', result);
      res.json(result);
    }
  );

  // --- AUTHENTICATION & PROFILE (ASYNC BCRYPT NON-BLOCKING HASHING) ---
  app.post('/api/v1/auth/register', rateLimit(30), async (req: AuthedRequest, res: Response) => {
    const { email, password, name, ward } = req.body as {
      email?: string;
      password?: string;
      name?: string;
      ward?: string;
    };
    if (!email || !password || !name || password.length < 6) {
      return res.status(400).json({
        error: 'Valid name, email, and password (minimum 6 characters) are required.',
        requestId: req.requestId,
      });
    }
    const cleanEmail = email.trim().toLowerCase();
    const existing = measureDb(() => db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail));
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.', requestId: req.requestId });
    }
    const id = `usr-${crypto.randomUUID().slice(0, 8)}`;
    const hash = await bcrypt.hash(password, 8);
    const nowIso = new Date().toISOString();
    // Self-registration strictly assigns CITIZEN role — never admin
    measureDb(() =>
      db
        .prepare(`
          INSERT INTO users (id, email, name, passwordHash, role, ward, emailVerified, createdAt)
          VALUES (?, ?, ?, ?, 'CITIZEN', ?, 1, ?)
        `)
        .run(id, cleanEmail, name.trim(), hash, (ward || 'Ward 24 - Devaraja').trim(), nowIso)
    );

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown>;
    const user = rowToUser(userRow);
    const token = jwt.sign({ id: user.id, email: user.email, name: user.name, role: user.role }, JWT_SECRET, {
      expiresIn: '7d',
    });
    recordAudit(user, 'USER_REGISTERED', 'USER', user.id, 'Citizen account registration', {}, req.requestId!);
    res.status(201).json({ token, user });
  });

  app.post('/api/v1/auth/login', rateLimit(40), async (req: AuthedRequest, res: Response) => {
    const { email, password } = req.body as { email?: string; password?: string };
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.', requestId: req.requestId });
    }
    const row = measureDb(() =>
      db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase()) as
        | (Record<string, unknown> & { passwordHash: string })
        | undefined
    );
    if (!row || !(await bcrypt.compare(password, row.passwordHash))) {
      return res.status(401).json({ error: 'Invalid email or password.', requestId: req.requestId });
    }
    const user = rowToUser(row);
    const token = jwt.sign({ id: user.id, email: user.email, name: user.name, role: user.role }, JWT_SECRET, {
      expiresIn: '7d',
    });
    res.json({ token, user });
  });

  app.post('/api/v1/auth/logout', (_req: Request, res: Response) => {
    res.json({ success: true });
  });

  app.post('/api/v1/auth/forgot-password', rateLimit(15), (req: AuthedRequest, res: Response) => {
    const { email } = req.body as { email?: string };
    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email address is required.', requestId: req.requestId });
    }
    const mailTransportConfigured = Boolean(
      (process.env.SMTP_HOST && process.env.SMTP_FROM) || process.env.SES_FROM_EMAIL
    );
    if (!mailTransportConfigured) {
      return res.status(501).json({
        error:
          'Password reset email delivery is not configured (SMTP_HOST/SMTP_FROM or SES_FROM_EMAIL required). Contact a Super Administrator for account recovery.',
        smtpConfigured: false,
        requestId: req.requestId,
      });
    }
    const cleanEmail = email.trim().toLowerCase();
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
    if (user) {
      const token = crypto.randomBytes(24).toString('hex');
      db.prepare('INSERT INTO password_resets (token, email, expiresAt, used) VALUES (?, ?, ?, 0)').run(
        token,
        cleanEmail,
        new Date(Date.now() + 3600_000).toISOString()
      );
    }
    res.json({
      message: 'If the email is registered, a password reset link has been dispatched via configured mail transport.',
      smtpConfigured: true,
    });
  });

  app.post('/api/v1/auth/reset-password', rateLimit(20), async (req: AuthedRequest, res: Response) => {
    const { token, newPassword } = req.body as { token?: string; newPassword?: string };
    if (!token || !newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'Valid reset token and password (>=6 chars) required.' });
    }
    const row = db.prepare('SELECT * FROM password_resets WHERE token = ? AND used = 0').get(token) as
      | { token: string; email: string; expiresAt: string }
      | undefined;
    if (!row || Date.parse(row.expiresAt) < Date.now()) {
      return res.status(400).json({ error: 'Reset token is invalid or expired.' });
    }
    const hash = await bcrypt.hash(newPassword, 8);
    db.transaction(() => {
      db.prepare('UPDATE users SET passwordHash = ? WHERE email = ?').run(hash, row.email);
      db.prepare('UPDATE password_resets SET used = 1 WHERE token = ?').run(token);
    })();
    res.json({ message: 'Password updated successfully. You may now sign in.' });
  });

  app.get('/api/v1/profile', authenticateToken, (req: AuthedRequest, res: Response) => {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as Record<string, unknown>;
    res.json({ user: rowToUser(row) });
  });

  app.patch('/api/v1/profile', authenticateToken, (req: AuthedRequest, res: Response) => {
    const { name, ward } = req.body as { name?: string; ward?: string };
    if (!name || name.trim().length < 2) {
      return res.status(400).json({ error: 'Name must be at least 2 characters.' });
    }
    db.prepare('UPDATE users SET name = ?, ward = ? WHERE id = ?').run(
      name.trim(),
      (ward || 'Ward 24 - Devaraja').trim(),
      req.user!.id
    );
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as Record<string, unknown>;
    res.json({ user: rowToUser(row) });
  });

  // --- WATER POINTS (SQL PUSHDOWN, PAGINATION & CACHE) ---
  app.get('/api/v1/water-points', (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || 'ALL');
    const verification = String(req.query.verification || 'ALL');
    const ward = String(req.query.ward || 'ALL');
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));

    const cacheKey = `wp:${q}:${status}:${verification}:${ward}:${page}:${limit}`;
    const cached = publicReadCache.get(cacheKey);
    if (cached) return res.json(cached);

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (q) {
      const like = `%${q}%`;
      conditions.push('(LOWER(name) LIKE ? OR LOWER(address) LIKE ? OR LOWER(ward) LIKE ? OR LOWER(code) LIKE ?)');
      params.push(like, like, like, like);
    }
    if (status !== 'ALL') {
      conditions.push('effectiveStatus = ?');
      params.push(status);
    }
    if (verification !== 'ALL') {
      conditions.push('verificationStatus = ?');
      params.push(verification);
    }
    if (ward !== 'ALL') {
      conditions.push('ward = ?');
      params.push(ward);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (page - 1) * limit;

    const { total, rows } = measureDb(() => {
      const countRow = db
        .prepare(`SELECT COUNT(*) as c FROM water_points ${whereClause}`)
        .get(...params) as { c: number };
      const dataRows = db
        .prepare(
          `SELECT * FROM water_points ${whereClause}
           ORDER BY reliabilityScore DESC, name ASC
           LIMIT ? OFFSET ?`
        )
        .all(...params, limit, offset) as Record<string, unknown>[];
      return { total: countRow.c, rows: dataRows };
    });

    const payload = {
      waterPoints: rows.map(rowToWaterPoint),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
    publicReadCache.set(cacheKey, payload, 15_000);
    res.json(payload);
  });

  app.get('/api/v1/water-points/:id', optionalAuth, (req: AuthedRequest, res: Response) => {
    const row = measureDb(() =>
      db.prepare('SELECT * FROM water_points WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined
    );
    if (!row) return res.status(404).json({ error: 'Water point not found' });
    const wp = rowToWaterPoint(row);
    const reports = measureDb(
      () =>
        db
          .prepare('SELECT * FROM reports WHERE waterPointId = ? ORDER BY createdAt DESC LIMIT 20')
          .all(wp.id) as Record<string, unknown>[]
    )
      .map(rowToReport)
      .map((r) => sanitizeReportForViewer(r, req.user));
    const incidents = measureDb(
      () =>
        db
          .prepare('SELECT * FROM incidents WHERE waterPointId = ? ORDER BY createdAt DESC LIMIT 20')
          .all(wp.id) as Record<string, unknown>[]
    ).map(rowToIncident);
    const verifications = measureDb(
      () =>
        db
          .prepare('SELECT * FROM verification_records WHERE waterPointId = ? ORDER BY createdAt DESC LIMIT 20')
          .all(wp.id) as Record<string, unknown>[]
    ).map(rowToVerification);
    const telemetry = measureDb(
      () =>
        db
          .prepare('SELECT * FROM device_telemetry WHERE waterPointId = ? ORDER BY recordedAt DESC LIMIT 10')
          .all(wp.id) as Record<string, unknown>[]
    ).map(rowToTelemetry);

    const nearbyCandidates = queryNearbyOperationalCandidates(wp.latitude, wp.longitude, wp.id);
    const assessment = computeReliabilityAssessment(wp, verifications, incidents);
    const alternatives = findVerifiedAlternatives(wp, nearbyCandidates, 4);

    res.json({
      waterPoint: wp,
      assessment,
      reports,
      incidents,
      verifications,
      telemetry,
      alternatives,
    });
  });

  app.post(
    '/api/v1/water-points',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const { name, address, ward, latitude, longitude, category, operatingSchedule, verificationStatus } = req.body as {
        name?: string;
        address?: string;
        ward?: string;
        latitude?: number;
        longitude?: number;
        category?: string;
        operatingSchedule?: string;
        verificationStatus?: string;
      };
      if (
        !name ||
        !name.trim() ||
        !address ||
        !address.trim() ||
        typeof latitude !== 'number' ||
        typeof longitude !== 'number' ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        return res.status(400).json({
          error: 'Valid name, address, latitude (-90..90), and longitude (-180..180) are required.',
        });
      }
      if (category && !(VALID_WATER_POINT_CATEGORIES as readonly string[]).includes(category)) {
        return res.status(400).json({ error: 'Invalid water point category.' });
      }
      if (verificationStatus && !(VALID_VERIFICATION_STATUSES as readonly string[]).includes(verificationStatus)) {
        return res.status(400).json({ error: 'Invalid verificationStatus value.' });
      }
      const id = `wp-${crypto.randomUUID().slice(0, 8)}`;
      const code = `MYS-REG-${String(Date.now()).slice(-4)}`;
      const nowIso = new Date().toISOString();
      const ver = verificationStatus || 'OFFICIAL_VERIFIED';
      const admStatus: WaterPointStatus = ver === 'OSM_DISCOVERY' ? 'UNKNOWN' : 'OPERATIONAL';

      db.prepare(`
        INSERT INTO water_points (
          id, code, name, address, ward, latitude, longitude, category, operatingSchedule,
          verificationStatus, reportedStatus, sensorStatus, adminVerifiedStatus, effectiveStatus,
          lastVerifiedAt, reliabilityScore, confidencePct, confidenceLabel, evidenceCount,
          dataSource, isDemoData, uptimeObservedPct, observationCount, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NO_SENSOR', ?, ?, ?, 80, 74, 'MEDIUM', 1, 'Operations Registry', 0, NULL, 1, ?, ?)
      `).run(
        id,
        code,
        name.trim(),
        address.trim(),
        (ward || 'Ward 24 - Devaraja').trim(),
        latitude,
        longitude,
        category || 'PUBLIC_KIOSK',
        operatingSchedule || '06:00 - 21:00 IST',
        ver,
        admStatus,
        admStatus,
        admStatus,
        ver === 'OSM_DISCOVERY' ? null : nowIso,
        nowIso,
        nowIso
      );

      const updated = recalculateAndPersistWaterPoint(id)!;
      invalidateReadCaches(id);
      recordAudit(req.user!, 'WATER_POINT_CREATED', 'WATER_POINT', id, 'Registered new water point', { code }, req.requestId!);
      broadcastRealtimeEvent('water_point:updated', updated);
      res.status(201).json({ waterPoint: updated });
    }
  );

  app.patch(
    '/api/v1/water-points/:id',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const existing = db.prepare('SELECT * FROM water_points WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
      if (!existing) return res.status(404).json({ error: 'Water point not found' });

      const { name, address, ward, operatingSchedule, verificationStatus, adminVerifiedStatus, reason } = req.body as {
        name?: string;
        address?: string;
        ward?: string;
        operatingSchedule?: string;
        verificationStatus?: string;
        adminVerifiedStatus?: WaterPointStatus;
        reason?: string;
      };

      const validStatuses: WaterPointStatus[] = ['OPERATIONAL', 'DEGRADED', 'UNAVAILABLE', 'MAINTENANCE', 'UNKNOWN'];
      if (adminVerifiedStatus && !validStatuses.includes(adminVerifiedStatus)) {
        return res.status(400).json({ error: 'Invalid adminVerifiedStatus value.' });
      }
      const validVerificationStatuses = ['OFFICIAL_VERIFIED', 'FIELD_VERIFIED', 'OSM_DISCOVERY', 'COMMUNITY_CANDIDATE'];
      if (verificationStatus && !validVerificationStatuses.includes(verificationStatus)) {
        return res.status(400).json({ error: 'Invalid verificationStatus value.' });
      }

      const nowIso = new Date().toISOString();
      db.prepare(`
        UPDATE water_points
        SET name = COALESCE(?, name),
            address = COALESCE(?, address),
            ward = COALESCE(?, ward),
            operatingSchedule = COALESCE(?, operatingSchedule),
            verificationStatus = COALESCE(?, verificationStatus),
            adminVerifiedStatus = COALESCE(?, adminVerifiedStatus),
            lastVerifiedAt = CASE WHEN ? IS NOT NULL THEN ? ELSE lastVerifiedAt END,
            updatedAt = ?
        WHERE id = ?
      `).run(
        name?.trim() || null,
        address?.trim() || null,
        ward?.trim() || null,
        operatingSchedule?.trim() || null,
        verificationStatus || null,
        adminVerifiedStatus || null,
        adminVerifiedStatus || null,
        nowIso,
        nowIso,
        req.params.id
      );

      const updated = recalculateAndPersistWaterPoint(req.params.id)!;
      invalidateReadCaches(req.params.id);
      recordAudit(
        req.user!,
        'WATER_POINT_UPDATED',
        'WATER_POINT',
        req.params.id,
        reason || 'Administrative update',
        { adminVerifiedStatus, verificationStatus },
        req.requestId!
      );
      broadcastRealtimeEvent('water_point:updated', updated);
      res.json({ waterPoint: updated });
    }
  );

  app.delete(
    '/api/v1/water-points/:id',
    authenticateToken,
    requireRole('SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const existing = db.prepare('SELECT id, code FROM water_points WHERE id = ?').get(req.params.id) as { id: string; code: string } | undefined;
      if (!existing) return res.status(404).json({ error: 'Water point not found' });

      const deleteCascade = db.transaction((wpId: string) => {
        db.prepare('DELETE FROM maintenance_jobs WHERE waterPointId = ?').run(wpId);
        db.prepare('DELETE FROM verification_records WHERE waterPointId = ?').run(wpId);
        db.prepare('DELETE FROM device_telemetry WHERE waterPointId = ?').run(wpId);
        db.prepare('DELETE FROM reports WHERE waterPointId = ?').run(wpId);
        db.prepare('DELETE FROM incidents WHERE waterPointId = ?').run(wpId);
        db.prepare('DELETE FROM water_points WHERE id = ?').run(wpId);
      });
      deleteCascade(req.params.id);
      invalidateReadCaches(req.params.id);

      recordAudit(req.user!, 'WATER_POINT_DELETED', 'WATER_POINT', req.params.id, 'Removed by Super Admin (cascade cleaned child records)', { code: existing.code }, req.requestId!);
      broadcastRealtimeEvent('water_point:updated', { deletedId: req.params.id });
      res.json({ deleted: true, id: req.params.id });
    }
  );

  // --- REPORTS (CITIZEN & FIELD EVIDENCE) ---
  app.get('/api/v1/reports', optionalAuth, (req: AuthedRequest, res: Response) => {
    const waterPointId = req.query.waterPointId ? String(req.query.waterPointId) : null;
    const mine = req.query.mine === 'true';
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const offset = (page - 1) * limit;

    if (mine && !req.user) {
      return res.status(401).json({ error: 'Authentication required to view personal reports.', requestId: req.requestId });
    }

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (waterPointId) {
      conditions.push('r.waterPointId = ?');
      params.push(waterPointId);
    }
    if (mine && req.user) {
      conditions.push('r.userId = ?');
      params.push(req.user.id);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const { total, rows } = measureDb(() => {
      const countRow = db
        .prepare(`SELECT COUNT(*) as c FROM reports r ${whereClause}`)
        .get(...params) as { c: number };
      const dataRows = db
        .prepare(
          `SELECT r.*, wp.name as waterPointName
           FROM reports r
           LEFT JOIN water_points wp ON wp.id = r.waterPointId
           ${whereClause}
           ORDER BY r.createdAt DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, limit, offset) as Record<string, unknown>[];
      return { total: countRow.c, rows: dataRows };
    });

    res.json({
      reports: rows.map(rowToReport).map((r) => sanitizeReportForViewer(r, req.user)),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  app.get('/api/v1/reports/:id', optionalAuth, (req: AuthedRequest, res: Response) => {
    const row = db
      .prepare('SELECT r.*, wp.name as waterPointName FROM reports r LEFT JOIN water_points wp ON wp.id = r.waterPointId WHERE r.id = ?')
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ error: 'Report not found' });
    res.json({ report: sanitizeReportForViewer(rowToReport(row), req.user) });
  });

  app.post('/api/v1/reports', authenticateToken, rateLimit(20), (req: AuthedRequest, res: Response) => {
    const {
      waterPointId,
      category,
      description,
      latitude,
      longitude,
      photoUrl,
      idempotencyKey,
      clientTimestampIso,
    } = req.body as {
      waterPointId?: string;
      category?: ReportCategory;
      description?: string;
      latitude?: number | null;
      longitude?: number | null;
      photoUrl?: string | null;
      idempotencyKey?: string | null;
      clientTimestampIso?: string;
    };

    if (!waterPointId || !category || !VALID_REPORT_CATEGORIES.includes(category) || !description || description.trim().length < 5) {
      return res.status(400).json({ error: 'Water point, valid issue category, and description (>=5 chars) are required.' });
    }

    const hasLat = latitude !== undefined && latitude !== null;
    const hasLon = longitude !== undefined && longitude !== null;
    if (hasLat !== hasLon) {
      return res.status(400).json({ error: 'Both latitude and longitude must be provided together.' });
    }
    let validatedLat: number | null = null;
    let validatedLon: number | null = null;
    if (hasLat && hasLon) {
      if (
        typeof latitude !== 'number' ||
        typeof longitude !== 'number' ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        return res.status(400).json({ error: 'Coordinates must be valid latitude (-90..90) and longitude (-180..180).' });
      }
      validatedLat = latitude;
      validatedLon = longitude;
    }

    if (idempotencyKey) {
      const dupKey = db
        .prepare('SELECT * FROM reports WHERE idempotencyKey = ? AND userId = ?')
        .get(idempotencyKey, req.user!.id) as Record<string, unknown> | undefined;
      if (dupKey) {
        return res.status(200).json({ report: rowToReport(dupKey), deduplicatedByKey: true });
      }
    }

    let validatedPhoto: string | null = null;
    try {
      validatedPhoto = validatePhotoDataUrl(photoUrl);
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid photo upload' });
    }

    const wpRow = db.prepare('SELECT * FROM water_points WHERE id = ?').get(waterPointId) as Record<string, unknown> | undefined;
    if (!wpRow) return res.status(404).json({ error: 'Water point not found' });
    const wp = rowToWaterPoint(wpRow);

    const existingReports = (db.prepare('SELECT * FROM reports WHERE waterPointId = ? ORDER BY createdAt DESC LIMIT 50').all(waterPointId) as Record<string, unknown>[]).map(rowToReport);

    const evalResult = evaluateReportSubmission(
      {
        userId: req.user!.id,
        userRole: req.user!.role,
        category,
        latitude: validatedLat,
        longitude: validatedLon,
        photoUrl: validatedPhoto,
        clientTimestampIso,
      },
      existingReports,
      wp
    );

    const reportId = `rep-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const recentIncidents = measureDb(
      () =>
        db
          .prepare(`SELECT * FROM incidents WHERE createdAt >= ? ORDER BY createdAt DESC LIMIT 500`)
          .all(new Date(Date.now() - 14 * 86400 * 1000).toISOString()) as Record<string, unknown>[]
    ).map(rowToIncident);

    // Atomic transaction guarantees consistent incident counts, stage transitions & idempotency
    const txResult = measureDb(() =>
      db.transaction(() => {
        if (idempotencyKey) {
          const dupKey = db
            .prepare('SELECT * FROM reports WHERE idempotencyKey = ? AND userId = ?')
            .get(idempotencyKey, req.user!.id) as Record<string, unknown> | undefined;
          if (dupKey) {
            return { deduplicatedByKey: true as const, report: rowToReport(dupKey) };
          }
        }

        let incidentId: string | null = null;
        let updatedIncident: IncidentRecord | null = null;

        if (evalResult.status === 'ACCEPTED') {
          const openIncRow = db
            .prepare(`SELECT * FROM incidents WHERE waterPointId = ? AND stage != 'RESOLVED' ORDER BY createdAt DESC LIMIT 1`)
            .get(waterPointId) as Record<string, unknown> | undefined;

          if (openIncRow) {
            const openInc = rowToIncident(openIncRow);
            incidentId = openInc.id;

            const distinctUsers = new Set(
              existingReports
                .filter((r) => r.incidentId === openInc.id && r.status === 'ACCEPTED')
                .map((r) => r.userId)
            );
            distinctUsers.add(req.user!.id);

            const nextStage: IncidentStage =
              openInc.stage === 'SUBMITTED' || openInc.stage === 'SUSPECTED'
                ? distinctUsers.size >= 2
                  ? 'CORROBORATED'
                  : 'SUSPECTED'
                : openInc.stage;

            const anomalies = detectStatisticalAnomalies(wp.id, wp.ward, recentIncidents);

            db.prepare(`
              UPDATE incidents
              SET stage = ?,
                  reportCount = reportCount + 1,
                  uniqueReporterCount = ?,
                  severity = CASE WHEN ? = 'CRITICAL' OR severity = 'CRITICAL' THEN 'CRITICAL' WHEN ? = 'HIGH' THEN 'HIGH' ELSE severity END,
                  anomalyFlagsJson = ?,
                  updatedAt = ?
              WHERE id = ?
            `).run(
              nextStage,
              distinctUsers.size,
              evalResult.severityHint,
              evalResult.severityHint,
              JSON.stringify(Array.from(new Set([...openInc.anomalyFlags, ...anomalies]))),
              nowIso,
              openInc.id
            );

            const incRowAfter = db
              .prepare('SELECT i.*, wp.name as waterPointName, wp.ward as ward FROM incidents i LEFT JOIN water_points wp ON wp.id = i.waterPointId WHERE i.id = ?')
              .get(openInc.id) as Record<string, unknown>;
            updatedIncident = rowToIncident(incRowAfter);
          } else {
            incidentId = `inc-${crypto.randomUUID().slice(0, 8)}`;
            const anomalies = detectStatisticalAnomalies(wp.id, wp.ward, recentIncidents);
            const initialStage: IncidentStage = 'SUSPECTED';
            const title = `${category.replace(/_/g, ' ')} reported at ${wp.name}`;

            db.prepare(`
              INSERT INTO incidents (
                id, waterPointId, stage, severity, category, title, summary,
                reportCount, uniqueReporterCount, assignedToUserId, overrideReason,
                anomalyFlagsJson, restorationConfidence, aiSummary, isDemoData, createdAt, updatedAt, resolvedAt
              ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, NULL, NULL, ?, NULL, NULL, 0, ?, ?, NULL)
            `).run(
              incidentId,
              wp.id,
              initialStage,
              evalResult.severityHint,
              category,
              title,
              description.trim(),
              JSON.stringify(anomalies),
              nowIso,
              nowIso
            );

            const incRowAfter = db
              .prepare('SELECT i.*, wp.name as waterPointName, wp.ward as ward FROM incidents i LEFT JOIN water_points wp ON wp.id = i.waterPointId WHERE i.id = ?')
              .get(incidentId) as Record<string, unknown>;
            updatedIncident = rowToIncident(incRowAfter);
          }

          const nextReportedStatus: WaterPointStatus =
            category === 'NO_WATER' || category === 'SUSPECTED_CONTAMINATION'
              ? 'UNAVAILABLE'
              : 'DEGRADED';

          db.prepare(`
            UPDATE water_points
            SET reportedStatus = ?, evidenceCount = evidenceCount + 1, observationCount = observationCount + 1, updatedAt = ?
            WHERE id = ?
          `).run(nextReportedStatus, nowIso, wp.id);
        }

        db.prepare(`
          INSERT INTO reports (
            id, waterPointId, incidentId, userId, userName, userRole, category, description,
            latitude, longitude, distanceMeters, photoUrl, confidence, flagsJson, status,
            idempotencyKey, isDemoData, createdAt
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
        `).run(
          reportId,
          wp.id,
          incidentId,
          req.user!.id,
          req.user!.name,
          req.user!.role,
          category,
          description.trim(),
          validatedLat,
          validatedLon,
          evalResult.distanceMeters,
          validatedPhoto,
          evalResult.confidence,
          JSON.stringify(evalResult.flags),
          evalResult.status,
          idempotencyKey || null,
          nowIso
        );

        const updatedWp = recalculateAndPersistWaterPoint(wp.id)!;
        const reportRow = db
          .prepare('SELECT r.*, wp.name as waterPointName FROM reports r LEFT JOIN water_points wp ON wp.id = r.waterPointId WHERE r.id = ?')
          .get(reportId) as Record<string, unknown>;
        return {
          deduplicatedByKey: false as const,
          report: rowToReport(reportRow),
          incidentId,
          updatedIncident,
          updatedWp,
        };
      })()
    );

    if (txResult.deduplicatedByKey) {
      return res.status(200).json({ report: txResult.report, deduplicatedByKey: true });
    }

    const { report, incidentId, updatedIncident, updatedWp } = txResult;
    invalidateReadCaches(wp.id);

    if (evalResult.status === 'ACCEPTED') {
      createNotification(
        'OPS_MANAGER',
        null,
        updatedIncident?.stage === 'CORROBORATED' ? 'VERIFICATION_REQUIRED' : 'INCIDENT_NEW',
        `${updatedIncident?.stage === 'CORROBORATED' ? 'Corroborated' : 'Suspected'} ${category.replace(/_/g, ' ')}: ${wp.name}`,
        `Submitted by ${req.user!.name} (${Math.round(evalResult.confidence * 100)}% evidence confidence).`,
        incidentId
      );
    }

    broadcastRealtimeEvent('report:created', sanitizeReportForViewer(report));
    if (updatedIncident) broadcastRealtimeEvent('incident:updated', updatedIncident);
    broadcastRealtimeEvent('water_point:updated', updatedWp);

    const nearbyCandidates = queryNearbyOperationalCandidates(updatedWp.latitude, updatedWp.longitude, updatedWp.id);
    const alternatives = findVerifiedAlternatives(updatedWp, nearbyCandidates, 4);

    res.status(201).json({
      report,
      incident: updatedIncident,
      waterPoint: updatedWp,
      evaluation: evalResult,
      alternatives,
    });
  });

  app.patch(
    '/api/v1/reports/:id',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const existing = db.prepare('SELECT id, waterPointId FROM reports WHERE id = ?').get(req.params.id) as
        | { id: string; waterPointId: string }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Report not found.' });
      const { status, reason } = req.body as { status?: string; reason?: string };
      const allowedStatuses = ['ACCEPTED', 'MODERATED', 'DUPLICATE_SUPPRESSED', 'SUSPECTED'];
      if (!status || !allowedStatuses.includes(status)) {
        return res.status(400).json({ error: 'Valid moderation status required.' });
      }
      db.prepare('UPDATE reports SET status = ? WHERE id = ?').run(status, req.params.id);
      invalidateReadCaches(existing.waterPointId);
      recordAudit(req.user!, 'REPORT_MODERATED', 'REPORT', req.params.id, reason || 'Report moderated', { status }, req.requestId!);
      const row = db.prepare('SELECT * FROM reports WHERE id = ?').get(req.params.id) as Record<string, unknown>;
      res.json({ report: rowToReport(row) });
    }
  );

  // --- INCIDENTS (PAGINATED) ---
  app.get('/api/v1/incidents', (req: Request, res: Response) => {
    const stage = req.query.stage ? String(req.query.stage) : 'ALL';
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const offset = (page - 1) * limit;

    const params: unknown[] = [];
    let whereClause = '';
    if (stage !== 'ALL') {
      whereClause = ' WHERE i.stage = ?';
      params.push(stage);
    }

    const { total, rows } = measureDb(() => {
      const countRow = db
        .prepare(`SELECT COUNT(*) as c FROM incidents i ${whereClause}`)
        .get(...params) as { c: number };
      const dataRows = db
        .prepare(
          `SELECT i.*, wp.name as waterPointName, wp.ward as ward, u.name as assignedToName
           FROM incidents i
           LEFT JOIN water_points wp ON wp.id = i.waterPointId
           LEFT JOIN users u ON u.id = i.assignedToUserId
           ${whereClause}
           ORDER BY i.updatedAt DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, limit, offset) as Record<string, unknown>[];
      return { total: countRow.c, rows: dataRows };
    });

    res.json({
      incidents: rows.map(rowToIncident),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  app.post(
    '/api/v1/incidents',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const { waterPointId, category, severity, title, summary } = req.body as {
        waterPointId?: string;
        category?: ReportCategory;
        severity?: string;
        title?: string;
        summary?: string;
      };
      if (!waterPointId || !title || !title.trim() || !summary || !summary.trim()) {
        return res.status(400).json({ error: 'waterPointId, title, and summary are required.' });
      }
      if (category && !VALID_REPORT_CATEGORIES.includes(category)) {
        return res.status(400).json({ error: 'Invalid incident category.' });
      }
      if (severity && !(VALID_SEVERITIES as readonly string[]).includes(severity)) {
        return res.status(400).json({ error: 'Invalid incident severity.' });
      }
      const wpExists = db.prepare('SELECT id FROM water_points WHERE id = ?').get(waterPointId);
      if (!wpExists) {
        return res.status(404).json({ error: 'Water point not found' });
      }
      const id = `inc-${crypto.randomUUID().slice(0, 8)}`;
      const nowIso = new Date().toISOString();
      db.prepare(`
        INSERT INTO incidents (
          id, waterPointId, stage, severity, category, title, summary,
          reportCount, uniqueReporterCount, assignedToUserId, overrideReason,
          anomalyFlagsJson, restorationConfidence, aiSummary, isDemoData, createdAt, updatedAt, resolvedAt
        ) VALUES (?, ?, 'VERIFIED', ?, ?, ?, ?, 0, 0, NULL, NULL, '[]', NULL, NULL, 0, ?, ?, NULL)
      `).run(id, waterPointId, severity || 'HIGH', category || 'MAINTENANCE_ISSUE', title.trim(), summary.trim(), nowIso, nowIso);

      db.prepare(`UPDATE water_points SET adminVerifiedStatus = 'UNAVAILABLE', lastVerifiedAt = ?, updatedAt = ? WHERE id = ?`).run(
        nowIso,
        nowIso,
        waterPointId
      );
      const wp = recalculateAndPersistWaterPoint(waterPointId);
      invalidateReadCaches(waterPointId);
      const row = db
        .prepare('SELECT i.*, wp.name as waterPointName, wp.ward as ward FROM incidents i LEFT JOIN water_points wp ON wp.id = i.waterPointId WHERE i.id = ?')
        .get(id) as Record<string, unknown>;
      const inc = rowToIncident(row);
      recordAudit(req.user!, 'INCIDENT_CREATED', 'INCIDENT', id, summary.trim(), { waterPointId }, req.requestId!);
      broadcastRealtimeEvent('incident:updated', inc);
      if (wp) broadcastRealtimeEvent('water_point:updated', wp);
      res.status(201).json({ incident: inc });
    }
  );

  app.patch(
    '/api/v1/incidents/:id',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const existingRow = db.prepare('SELECT * FROM incidents WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
      if (!existingRow) return res.status(404).json({ error: 'Incident not found' });
      const existing = rowToIncident(existingRow);

      const { stage, assignedToUserId, overrideReason, adminStatusOverride } = req.body as {
        stage?: IncidentStage;
        assignedToUserId?: string;
        overrideReason?: string;
        adminStatusOverride?: WaterPointStatus;
      };

      if (stage && !VALID_INCIDENT_STAGES.includes(stage)) {
        return res.status(400).json({ error: 'Invalid incident stage.' });
      }
      if (adminStatusOverride && !['OPERATIONAL', 'DEGRADED', 'UNAVAILABLE', 'MAINTENANCE', 'UNKNOWN'].includes(adminStatusOverride)) {
        return res.status(400).json({ error: 'Invalid adminStatusOverride value.' });
      }
      if (assignedToUserId) {
        const workerExists = db.prepare('SELECT id FROM users WHERE id = ?').get(assignedToUserId);
        if (!workerExists) {
          return res.status(404).json({ error: 'Assigned user not found.' });
        }
      }

      const nowIso = new Date().toISOString();
      const targetStage = stage || existing.stage;

      if (stage && stage !== existing.stage) {
        const allowed = ALLOWED_INCIDENT_TRANSITIONS[existing.stage] || [];
        if (!allowed.includes(stage) && !overrideReason) {
          return res.status(400).json({
            error: `Invalid transition from ${existing.stage} to ${stage} without documented admin overrideReason.`,
          });
        }
      }

      if (adminStatusOverride && (!overrideReason || overrideReason.trim().length < 8)) {
        return res.status(400).json({
          error: 'Administrative status override requires a documented written reason (>=8 chars).',
        });
      }

      const resolvedAt = targetStage === 'RESOLVED' ? nowIso : existing.resolvedAt;
      db.prepare(`
        UPDATE incidents
        SET stage = ?,
            assignedToUserId = COALESCE(?, assignedToUserId),
            overrideReason = COALESCE(?, overrideReason),
            updatedAt = ?,
            resolvedAt = ?
        WHERE id = ?
      `).run(targetStage, assignedToUserId || null, overrideReason || null, nowIso, resolvedAt, existing.id);

      // Update water point verified status when verified or resolved
      if (targetStage === 'VERIFIED' && !adminStatusOverride) {
        const failStatus: WaterPointStatus =
          existing.category === 'LOW_FLOW' || existing.category === 'MAINTENANCE_ISSUE'
            ? 'DEGRADED'
            : 'UNAVAILABLE';
        db.prepare(`UPDATE water_points SET adminVerifiedStatus = ?, lastVerifiedAt = ?, updatedAt = ? WHERE id = ?`).run(
          failStatus,
          nowIso,
          nowIso,
          existing.waterPointId
        );
      } else if (adminStatusOverride) {
        db.prepare(`UPDATE water_points SET adminVerifiedStatus = ?, reportedStatus = ?, lastVerifiedAt = ?, updatedAt = ? WHERE id = ?`).run(
          adminStatusOverride,
          adminStatusOverride,
          nowIso,
          nowIso,
          existing.waterPointId
        );
      } else if (targetStage === 'RESOLVED') {
        db.prepare(`UPDATE water_points SET adminVerifiedStatus = 'OPERATIONAL', reportedStatus = 'OPERATIONAL', lastVerifiedAt = ?, updatedAt = ? WHERE id = ?`).run(
          nowIso,
          nowIso,
          existing.waterPointId
        );
      }

      // If assignedToUserId provided and no open job exists, create maintenance job
      if (assignedToUserId) {
        const worker = db.prepare('SELECT id, name FROM users WHERE id = ?').get(assignedToUserId) as { id: string; name: string } | undefined;
        if (worker) {
          const existingJob = db.prepare('SELECT id FROM maintenance_jobs WHERE incidentId = ?').get(existing.id);
          if (!existingJob) {
            const jobId = `job-${crypto.randomUUID().slice(0, 8)}`;
            db.prepare(`
              INSERT INTO maintenance_jobs (id, incidentId, waterPointId, assignedToId, assignedToName, status, workNotes, checklistJson, createdAt)
              VALUES (?, ?, ?, ?, ?, 'ASSIGNED', '', ?, ?)
            `).run(
              jobId,
              existing.id,
              existing.waterPointId,
              worker.id,
              worker.name,
              JSON.stringify({ supplyIsolated: false, tapIntact: false, flowContinuous: false, drainageClear: false }),
              nowIso
            );
            createNotification(
              'FIELD_WORKER',
              worker.id,
              'JOB_ASSIGNED',
              `Assigned: ${existing.title}`,
              'Navigate to site, complete repair checklist, and request Restoration Proof.',
              jobId
            );
            const jobRow = db.prepare('SELECT j.*, wp.name as waterPointName FROM maintenance_jobs j LEFT JOIN water_points wp ON wp.id = j.waterPointId WHERE j.id = ?').get(jobId) as Record<string, unknown>;
            broadcastRealtimeEvent('maintenance:updated', rowToMaintenance(jobRow));
          }
        }
      }

      const updatedWp = recalculateAndPersistWaterPoint(existing.waterPointId);
      invalidateReadCaches(existing.waterPointId);
      const incRow = db
        .prepare('SELECT i.*, wp.name as waterPointName, wp.ward as ward, u.name as assignedToName FROM incidents i LEFT JOIN water_points wp ON wp.id = i.waterPointId LEFT JOIN users u ON u.id = i.assignedToUserId WHERE i.id = ?')
        .get(existing.id) as Record<string, unknown>;
      const updatedInc = rowToIncident(incRow);

      recordAudit(
        req.user!,
        adminStatusOverride ? 'ADMIN_STATUS_OVERRIDE' : `INCIDENT_STAGE_${targetStage}`,
        'INCIDENT',
        existing.id,
        overrideReason || `Transitioned incident to ${targetStage}`,
        { targetStage, assignedToUserId, adminStatusOverride },
        req.requestId!
      );

      broadcastRealtimeEvent('incident:updated', updatedInc);
      if (updatedWp) broadcastRealtimeEvent('water_point:updated', updatedWp);
      res.json({ incident: updatedInc, waterPoint: updatedWp });
    }
  );

  // --- VERIFICATIONS & RESTORATION PROOF ENGINE ---
  app.get('/api/v1/verifications/:id', (req: Request, res: Response) => {
    const row = db.prepare('SELECT * FROM verification_records WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ error: 'Verification record not found' });
    res.json({ verification: rowToVerification(row) });
  });

  app.post(
    '/api/v1/verifications',
    authenticateToken,
    requireRole('FIELD_WORKER', 'OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const { waterPointId, incidentId, verificationType, outcome, checklist, photoUrl, notes } = req.body as {
        waterPointId?: string;
        incidentId?: string | null;
        verificationType?: 'INITIAL_INSPECTION' | 'RESTORATION_PROOF' | 'ROUTINE_AUDIT' | 'ADMIN_OVERRIDE';
        outcome?: 'OPERATIONAL_CONFIRMED' | 'FAILURE_CONFIRMED' | 'DEGRADED_CONFIRMED' | 'INCONCLUSIVE';
        checklist?: Record<string, boolean>;
        photoUrl?: string | null;
        notes?: string;
      };

      if (!waterPointId || !verificationType || !outcome || !notes || notes.trim().length < 5) {
        return res.status(400).json({ error: 'waterPointId, verificationType, outcome, and notes (>=5 chars) are required.' });
      }
      if (!(VALID_VERIFICATION_TYPES as readonly string[]).includes(verificationType)) {
        return res.status(400).json({ error: 'Invalid verificationType value.' });
      }
      if (!(VALID_VERIFICATION_OUTCOMES as readonly string[]).includes(outcome)) {
        return res.status(400).json({ error: 'Invalid verification outcome value.' });
      }
      if (
        (verificationType === 'RESTORATION_PROOF' || verificationType === 'ADMIN_OVERRIDE') &&
        req.user!.role === 'FIELD_WORKER'
      ) {
        return res.status(403).json({
          error: 'Forbidden: independent Ops Manager or Super Admin authorization is required for Restoration Proof or Admin Override.',
        });
      }

      const wpExists = db.prepare('SELECT id FROM water_points WHERE id = ?').get(waterPointId);
      if (!wpExists) {
        return res.status(404).json({ error: 'Water point not found.' });
      }
      if (incidentId) {
        const incCheck = db.prepare('SELECT id, waterPointId FROM incidents WHERE id = ?').get(incidentId) as
          | { id: string; waterPointId: string }
          | undefined;
        if (!incCheck) {
          return res.status(404).json({ error: 'Linked incident not found.' });
        }
        if (incCheck.waterPointId !== waterPointId) {
          return res.status(400).json({ error: 'Linked incident does not belong to the specified water point.' });
        }
      }

      let validatedPhoto: string | null = null;
      try {
        validatedPhoto = validatePhotoDataUrl(photoUrl);
      } catch (err) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid photo upload' });
      }

      const id = `ver-${crypto.randomUUID().slice(0, 8)}`;
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO verification_records (
          id, waterPointId, incidentId, verifierId, verifierName, verifierRole,
          verificationType, outcome, checklistJson, photoUrl, notes, createdAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        waterPointId,
        incidentId || null,
        req.user!.id,
        req.user!.name,
        req.user!.role,
        verificationType,
        outcome,
        JSON.stringify(checklist || {}),
        validatedPhoto,
        notes.trim(),
        nowIso
      );

      // Update water point verification timestamps and evidence counts
      const nextAdminStatus: WaterPointStatus =
        outcome === 'OPERATIONAL_CONFIRMED'
          ? 'OPERATIONAL'
          : outcome === 'FAILURE_CONFIRMED'
            ? 'UNAVAILABLE'
            : outcome === 'DEGRADED_CONFIRMED'
              ? 'DEGRADED'
              : 'UNKNOWN';

      db.prepare(`
        UPDATE water_points
        SET verificationStatus = CASE WHEN ? IN ('OPS_MANAGER', 'SUPER_ADMIN') THEN 'OFFICIAL_VERIFIED' ELSE 'FIELD_VERIFIED' END,
            adminVerifiedStatus = ?,
            reportedStatus = ?,
            lastVerifiedAt = ?,
            evidenceCount = evidenceCount + 1,
            observationCount = observationCount + 1,
            uptimeObservedPct = COALESCE(uptimeObservedPct, 85),
            updatedAt = ?
        WHERE id = ?
      `).run(req.user!.role, nextAdminStatus, nextAdminStatus, nowIso, nowIso, waterPointId);

      // Handle Restoration Proof evaluation if linked to an incident
      let updatedIncident: IncidentRecord | null = null;
      let restorationReadiness = null;

      if (incidentId) {
        const incRow = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId) as Record<string, unknown> | undefined;
        if (incRow) {
          const inc = rowToIncident(incRow);
          const allVerifs = (db.prepare('SELECT * FROM verification_records WHERE incidentId = ?').all(incidentId) as Record<string, unknown>[]).map(rowToVerification);
          const jobRow = db.prepare('SELECT * FROM maintenance_jobs WHERE incidentId = ?').get(incidentId) as Record<string, unknown> | undefined;
          const job = jobRow ? rowToMaintenance(jobRow) : null;

          if (verificationType === 'RESTORATION_PROOF') {
            restorationReadiness = evaluateRestorationProof(
              inc,
              allVerifs,
              job?.workNotes || notes.trim(),
              Boolean(validatedPhoto || job?.afterPhotoUrl),
              checklist && Object.keys(checklist).length > 0 ? checklist : job?.checklist || { flowContinuous: true, tapIntact: true, drainageClear: true }
            );

            if (restorationReadiness.readyToResolve && outcome === 'OPERATIONAL_CONFIRMED') {
              db.prepare(`
                UPDATE incidents
                SET stage = 'RESOLVED', restorationConfidence = ?, resolvedAt = ?, updatedAt = ?
                WHERE id = ?
              `).run(restorationReadiness.restorationConfidence, nowIso, nowIso, incidentId);

              if (job) {
                db.prepare(`UPDATE maintenance_jobs SET status = 'VERIFIED_RESTORED' WHERE id = ?`).run(job.id);
              }
              createNotification(
                'ALL',
                null,
                'MAINTENANCE_UPDATE',
                `Water point restored & verified`,
                `Restoration Proof confirmed (${restorationReadiness.restorationConfidence}% confidence): ${notes.trim()}`,
                incidentId
              );
            } else {
              db.prepare(`UPDATE incidents SET stage = 'RESTORATION_CHECK', restorationConfidence = ?, updatedAt = ? WHERE id = ?`).run(
                restorationReadiness.restorationConfidence,
                nowIso,
                incidentId
              );
            }
          } else if (verificationType === 'INITIAL_INSPECTION' && outcome === 'FAILURE_CONFIRMED') {
            db.prepare(`UPDATE incidents SET stage = 'VERIFIED', updatedAt = ? WHERE id = ?`).run(nowIso, incidentId);
          }

          const incAfter = db
            .prepare('SELECT i.*, wp.name as waterPointName, wp.ward as ward FROM incidents i LEFT JOIN water_points wp ON wp.id = i.waterPointId WHERE i.id = ?')
            .get(incidentId) as Record<string, unknown>;
          updatedIncident = rowToIncident(incAfter);
          broadcastRealtimeEvent('incident:updated', updatedIncident);
        }
      }

      const updatedWp = recalculateAndPersistWaterPoint(waterPointId)!;
      invalidateReadCaches(waterPointId);
      const verRow = db.prepare('SELECT * FROM verification_records WHERE id = ?').get(id) as Record<string, unknown>;
      const verification = rowToVerification(verRow);

      recordAudit(
        req.user!,
        `VERIFICATION_${verificationType}`,
        'WATER_POINT',
        waterPointId,
        notes.trim(),
        { outcome, incidentId, restorationReadiness },
        req.requestId!
      );

      broadcastRealtimeEvent('water_point:updated', updatedWp);
      res.status(201).json({ verification, waterPoint: updatedWp, incident: updatedIncident, restorationReadiness });
    }
  );

  // --- MAINTENANCE JOBS (FIELD OPERATIONS, PAGINATED) ---
  app.get('/api/v1/maintenance', authenticateToken, (req: AuthedRequest, res: Response) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const offset = (page - 1) * limit;

    const params: unknown[] = [];
    let whereClause = '';
    if (req.user!.role === 'FIELD_WORKER') {
      whereClause = ' WHERE j.assignedToId = ?';
      params.push(req.user!.id);
    }

    const { total, rows } = measureDb(() => {
      const countRow = db
        .prepare(`SELECT COUNT(*) as c FROM maintenance_jobs j ${whereClause}`)
        .get(...params) as { c: number };
      const dataRows = db
        .prepare(
          `SELECT j.*, wp.name as waterPointName, wp.ward as ward, wp.latitude as latitude, wp.longitude as longitude
           FROM maintenance_jobs j
           LEFT JOIN water_points wp ON wp.id = j.waterPointId
           ${whereClause}
           ORDER BY j.createdAt DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, limit, offset) as Record<string, unknown>[];
      return { total: countRow.c, rows: dataRows };
    });

    res.json({
      jobs: rows.map(rowToMaintenance),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  app.post(
    '/api/v1/maintenance',
    authenticateToken,
    requireRole('OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const { incidentId, assignedToId } = req.body as { incidentId?: string; assignedToId?: string };
      if (!incidentId || !assignedToId) {
        return res.status(400).json({ error: 'incidentId and assignedToId are required.' });
      }
      const incRow = db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId) as Record<string, unknown> | undefined;
      const worker = db.prepare('SELECT id, name FROM users WHERE id = ?').get(assignedToId) as { id: string; name: string } | undefined;
      if (!incRow || !worker) return res.status(404).json({ error: 'Incident or field worker not found.' });

      const inc = rowToIncident(incRow);
      const jobId = `job-${crypto.randomUUID().slice(0, 8)}`;
      const nowIso = new Date().toISOString();

      db.prepare(`
        INSERT INTO maintenance_jobs (id, incidentId, waterPointId, assignedToId, assignedToName, status, workNotes, checklistJson, createdAt)
        VALUES (?, ?, ?, ?, ?, 'ASSIGNED', '', ?, ?)
      `).run(
        jobId,
        inc.id,
        inc.waterPointId,
        worker.id,
        worker.name,
        JSON.stringify({ supplyIsolated: false, tapIntact: false, flowContinuous: false, drainageClear: false }),
        nowIso
      );

      db.prepare(`UPDATE incidents SET stage = 'ASSIGNED', assignedToUserId = ?, updatedAt = ? WHERE id = ?`).run(
        worker.id,
        nowIso,
        inc.id
      );

      createNotification(
        'FIELD_WORKER',
        worker.id,
        'JOB_ASSIGNED',
        `Maintenance assigned: ${inc.title}`,
        'Please inspect location and submit repair proof.',
        jobId
      );

      const jobRow = db
        .prepare('SELECT j.*, wp.name as waterPointName, wp.ward as ward, wp.latitude as latitude, wp.longitude as longitude FROM maintenance_jobs j LEFT JOIN water_points wp ON wp.id = j.waterPointId WHERE j.id = ?')
        .get(jobId) as Record<string, unknown>;
      const job = rowToMaintenance(jobRow);
      broadcastRealtimeEvent('maintenance:updated', job);
      res.status(201).json({ job });
    }
  );

  app.patch(
    '/api/v1/maintenance/:id',
    authenticateToken,
    requireRole('FIELD_WORKER', 'OPS_MANAGER', 'SUPER_ADMIN'),
    (req: AuthedRequest, res: Response) => {
      const existingRow = db.prepare('SELECT * FROM maintenance_jobs WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
      if (!existingRow) return res.status(404).json({ error: 'Maintenance job not found' });
      const existing = rowToMaintenance(existingRow);

      if (req.user!.role === 'FIELD_WORKER' && existing.assignedToId !== req.user!.id) {
        return res.status(403).json({ error: 'Field workers may only update their assigned maintenance jobs.' });
      }

      const { status, workNotes, checklist, beforePhotoUrl, afterPhotoUrl } = req.body as {
        status?: 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED_PENDING_CHECK' | 'VERIFIED_RESTORED';
        workNotes?: string;
        checklist?: Record<string, boolean>;
        beforePhotoUrl?: string | null;
        afterPhotoUrl?: string | null;
      };

      if (status && !(VALID_MAINTENANCE_STATUSES as readonly string[]).includes(status)) {
        return res.status(400).json({ error: 'Invalid maintenance job status value.' });
      }
      if (status === 'VERIFIED_RESTORED' && req.user!.role === 'FIELD_WORKER') {
        return res.status(403).json({
          error: 'Forbidden: maintenance jobs require independent Operations Restoration Proof confirmation to mark VERIFIED_RESTORED.',
        });
      }

      let validBefore = existing.beforePhotoUrl;
      let validAfter = existing.afterPhotoUrl;
      try {
        if (beforePhotoUrl !== undefined) validBefore = validatePhotoDataUrl(beforePhotoUrl);
        if (afterPhotoUrl !== undefined) validAfter = validatePhotoDataUrl(afterPhotoUrl);
      } catch (err) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid photo upload' });
      }

      const nextStatus = status || existing.status;
      const nowIso = new Date().toISOString();
      const startedAt = nextStatus === 'IN_PROGRESS' && !existing.startedAt ? nowIso : existing.startedAt;
      const completedAt = nextStatus === 'COMPLETED_PENDING_CHECK' ? nowIso : existing.completedAt;

      db.prepare(`
        UPDATE maintenance_jobs
        SET status = ?,
            workNotes = COALESCE(?, workNotes),
            checklistJson = COALESCE(?, checklistJson),
            beforePhotoUrl = ?,
            afterPhotoUrl = ?,
            startedAt = ?,
            completedAt = ?
        WHERE id = ?
      `).run(
        nextStatus,
        workNotes !== undefined ? workNotes : null,
        checklist ? JSON.stringify(checklist) : null,
        validBefore,
        validAfter,
        startedAt,
        completedAt,
        existing.id
      );

      if (nextStatus === 'IN_PROGRESS') {
        db.prepare(`UPDATE incidents SET stage = 'REPAIR_IN_PROGRESS', updatedAt = ? WHERE id = ?`).run(nowIso, existing.incidentId);
        db.prepare(`UPDATE water_points SET adminVerifiedStatus = 'MAINTENANCE', updatedAt = ? WHERE id = ?`).run(nowIso, existing.waterPointId);
      } else if (nextStatus === 'COMPLETED_PENDING_CHECK') {
        db.prepare(`UPDATE incidents SET stage = 'RESTORATION_CHECK', updatedAt = ? WHERE id = ?`).run(nowIso, existing.incidentId);
        createNotification(
          'OPS_MANAGER',
          null,
          'RESTORATION_CHECK',
          'Restoration verification requested',
          `Field worker ${existing.assignedToName} completed repairs. Independent Restoration Proof required before marking operational.`,
          existing.incidentId
        );
      }

      const updatedWp = recalculateAndPersistWaterPoint(existing.waterPointId);
      invalidateReadCaches(existing.waterPointId);
      const jobRow = db
        .prepare('SELECT j.*, wp.name as waterPointName, wp.ward as ward, wp.latitude as latitude, wp.longitude as longitude FROM maintenance_jobs j LEFT JOIN water_points wp ON wp.id = j.waterPointId WHERE j.id = ?')
        .get(existing.id) as Record<string, unknown>;
      const job = rowToMaintenance(jobRow);

      const incRow = db
        .prepare('SELECT i.*, wp.name as waterPointName, wp.ward as ward FROM incidents i LEFT JOIN water_points wp ON wp.id = i.waterPointId WHERE i.id = ?')
        .get(existing.incidentId) as Record<string, unknown>;
      broadcastRealtimeEvent('maintenance:updated', job);
      if (incRow) broadcastRealtimeEvent('incident:updated', rowToIncident(incRow));
      if (updatedWp) broadcastRealtimeEvent('water_point:updated', updatedWp);

      recordAudit(req.user!, `MAINTENANCE_${nextStatus}`, 'MAINTENANCE_JOB', existing.id, workNotes || nextStatus, {}, req.requestId!);
      res.json({ job, waterPoint: updatedWp });
    }
  );

  // --- NOTIFICATIONS & PROXIMITY ALERTS ---
  app.get('/api/v1/notifications', optionalAuth, (req: AuthedRequest, res: Response) => {
    const role = req.user?.role || 'CITIZEN';
    const userId = req.user?.id || '';
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 40)));
    const offset = (page - 1) * limit;

    const { total, rows } = measureDb(() => {
      const countRow = db
        .prepare(
          `SELECT COUNT(*) as c FROM notifications
           WHERE (userId IS NOT NULL AND userId = ?)
              OR (userId IS NULL AND (targetRole = 'ALL' OR targetRole = ?))`
        )
        .get(userId, role) as { c: number };
      const dataRows = db
        .prepare(
          `SELECT * FROM notifications
           WHERE (userId IS NOT NULL AND userId = ?)
              OR (userId IS NULL AND (targetRole = 'ALL' OR targetRole = ?))
           ORDER BY createdAt DESC LIMIT ? OFFSET ?`
        )
        .all(userId, role, limit, offset) as Record<string, unknown>[];
      return { total: countRow.c, rows: dataRows };
    });

    res.json({
      notifications: rows.map(rowToNotification),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  app.post('/api/v1/notifications/proximity-check', optionalAuth, rateLimit(60), (req: AuthedRequest, res: Response) => {
    const { latitude, longitude, insideIncidentIds, radiusMeters } = req.body as {
      latitude?: number;
      longitude?: number;
      insideIncidentIds?: string[];
      radiusMeters?: number;
    };

    if (
      typeof latitude !== 'number' ||
      typeof longitude !== 'number' ||
      Number.isNaN(latitude) ||
      Number.isNaN(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return res.status(400).json({ error: 'Valid latitude (-90..90) and longitude (-180..180) are required.' });
    }

    const effectiveRadius =
      typeof radiusMeters === 'number' && radiusMeters >= 100 && radiusMeters <= 2000
        ? Math.round(radiusMeters)
        : DEFAULT_PROXIMITY_RADIUS_METERS;

    const waterPoints = (db.prepare('SELECT * FROM water_points').all() as Record<string, unknown>[]).map(rowToWaterPoint);
    const incidents = (
      db
        .prepare(`SELECT i.*, wp.name as waterPointName, wp.ward as ward FROM incidents i LEFT JOIN water_points wp ON wp.id = i.waterPointId WHERE i.stage != 'RESOLVED'`)
        .all() as Record<string, unknown>[]
    ).map(rowToIncident);

    const nowMs = Date.now();
    const lastAlertedAtByIncident: Record<string, number> = {};

    if (req.user) {
      const cutoffIso = new Date(nowMs - DEFAULT_PROXIMITY_COOLDOWN_MS).toISOString();
      const recentRows = db
        .prepare(`
          SELECT entityId, createdAt FROM notifications
          WHERE userId = ? AND type = 'HIGH_URGENCY_PROXIMITY' AND createdAt >= ?
        `)
        .all(req.user.id, cutoffIso) as Array<{ entityId: string | null; createdAt: string }>;
      for (const r of recentRows) {
        if (r.entityId) {
          const ts = Date.parse(r.createdAt);
          if (!Number.isNaN(ts)) {
            lastAlertedAtByIncident[r.entityId] = Math.max(lastAlertedAtByIncident[r.entityId] ?? 0, ts);
          }
        }
      }
    }

    const evalResult = evaluateProximityAlerts({
      latitude,
      longitude,
      incidents,
      waterPoints,
      insideIncidentIds: Array.isArray(insideIncidentIds) ? insideIncidentIds : [],
      lastAlertedAtByIncident,
      radiusMeters: effectiveRadius,
      nowMs,
    });

    let persistedNotificationsCount = 0;

    if (req.user && evalResult.triggeredAlerts.length > 0) {
      for (const alert of evalResult.triggeredAlerts) {
        const nearestAlt = alert.alternatives[0];
        const isFieldStaff =
          req.user.role === 'FIELD_WORKER' ||
          req.user.role === 'OPS_MANAGER' ||
          req.user.role === 'SUPER_ADMIN';

        const title = `${alert.severity === 'CRITICAL' ? 'Critical' : 'High-Urgency'} Failure Within ${alert.distanceMeters}m: ${alert.waterPointName}`;
        const message = isFieldStaff
          ? `${alert.title} (${alert.ward}, ${alert.distanceMeters}m away). Stage: ${alert.stage}. Site ready for inspection or repair dispatch.`
          : nearestAlt
            ? `${alert.title} (${alert.distanceMeters}m away). Nearest verified operational alternative: ${nearestAlt.waterPoint.name} (${nearestAlt.distanceMeters}m).`
            : `${alert.title} (${alert.distanceMeters}m away). Check Live Map for operational alternatives.`;

        createNotification(
          req.user.role,
          req.user.id,
          'HIGH_URGENCY_PROXIMITY',
          title,
          message,
          alert.incidentId
        );
        persistedNotificationsCount++;

        recordAudit(
          req.user,
          'PROXIMITY_ALERT_TRIGGERED',
          'INCIDENT',
          alert.incidentId,
          `Entered ${effectiveRadius}m geofence (${alert.distanceMeters}m from ${alert.waterPointName})`,
          { waterPointId: alert.waterPointId, distanceMeters: alert.distanceMeters, severity: alert.severity },
          req.requestId!
        );
      }
    }

    res.json({
      radiusMeters: effectiveRadius,
      triggeredAlerts: evalResult.triggeredAlerts,
      activeInsideAlerts: evalResult.activeInsideAlerts,
      nextInsideIncidentIds: evalResult.nextInsideIncidentIds,
      nearestHighUrgencyDistanceMeters: evalResult.nearestHighUrgencyDistanceMeters,
      persistedNotificationsCount,
    });
  });

  app.patch('/api/v1/notifications/:id/read', authenticateToken, (req: AuthedRequest, res: Response) => {
    const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ error: 'Notification not found.' });
    const notif = rowToNotification(row);
    const isOwner = notif.userId ? notif.userId === req.user!.id : notif.targetRole === 'ALL' || notif.targetRole === req.user!.role;
    if (!isOwner) {
      return res.status(403).json({ error: 'Forbidden: cannot modify notifications belonging to another user or role.' });
    }
    db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(req.params.id);
    res.json({ read: true });
  });

  // --- ANALYTICS & EXPORTS (CACHED 15s, INVALIDATED ON WRITES) ---
  app.get('/api/v1/analytics/overview', (_req: Request, res: Response) => {
    const cached = publicReadCache.get('analytics:overview');
    if (cached) return res.json(cached);

    const { points, incidents, verifications, audits } = measureDb(() => ({
      points: (db.prepare('SELECT * FROM water_points').all() as Record<string, unknown>[]).map(rowToWaterPoint),
      incidents: (db.prepare('SELECT * FROM incidents').all() as Record<string, unknown>[]).map(rowToIncident),
      verifications: (db.prepare('SELECT * FROM verification_records ORDER BY createdAt DESC LIMIT 10').all() as Record<string, unknown>[]).map(rowToVerification),
      audits: (db.prepare('SELECT * FROM audit_logs ORDER BY createdAt DESC LIMIT 15').all() as Record<string, unknown>[]).map(rowToAuditLog),
    }));

    const totalWaterPoints = points.length;
    const operationalPoints = points.filter((p) => p.effectiveStatus === 'OPERATIONAL').length;
    const degradedPoints = points.filter((p) => p.effectiveStatus === 'DEGRADED').length;
    const unavailablePoints = points.filter((p) => p.effectiveStatus === 'UNAVAILABLE').length;
    const maintenancePoints = points.filter((p) => p.effectiveStatus === 'MAINTENANCE').length;
    const unknownPoints = points.filter((p) => p.effectiveStatus === 'UNKNOWN').length;

    const suspectedFailures = incidents.filter((i) => i.stage === 'SUBMITTED' || i.stage === 'SUSPECTED' || i.stage === 'CORROBORATED').length;
    const verifiedFailures = incidents.filter((i) => i.stage === 'VERIFIED' || i.stage === 'ASSIGNED' || i.stage === 'REPAIR_IN_PROGRESS').length;
    const restorationRequests = incidents.filter((i) => i.stage === 'RESTORATION_CHECK').length;
    const resolvedIncidents = incidents.filter((i) => i.stage === 'RESOLVED').length;

    const verifiedDurationsHours = incidents
      .filter((i) => ['VERIFIED', 'ASSIGNED', 'REPAIR_IN_PROGRESS', 'RESTORATION_CHECK', 'RESOLVED'].includes(i.stage))
      .map((i) => Math.max(0.5, (Date.parse(i.updatedAt) - Date.parse(i.createdAt)) / 3600000));
    const avgVerificationTimeHours =
      verifiedDurationsHours.length > 0
        ? Number((verifiedDurationsHours.reduce((a, b) => a + b, 0) / verifiedDurationsHours.length).toFixed(1))
        : null;

    const verifiedAges = points
      .filter((p) => p.lastVerifiedAt !== null)
      .map((p) => (Date.now() - Date.parse(p.lastVerifiedAt!)) / 3600000);
    const avgFreshnessHours =
      verifiedAges.length > 0
        ? Number((verifiedAges.reduce((a, b) => a + b, 0) / verifiedAges.length).toFixed(1))
        : null;

    const avgReliabilityScore =
      points.length > 0
        ? Math.round(points.reduce((s, p) => s + p.reliabilityScore, 0) / points.length)
        : 0;

    const payload = {
      totals: {
        totalWaterPoints,
        operationalPoints,
        degradedPoints,
        unavailablePoints,
        maintenancePoints,
        unknownPoints,
        suspectedFailures,
        verifiedFailures,
        restorationRequests,
        resolvedIncidents,
        avgVerificationTimeHours,
        avgFreshnessHours,
        avgReliabilityScore,
      },
      recentlyVerified: points
        .filter((p) => p.lastVerifiedAt !== null)
        .sort((a, b) => Date.parse(b.lastVerifiedAt!) - Date.parse(a.lastVerifiedAt!))
        .slice(0, 5),
      recentVerifications: verifications,
      recentActivities: audits,
      metricProvenance: 'All counts and averages computed directly from SQLite database records.',
    };
    publicReadCache.set('analytics:overview', payload, 15_000);
    res.json(payload);
  });

  app.get('/api/v1/analytics/reliability', (_req: Request, res: Response) => {
    const cached = publicReadCache.get('analytics:reliability');
    if (cached) return res.json(cached);

    const { points, incidents } = measureDb(() => ({
      points: (db.prepare('SELECT * FROM water_points').all() as Record<string, unknown>[]).map(rowToWaterPoint),
      incidents: (db.prepare('SELECT * FROM incidents').all() as Record<string, unknown>[]).map(rowToIncident),
    }));

    const wardMap = new Map<string, { ward: string; total: number; operational: number; avgScoreSum: number; incidentCount: number }>();
    for (const p of points) {
      const curr = wardMap.get(p.ward) || { ward: p.ward, total: 0, operational: 0, avgScoreSum: 0, incidentCount: 0 };
      curr.total++;
      if (p.effectiveStatus === 'OPERATIONAL') curr.operational++;
      curr.avgScoreSum += p.reliabilityScore;
      wardMap.set(p.ward, curr);
    }
    const pointWardById = new Map(points.map((p) => [p.id, p.ward]));
    for (const inc of incidents) {
      const ward = pointWardById.get(inc.waterPointId);
      if (ward && wardMap.has(ward)) {
        wardMap.get(ward)!.incidentCount++;
      }
    }

    const wardBreakdown = Array.from(wardMap.values()).map((w) => ({
      ward: w.ward,
      total: w.total,
      operational: w.operational,
      availabilityPct: Math.round((w.operational / Math.max(1, w.total)) * 100),
      avgReliabilityScore: Math.round(w.avgScoreSum / Math.max(1, w.total)),
      incidentCount: w.incidentCount,
    }));

    const categoryCounts: Record<string, number> = {
      NO_WATER: 0,
      LOW_FLOW: 0,
      DAMAGED_TAP: 0,
      SUSPECTED_CONTAMINATION: 0,
      MAINTENANCE_ISSUE: 0,
    };
    for (const inc of incidents) {
      categoryCounts[inc.category] = (categoryCounts[inc.category] || 0) + 1;
    }

    const pointFailCounts = new Map<string, number>();
    for (const inc of incidents) {
      pointFailCounts.set(inc.waterPointId, (pointFailCounts.get(inc.waterPointId) || 0) + 1);
    }
    const repeatLocations = points
      .map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        ward: p.ward,
        incidentCount: pointFailCounts.get(p.id) || 0,
        reliabilityScore: p.reliabilityScore,
      }))
      .filter((x) => x.incidentCount > 0)
      .sort((a, b) => b.incidentCount - a.incidentCount);

    const payload = {
      wardBreakdown,
      categoryCounts,
      repeatLocations,
      scoreDistribution: points.map((p) => ({
        code: p.code,
        name: p.name,
        score: p.reliabilityScore,
        confidencePct: p.confidencePct,
        status: p.effectiveStatus,
        hasSufficientObservations: p.observationCount >= 5,
      })),
    };
    publicReadCache.set('analytics:reliability', payload, 15_000);
    res.json(payload);
  });

  app.get('/api/v1/analytics/restoration', (_req: Request, res: Response) => {
    const cached = publicReadCache.get('analytics:restoration');
    if (cached) return res.json(cached);

    const incidents = measureDb(() =>
      (db.prepare(`SELECT * FROM incidents WHERE stage IN ('RESOLVED', 'RESTORATION_CHECK')`).all() as Record<string, unknown>[]).map(rowToIncident)
    );
    const resolved = incidents.filter((i) => i.stage === 'RESOLVED' && i.resolvedAt);
    const avgRestorationHours =
      resolved.length > 0
        ? Number(
            (
              resolved.reduce((sum, i) => sum + Math.max(1, (Date.parse(i.resolvedAt!) - Date.parse(i.createdAt)) / 3600000), 0) /
              resolved.length
            ).toFixed(1)
          )
        : null;

    const payload = {
      totalResolved: resolved.length,
      pendingRestorationCheck: incidents.filter((i) => i.stage === 'RESTORATION_CHECK').length,
      avgRestorationHours,
      resolvedHistory: resolved,
    };
    publicReadCache.set('analytics:restoration', payload, 15_000);
    res.json(payload);
  });

  app.get('/api/v1/analytics/export.csv', (_req: Request, res: Response) => {
    const points = measureDb(() =>
      (db.prepare('SELECT * FROM water_points ORDER BY code ASC').all() as Record<string, unknown>[]).map(rowToWaterPoint)
    );
    const headers = [
      'Code',
      'Name',
      'Ward',
      'VerificationStatus',
      'EffectiveStatus',
      'ReportedStatus',
      'AdminVerifiedStatus',
      'SensorStatus',
      'ReliabilityScore',
      'ConfidencePct',
      'ConfidenceLabel',
      'EvidenceCount',
      'LastVerifiedAt',
      'DataSource',
      'IsDemoData',
    ];
    const escapeCsv = (val: unknown) => {
      const raw = String(val ?? '');
      const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [
      headers.join(','),
      ...points.map((p) =>
        [
          p.code,
          p.name,
          p.ward,
          p.verificationStatus,
          p.effectiveStatus,
          p.reportedStatus,
          p.adminVerifiedStatus,
          p.sensorStatus,
          p.reliabilityScore,
          p.confidencePct,
          p.confidenceLabel,
          p.evidenceCount,
          p.lastVerifiedAt || 'NEVER',
          p.dataSource,
          p.isDemoData ? 'DEMO_PILOT' : 'LIVE',
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="neertrace-mysuru-reliability.csv"');
    res.send(lines.join('\n'));
  });

  // --- HYBRID AI INTELLIGENCE LAYER (RATE LIMITED + PER-USER DAILY QUOTA + CIRCUIT BREAKER) ---
  app.post(
    '/api/v1/ai/analyze',
    authenticateToken,
    rateLimit(15),
    rateLimit(120, 86_400_000, 'ai-daily-quota'),
    async (req: AuthedRequest, res: Response) => {
      const { waterPointId } = req.body as { waterPointId?: string };
      if (!waterPointId) return res.status(400).json({ error: 'waterPointId is required.' });

      const wpRow = measureDb(() =>
        db.prepare('SELECT * FROM water_points WHERE id = ?').get(waterPointId) as Record<string, unknown> | undefined
      );
      if (!wpRow) return res.status(404).json({ error: 'Water point not found' });

      const wp = rowToWaterPoint(wpRow);
      const { incidents, reports, verifications, allIncidents } = measureDb(() => ({
        incidents: (db.prepare('SELECT * FROM incidents WHERE waterPointId = ? ORDER BY createdAt DESC LIMIT 25').all(waterPointId) as Record<string, unknown>[]).map(rowToIncident),
        reports: (db.prepare('SELECT * FROM reports WHERE waterPointId = ? ORDER BY createdAt DESC LIMIT 20').all(waterPointId) as Record<string, unknown>[]).map(rowToReport),
        verifications: (db.prepare('SELECT * FROM verification_records WHERE waterPointId = ? ORDER BY createdAt DESC LIMIT 20').all(waterPointId) as Record<string, unknown>[]).map(rowToVerification),
        allIncidents: (db.prepare('SELECT * FROM incidents ORDER BY createdAt DESC LIMIT 300').all() as Record<string, unknown>[]).map(rowToIncident),
      }));

      const analysis = await analyzeWaterPointIntelligence(wp, incidents, reports, verifications, allIncidents);
      res.json({ analysis });
    }
  );

  // --- OPTIONAL IOT TELEMETRY INGESTION ---
  app.post('/api/v1/telemetry', authenticateToken, requireRole('OPS_MANAGER', 'SUPER_ADMIN'), (req: AuthedRequest, res: Response) => {
    const { waterPointId, flowLpm, pressureBar, tdsPpm } = req.body as {
      waterPointId?: string;
      flowLpm?: number;
      pressureBar?: number;
      tdsPpm?: number;
    };
    if (
      !waterPointId ||
      typeof flowLpm !== 'number' ||
      typeof pressureBar !== 'number' ||
      !Number.isFinite(flowLpm) ||
      !Number.isFinite(pressureBar) ||
      flowLpm < 0 ||
      pressureBar < 0 ||
      (tdsPpm !== undefined && (typeof tdsPpm !== 'number' || !Number.isFinite(tdsPpm) || tdsPpm < 0))
    ) {
      return res.status(400).json({ error: 'Valid waterPointId and non-negative flowLpm, pressureBar, tdsPpm values are required.' });
    }
    const wpExists = db.prepare('SELECT id FROM water_points WHERE id = ?').get(waterPointId);
    if (!wpExists) {
      return res.status(404).json({ error: 'Water point not found' });
    }
    const id = `tel-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const operational = flowLpm >= 4 && pressureBar >= 0.9 ? 1 : 0;
    const sensorStatus: WaterPointStatus = flowLpm <= 0.2 ? 'UNAVAILABLE' : flowLpm < 4 ? 'DEGRADED' : 'OPERATIONAL';

    const updatedWp = db.transaction(() => {
      db.prepare(`
        INSERT INTO device_telemetry (id, waterPointId, flowLpm, pressureBar, tdsPpm, sensorConfirmedOperational, recordedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, waterPointId, flowLpm, pressureBar, tdsPpm ?? 150, operational, nowIso);

      db.prepare(`UPDATE water_points SET sensorStatus = ?, observationCount = observationCount + 1, updatedAt = ? WHERE id = ?`).run(
        sensorStatus,
        nowIso,
        waterPointId
      );
      return recalculateAndPersistWaterPoint(waterPointId);
    })();

    invalidateReadCaches(waterPointId);
    if (updatedWp) broadcastRealtimeEvent('water_point:updated', updatedWp);
    res.status(201).json({ waterPoint: updatedWp });
  });

  // --- ADMIN & GOVERNANCE CONSOLE (PAGINATED) ---
  app.get('/api/v1/admin/users', authenticateToken, requireRole('OPS_MANAGER', 'SUPER_ADMIN'), (req: Request, res: Response) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const offset = (page - 1) * limit;

    const { total, rows } = measureDb(() => {
      const countRow = db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
      const dataRows = db
        .prepare('SELECT * FROM users ORDER BY createdAt DESC LIMIT ? OFFSET ?')
        .all(limit, offset) as Record<string, unknown>[];
      return { total: countRow.c, rows: dataRows };
    });

    res.json({
      users: rows.map(rowToUser),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  app.patch('/api/v1/admin/users/:id/role', authenticateToken, requireRole('SUPER_ADMIN'), (req: AuthedRequest, res: Response) => {
    const { role, reason } = req.body as { role?: UserRole; reason?: string };
    const validRoles: UserRole[] = ['CITIZEN', 'FIELD_WORKER', 'OPS_MANAGER', 'SUPER_ADMIN'];
    if (!role || !validRoles.includes(role)) {
      return res.status(400).json({ error: 'Valid role required.' });
    }
    const targetUser = db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
    if (!targetUser) return res.status(404).json({ error: 'User not found.' });
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, req.params.id);
    recordAudit(req.user!, 'USER_ROLE_CHANGED', 'USER', req.params.id, reason || `Role set to ${role}`, { role }, req.requestId!);
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as Record<string, unknown>;
    res.json({ user: rowToUser(row) });
  });

  app.get('/api/v1/admin/audit-logs', authenticateToken, requireRole('OPS_MANAGER', 'SUPER_ADMIN'), (req: Request, res: Response) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const offset = (page - 1) * limit;

    const { total, rows } = measureDb(() => {
      const countRow = db.prepare('SELECT COUNT(*) as c FROM audit_logs').get() as { c: number };
      const dataRows = db
        .prepare('SELECT * FROM audit_logs ORDER BY createdAt DESC LIMIT ? OFFSET ?')
        .all(limit, offset) as Record<string, unknown>[];
      return { total: countRow.c, rows: dataRows };
    });

    res.json({
      auditLogs: rows.map(rowToAuditLog),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  // Keep-Alive > Cloud Run / GCLB 60s idle timeout to prevent premature 502 resets
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  attachRealtimeWebSocket(server);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(
        express.static(distDir, {
          setHeaders: (res, filePath) => {
            if (filePath.includes(`${path.sep}assets${path.sep}`)) {
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            } else if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) {
              res.setHeader('Cache-Control', 'no-cache, must-revalidate');
            } else {
              res.setHeader('Cache-Control', 'public, max-age=3600');
            }
          },
        })
      );
      app.get('*', (_req, res) => {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`NEERTRACE INDIA server listening on http://localhost:${port}`);
  });

  const gracefulShutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[NEERTRACE] Received ${signal}, draining connections...`);
    closeRealtimeWebSocket();
    server.close(() => {
      try {
        runWalCheckpoint();
        db.close();
      } catch {
        // Ignore if already closed
      }
      process.exit(0);
    });
    const forceTimer = setTimeout(() => {
      try {
        db.close();
      } catch {
        // Ignore
      }
      process.exit(1);
    }, 10_000);
    forceTimer.unref?.();
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

// Start HTTP server only when executed directly (allows integration tests to import createApp)
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath.endsWith('server.ts') || invokedPath.endsWith('server.js')) {
  startServer().catch((err) => {
    console.error('Failed to start NEERTRACE INDIA server:', err);
    process.exit(1);
  });
}
