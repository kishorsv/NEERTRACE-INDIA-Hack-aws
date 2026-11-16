import {
  DEFAULT_PROXIMITY_COOLDOWN_MS,
  DEFAULT_PROXIMITY_RADIUS_METERS,
  evaluateProximityAlerts,
} from '../../shared/nrie';
import type {
  IncidentRecord,
  ProximityAlertMatch,
  ProximityCheckResponse,
  UserRole,
  WaterPoint,
} from '../../shared/types';
import { apiFetch } from './api';

const PROXIMITY_STATE_KEY = 'neertrace_proximity_guard_v1';

export interface CoordinatesSnapshot {
  latitude: number;
  longitude: number;
  accuracy?: number;
  source: 'GPS' | 'SIMULATED';
  updatedAt: string;
}

export interface ProximityGuardState {
  enabled: boolean;
  insideIncidentIds: string[];
  lastAlertedAtByIncident: Record<string, number>;
  lastCoordinates: CoordinatesSnapshot | null;
  nearestDistanceMeters: number | null;
  lastCheckedAt: string | null;
}

export function loadProximityGuardState(): ProximityGuardState {
  try {
    const raw = localStorage.getItem(PROXIMITY_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProximityGuardState>;
      return {
        enabled: Boolean(parsed.enabled),
        insideIncidentIds: Array.isArray(parsed.insideIncidentIds) ? parsed.insideIncidentIds : [],
        lastAlertedAtByIncident:
          parsed.lastAlertedAtByIncident && typeof parsed.lastAlertedAtByIncident === 'object'
            ? parsed.lastAlertedAtByIncident
            : {},
        lastCoordinates: parsed.lastCoordinates || null,
        nearestDistanceMeters:
          typeof parsed.nearestDistanceMeters === 'number' ? parsed.nearestDistanceMeters : null,
        lastCheckedAt: parsed.lastCheckedAt || null,
      };
    }
  } catch {
    // Ignore corrupt local state
  }
  return {
    enabled: false,
    insideIncidentIds: [],
    lastAlertedAtByIncident: {},
    lastCoordinates: null,
    nearestDistanceMeters: null,
    lastCheckedAt: null,
  };
}

export function saveProximityGuardState(state: ProximityGuardState): void {
  try {
    localStorage.setItem(PROXIMITY_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

export function registerProximityServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(null);
  }
  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => reg)
      .catch(() => null);
  }
  return swRegistrationPromise;
}

export async function dispatchBrowserPushNotification(
  alert: ProximityAlertMatch,
  userRole?: UserRole
): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }

  const isFieldStaff =
    userRole === 'FIELD_WORKER' || userRole === 'OPS_MANAGER' || userRole === 'SUPER_ADMIN';
  const nearestAlt = alert.alternatives[0];
  const urgencyPrefix = alert.severity === 'CRITICAL' ? 'Critical Failure' : 'High-Urgency Failure';
  const title = `${urgencyPrefix} (${alert.distanceMeters}m away): ${alert.waterPointName}`;
  const body = isFieldStaff
    ? `${alert.title} · ${alert.ward} · Stage: ${alert.stage}. Inspect or dispatch repair.`
    : nearestAlt
      ? `${alert.title}. Nearest verified operational kiosk: ${nearestAlt.waterPoint.name} (${nearestAlt.distanceMeters}m).`
      : `${alert.title}. Open NEERTRACE INDIA for verified alternatives.`;

  try {
    const reg = await registerProximityServiceWorker();
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(title, {
        body,
        tag: `neertrace-proximity-${alert.incidentId}`,
        requireInteraction: alert.severity === 'CRITICAL',
        data: {
          waterPointId: alert.waterPointId,
          incidentId: alert.incidentId,
        },
      });
      return true;
    }
  } catch {
    // Fall back to direct Notification API
  }

  try {
    const n = new Notification(title, {
      body,
      tag: `neertrace-proximity-${alert.incidentId}`,
    });
    n.onclick = () => {
      window.focus();
      window.dispatchEvent(
        new CustomEvent('neertrace:focus-water-point', { detail: { waterPointId: alert.waterPointId } })
      );
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

export async function runProximityCheckAtCoords(params: {
  latitude: number;
  longitude: number;
  accuracy?: number;
  source: 'GPS' | 'SIMULATED';
  currentState: ProximityGuardState;
  incidents: IncidentRecord[];
  waterPoints: WaterPoint[];
  userRole?: UserRole;
  radiusMeters?: number;
}): Promise<{
  nextState: ProximityGuardState;
  response: ProximityCheckResponse;
  browserPushDispatchedCount: number;
}> {
  const {
    latitude,
    longitude,
    accuracy,
    source,
    currentState,
    incidents,
    waterPoints,
    userRole,
    radiusMeters = DEFAULT_PROXIMITY_RADIUS_METERS,
  } = params;

  let response: ProximityCheckResponse;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  try {
    response = await apiFetch<ProximityCheckResponse>('/api/v1/notifications/proximity-check', {
      method: 'POST',
      body: JSON.stringify({
        latitude,
        longitude,
        insideIncidentIds: currentState.insideIncidentIds,
        radiusMeters,
      }),
    });
  } catch {
    // Offline/network fallback using deterministic shared NRIE geofence engine
    const localEval = evaluateProximityAlerts({
      latitude,
      longitude,
      incidents,
      waterPoints,
      insideIncidentIds: currentState.insideIncidentIds,
      lastAlertedAtByIncident: currentState.lastAlertedAtByIncident,
      radiusMeters,
      cooldownMs: DEFAULT_PROXIMITY_COOLDOWN_MS,
      nowMs,
    });
    response = {
      radiusMeters,
      triggeredAlerts: localEval.triggeredAlerts,
      activeInsideAlerts: localEval.activeInsideAlerts,
      nextInsideIncidentIds: localEval.nextInsideIncidentIds,
      nearestHighUrgencyDistanceMeters: localEval.nearestHighUrgencyDistanceMeters,
      persistedNotificationsCount: 0,
    };
  }

  // Respect local cooldown filter as well so guest/offline or quick repeated checks don't re-push
  const updatedAlertTimestamps = { ...currentState.lastAlertedAtByIncident };
  const pushableAlerts: ProximityAlertMatch[] = [];
  for (const alert of response.triggeredAlerts) {
    const prevMs = updatedAlertTimestamps[alert.incidentId] ?? 0;
    if (nowMs - prevMs >= DEFAULT_PROXIMITY_COOLDOWN_MS) {
      pushableAlerts.push(alert);
      updatedAlertTimestamps[alert.incidentId] = nowMs;
    }
  }

  let browserPushDispatchedCount = 0;
  for (const alert of pushableAlerts) {
    const sent = await dispatchBrowserPushNotification(alert, userRole);
    if (sent) browserPushDispatchedCount++;
  }

  const nextState: ProximityGuardState = {
    ...currentState,
    insideIncidentIds: response.nextInsideIncidentIds,
    lastAlertedAtByIncident: updatedAlertTimestamps,
    lastCoordinates: {
      latitude,
      longitude,
      accuracy,
      source,
      updatedAt: nowIso,
    },
    nearestDistanceMeters: response.nearestHighUrgencyDistanceMeters,
    lastCheckedAt: nowIso,
  };
  saveProximityGuardState(nextState);

  return {
    nextState,
    response: {
      ...response,
      triggeredAlerts: pushableAlerts,
    },
    browserPushDispatchedCount,
  };
}
