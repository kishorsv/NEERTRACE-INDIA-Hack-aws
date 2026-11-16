import crypto from 'crypto';
import { db, recalculateAndPersistWaterPoint } from './db';
import type { WaterPointCategory } from '../shared/types';

export interface OsmSyncResult {
  imported: number;
  skipped: number;
  sourceStatus: 'ACTIVE' | 'DEGRADED';
  message: string;
}

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

let lastOsmSyncAt = 0;

async function fetchWithRetry(url: string, body: string, retries = 2): Promise<Response> {
  let attempt = 0;
  let lastError: unknown = null;
  while (attempt <= retries) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'NEERTRACE-INDIA-MysuruPilot/1.0',
        },
        body: `data=${encodeURIComponent(body)}`,
        signal: AbortSignal.timeout(7000),
      });
      if (res.ok) return res;
      if (res.status === 429 || res.status >= 500) {
        lastError = new Error(`HTTP ${res.status}`);
      } else {
        return res;
      }
    } catch (err) {
      lastError = err;
    }
    attempt++;
    await new Promise((r) => setTimeout(r, 350 * Math.pow(2, attempt)));
  }
  throw lastError instanceof Error ? lastError : new Error('Overpass request failed');
}

/**
 * Queries OpenStreetMap Overpass API for drinking water nodes in Mysuru.
 * Strictly tags discovered points as OSM_DISCOVERY and UNKNOWN status — never
 * claims operational availability without field or administrator verification.
 */
export async function syncMysuruOsmWaterPoints(): Promise<OsmSyncResult> {
  const now = Date.now();
  if (now - lastOsmSyncAt < 25_000) {
    return {
      imported: 0,
      skipped: 0,
      sourceStatus: 'ACTIVE',
      message: 'Rate-limited cache window active (25s cooldown between Overpass queries).',
    };
  }
  lastOsmSyncAt = now;

  const query = `[out:json][timeout:6];(node["amenity"="drinking_water"](12.26,76.58,12.36,76.71);node["man_made"="water_tap"](12.26,76.58,12.36,76.71););out body 25;`;

  let elements: Array<{ id: number; lat: number; lon: number; tags?: Record<string, string> }> = [];
  let endpointWorked = false;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetchWithRetry(endpoint, query, 1);
      if (res.ok) {
        const json = (await res.json()) as {
          elements?: Array<{ id: number; lat: number; lon: number; tags?: Record<string, string> }>;
        };
        if (Array.isArray(json.elements)) {
          elements = json.elements;
          endpointWorked = true;
          break;
        }
      }
    } catch {
      // Try next Overpass mirror
    }
  }

  const nowIso = new Date().toISOString();
  if (!endpointWorked) {
    db.prepare(`
      UPDATE data_sources SET status = 'DEGRADED', lastSyncAt = ?, errorMessage = ? WHERE id = 'src-osm'
    `).run(nowIso, 'External Overpass API unreachable or timed out; existing discovery records preserved.');
    return {
      imported: 0,
      skipped: 0,
      sourceStatus: 'DEGRADED',
      message: 'External Overpass API unreachable in current network environment; existing discovery candidates preserved.',
    };
  }

  let imported = 0;
  let skipped = 0;

  const insertStmt = db.prepare(`
    INSERT INTO water_points (
      id, code, name, address, ward, latitude, longitude, category, operatingSchedule,
      verificationStatus, reportedStatus, sensorStatus, adminVerifiedStatus, effectiveStatus,
      lastVerifiedAt, reliabilityScore, confidencePct, confidenceLabel, evidenceCount,
      dataSource, isDemoData, uptimeObservedPct, observationCount, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OSM_DISCOVERY', 'UNKNOWN', 'NO_SENSOR', 'UNKNOWN', 'UNKNOWN', NULL, 42, 24, 'LOW', 0, 'OpenStreetMap Overpass API', 0, NULL, 0, ?, ?)
  `);

  for (const el of elements) {
    if (typeof el.lat !== 'number' || typeof el.lon !== 'number') continue;
    const id = `wp-osm-${el.id}`;
    const exists = db.prepare('SELECT id FROM water_points WHERE id = ?').get(id);
    if (exists) {
      skipped++;
      continue;
    }
    const name = el.tags?.name || `OSM Drinking Water Node #${el.id}`;
    const address = el.tags?.['addr:street'] || 'Mysuru Mapped Public Access Point (OSM)';
    const code = `OSM-${String(el.id).slice(-5)}`;
    const cat: WaterPointCategory =
      el.tags?.man_made === 'water_tap' ? 'STANDPOST_TAP' : 'PUBLIC_KIOSK';

    insertStmt.run(
      id,
      code,
      name,
      address,
      'Mysuru OSM Discovery Zone',
      el.lat,
      el.lon,
      cat,
      el.tags?.opening_hours || 'Schedule unverified',
      nowIso,
      nowIso
    );
    recalculateAndPersistWaterPoint(id);
    imported++;
  }

  const totalOsm = (db.prepare(`SELECT COUNT(*) as c FROM water_points WHERE verificationStatus = 'OSM_DISCOVERY'`).get() as { c: number }).c;
  db.prepare(`
    UPDATE data_sources SET status = 'ACTIVE', lastSyncAt = ?, recordCount = ?, errorMessage = NULL WHERE id = 'src-osm'
  `).run(nowIso, totalOsm);

  return {
    imported,
    skipped,
    sourceStatus: 'ACTIVE',
    message: `Synced ${elements.length} Overpass records (${imported} new discovery candidates, ${skipped} existing).`,
  };
}

