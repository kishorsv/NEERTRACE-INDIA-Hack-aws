import type { WaterPoint } from '../../shared/types';
import { getStoredToken } from './api';

export const OFFLINE_DB_NAME = 'neertrace-offline-db';
export const OFFLINE_DB_VERSION = 1;
export const STORE_WATER_POINTS = 'water_points';
export const STORE_API_CACHE = 'api_cache';
export const STORE_PENDING_REPORTS = 'pending_reports';
const LEGACY_FIELD_QUEUE_KEY = 'neertrace_field_offline_queue';

export type PendingSubmissionType = 'CITIZEN_REPORT' | 'FIELD_INSPECTION' | 'MAINTENANCE_UPDATE';

export interface PendingSubmissionRecord {
  localId: string;
  type: PendingSubmissionType;
  endpoint: string;
  method: 'POST' | 'PATCH';
  payload: Record<string, unknown>;
  waterPointId: string;
  waterPointName: string;
  summary: string;
  syncStatus: 'PENDING' | 'FAILED';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  authToken?: string | null;
}

export interface OfflineSyncResult {
  synced: number;
  remaining: number;
  syncedIds: string[];
  lastError: string | null;
}

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error('IndexedDB unavailable in this browser context.'));
      return;
    }
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_WATER_POINTS)) {
        const wpStore = db.createObjectStore(STORE_WATER_POINTS, { keyPath: 'id' });
        wpStore.createIndex('by_ward', 'ward', { unique: false });
        wpStore.createIndex('by_status', 'effectiveStatus', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_API_CACHE)) {
        db.createObjectStore(STORE_API_CACHE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_PENDING_REPORTS)) {
        const pendingStore = db.createObjectStore(STORE_PENDING_REPORTS, { keyPath: 'localId' });
        pendingStore.createIndex('by_status', 'syncStatus', { unique: false });
        pendingStore.createIndex('by_created', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  if (!isIndexedDbAvailable()) return [];
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  if (!isIndexedDbAvailable()) return null;
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve((req.result as T) || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut<T>(storeName: string, value: T): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function cacheWaterPointsSnapshot(waterPoints: WaterPoint[]): Promise<void> {
  if (!isIndexedDbAvailable() || !Array.isArray(waterPoints)) return;
  const db = await openOfflineDb();
  const cachedAt = new Date().toISOString();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_WATER_POINTS, STORE_API_CACHE], 'readwrite');
    const wpStore = tx.objectStore(STORE_WATER_POINTS);
    const clearReq = wpStore.clear();
    clearReq.onsuccess = () => {
      for (const wp of waterPoints) {
        wpStore.put(wp);
      }
    };
    tx.objectStore(STORE_API_CACHE).put({
      key: 'water_points_snapshot',
      waterPoints,
      cachedAt,
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCachedWaterPointsSnapshot(): Promise<{
  waterPoints: WaterPoint[];
  cachedAt: string | null;
}> {
  if (!isIndexedDbAvailable()) return { waterPoints: [], cachedAt: null };
  try {
    const snap = await idbGet<{ key: string; waterPoints: WaterPoint[]; cachedAt: string }>(
      STORE_API_CACHE,
      'water_points_snapshot'
    );
    if (snap && Array.isArray(snap.waterPoints)) {
      return { waterPoints: snap.waterPoints, cachedAt: snap.cachedAt || null };
    }
    const items = await idbGetAll<WaterPoint>(STORE_WATER_POINTS);
    return { waterPoints: items, cachedAt: null };
  } catch {
    return { waterPoints: [], cachedAt: null };
  }
}

export async function migrateLegacyLocalStorageQueue(): Promise<void> {
  if (!isIndexedDbAvailable() || typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(LEGACY_FIELD_QUEUE_KEY);
    if (!raw) return;
    const legacy = JSON.parse(raw) as Array<{
      localId: string;
      waterPointId: string;
      notes: string;
      outcome: 'OPERATIONAL_CONFIRMED' | 'FAILURE_CONFIRMED' | 'DEGRADED_CONFIRMED';
      createdAt: string;
    }>;
    if (Array.isArray(legacy) && legacy.length > 0) {
      for (const item of legacy) {
        await idbPut<PendingSubmissionRecord>(STORE_PENDING_REPORTS, {
          localId: item.localId || `off-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: 'FIELD_INSPECTION',
          endpoint: '/api/v1/verifications',
          method: 'POST',
          payload: {
            waterPointId: item.waterPointId,
            verificationType: 'ROUTINE_AUDIT',
            outcome: item.outcome,
            checklist: { offlineSynced: true },
            notes: `[Offline Sync] ${item.notes}`,
          },
          waterPointId: item.waterPointId,
          waterPointName: item.waterPointId,
          summary: `${item.outcome}: ${item.notes}`,
          syncStatus: 'PENDING',
          attempts: 0,
          lastError: null,
          createdAt: item.createdAt || new Date().toISOString(),
        });
      }
    }
    localStorage.removeItem(LEGACY_FIELD_QUEUE_KEY);
  } catch {
    // Ignore malformed legacy queue
  }
}

export async function listPendingSubmissions(): Promise<PendingSubmissionRecord[]> {
  if (!isIndexedDbAvailable()) return [];
  await migrateLegacyLocalStorageQueue();
  const rows = await idbGetAll<PendingSubmissionRecord>(STORE_PENDING_REPORTS);
  return rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function enqueuePendingSubmission(input: {
  type: PendingSubmissionType;
  endpoint: string;
  method: 'POST' | 'PATCH';
  payload: Record<string, unknown>;
  waterPointId: string;
  waterPointName: string;
  summary: string;
}): Promise<PendingSubmissionRecord> {
  const record: PendingSubmissionRecord = {
    localId: `idb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type: input.type,
    endpoint: input.endpoint,
    method: input.method,
    payload: input.payload,
    waterPointId: input.waterPointId,
    waterPointName: input.waterPointName,
    summary: input.summary,
    syncStatus: 'PENDING',
    attempts: 0,
    lastError: null,
    createdAt: new Date().toISOString(),
    authToken: getStoredToken(),
  };

  await idbPut(STORE_PENDING_REPORTS, record);
  window.dispatchEvent(new CustomEvent('neertrace:offline-queue-changed'));

  // Request Background Sync if supported by browser Service Worker
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.ready;
      const syncReg = reg as ServiceWorkerRegistration & {
        sync?: { register: (tag: string) => Promise<void> };
      };
      if (syncReg.sync) {
        await syncReg.sync.register('neertrace-sync-pending');
      }
    } catch {
      // Fallback handled cleanly by online event listener
    }
  }

  return record;
}

export async function removePendingSubmission(localId: string): Promise<void> {
  await idbDelete(STORE_PENDING_REPORTS, localId);
  window.dispatchEvent(new CustomEvent('neertrace:offline-queue-changed'));
}

let activeClientSync: Promise<OfflineSyncResult> | null = null;

/**
 * Replays queued IndexedDB reports, field inspections, and maintenance updates.
 * Prefers delegating to the active Service Worker when controlling the page,
 * falling back to direct fetch replay so sync always works cleanly.
 */
export async function syncPendingSubmissions(): Promise<OfflineSyncResult> {
  if (activeClientSync) return activeClientSync;

  activeClientSync = (async (): Promise<OfflineSyncResult> => {
    const token = getStoredToken();
    const initialItems = await listPendingSubmissions();
    if (initialItems.length === 0) {
      return { synced: 0, remaining: 0, syncedIds: [], lastError: null };
    }

    // Attempt Service Worker delegation first when active controller is ready
    if (
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      navigator.serviceWorker.controller
    ) {
      try {
        const swResult = await new Promise<OfflineSyncResult>((resolve, reject) => {
          const channel = new MessageChannel();
          const timer = window.setTimeout(() => reject(new Error('SW sync timeout')), 12000);
          channel.port1.onmessage = (evt) => {
            window.clearTimeout(timer);
            resolve(evt.data as OfflineSyncResult);
          };
          navigator.serviceWorker.controller!.postMessage(
            { type: 'SYNC_PENDING_QUEUE', authToken: token },
            [channel.port2]
          );
        });
        window.dispatchEvent(new CustomEvent('neertrace:offline-queue-changed'));
        return swResult;
      } catch {
        // Fall back to direct window replay below
      }
    }

    // Direct replay fallback (also used when SW is not yet controlling initial page load)
    const ordered = [...initialItems].sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
    );
    let synced = 0;
    let remaining = 0;
    let lastError: string | null = null;
    const syncedIds: string[] = [];

    for (const item of ordered) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const auth = token || item.authToken;
      if (auth) headers.Authorization = `Bearer ${auth}`;

      try {
        const res = await fetch(item.endpoint, {
          method: item.method,
          headers,
          body: JSON.stringify(item.payload),
        });
        if (res.ok) {
          await idbDelete(STORE_PENDING_REPORTS, item.localId);
          synced++;
          syncedIds.push(item.localId);
        } else {
          let errMsg = `Request failed (${res.status})`;
          try {
            const parsed = (await res.json()) as { error?: string };
            if (parsed.error) errMsg = parsed.error;
          } catch {
            // ignore
          }
          lastError = errMsg;
          remaining++;
          await idbPut(STORE_PENDING_REPORTS, {
            ...item,
            syncStatus: 'FAILED',
            attempts: item.attempts + 1,
            lastError: errMsg,
          });
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Network unavailable';
        remaining++;
        await idbPut(STORE_PENDING_REPORTS, {
          ...item,
          syncStatus: 'PENDING',
          attempts: item.attempts + 1,
          lastError,
        });
      }
    }

    window.dispatchEvent(new CustomEvent('neertrace:offline-queue-changed'));
    return { synced, remaining, syncedIds, lastError };
  })().finally(() => {
    activeClientSync = null;
  });

  return activeClientSync;
}

export function isLikelyNetworkOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err instanceof TypeError ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('offline') ||
    msg.includes('load failed')
  );
}