export interface ManualImportItem {
  name: string;
  address: string;
  ward: string;
  latitude: number;
  longitude: number;
  category?: WaterPointCategory;
  operatingSchedule?: string;
}

export function importVerifiedDataset(
  items: ManualImportItem[],
  sourceLabel: string
): { imported: number; errors: string[] } {
  const errors: string[] = [];
  let imported = 0;
  const nowIso = new Date().toISOString();

  const insertStmt = db.prepare(`
    INSERT INTO water_points (
      id, code, name, address, ward, latitude, longitude, category, operatingSchedule,
      verificationStatus, reportedStatus, sensorStatus, adminVerifiedStatus, effectiveStatus,
      lastVerifiedAt, reliabilityScore, confidencePct, confidenceLabel, evidenceCount,
      dataSource, isDemoData, uptimeObservedPct, observationCount, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OFFICIAL_VERIFIED', 'OPERATIONAL', 'NO_SENSOR', 'OPERATIONAL', 'OPERATIONAL', ?, 85, 76, 'HIGH', 1, ?, 0, NULL, 1, ?, ?)
  `);

  items.forEach((item, idx) => {
    if (
      !item.name ||
      !item.address ||
      typeof item.latitude !== 'number' ||
      typeof item.longitude !== 'number' ||
      item.latitude < -90 ||
      item.latitude > 90 ||
      item.longitude < -180 ||
      item.longitude > 180
    ) {
      errors.push(`Row ${idx + 1}: invalid name, address, or coordinates`);
      return;
    }

    const id = `wp-imp-${crypto.randomUUID().slice(0, 8)}`;
    const code = `MYS-IMP-${String(Date.now()).slice(-4)}${idx}`;
    insertStmt.run(
      id,
      code,
      item.name.trim(),
      item.address.trim(),
      (item.ward || 'Mysuru Municipal').trim(),
      item.latitude,
      item.longitude,
      item.category || 'PUBLIC_KIOSK',
      item.operatingSchedule || '06:00 - 21:00 IST',
      nowIso,
      sourceLabel,
      nowIso,
      nowIso
    );
    recalculateAndPersistWaterPoint(id);
    imported++;
  });

  db.prepare(`
    UPDATE data_sources SET status = 'ACTIVE', lastSyncAt = ?, recordCount = recordCount + ? WHERE id = 'src-pilot'
  `).run(nowIso, imported);

  return { imported, errors };
}
