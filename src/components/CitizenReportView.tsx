import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, CloudOff, MapPin, RefreshCw, ShieldAlert } from 'lucide-react';
import type {
  AlternativeWaterPoint,
  IncidentRecord,
  ReportCategory,
  ReportRecord,
  UserRecord,
  WaterPoint,
} from '../../shared/types';
import { apiFetch } from '../utils/api';
import { compressImageFile } from '../utils/imageCompress';
import {
  enqueuePendingSubmission,
  isLikelyNetworkOfflineError,
  listPendingSubmissions,
  syncPendingSubmissions,
  type PendingSubmissionRecord,
} from '../utils/offlineDb';
import { IncidentStageText } from './StatusText';

interface CitizenReportViewProps {
  waterPoints: WaterPoint[];
  preselectedWaterPointId: string | null;
  currentUser: UserRecord | null;
  onRequireAuth: () => void;
  onReportSubmitted: () => void;
}

const CATEGORIES: Array<{ value: ReportCategory; label: string; hint: string }> = [
  { value: 'NO_WATER', label: 'No Water', hint: 'Zero flow at taps' },
  { value: 'LOW_FLOW', label: 'Low Flow', hint: 'Weak trickle or pressure drop' },
  { value: 'DAMAGED_TAP', label: 'Damaged Tap', hint: 'Broken handle or leaking valve' },
  { value: 'SUSPECTED_CONTAMINATION', label: 'Suspected Contamination', hint: 'Odour or turbidity concern' },
  { value: 'MAINTENANCE_ISSUE', label: 'Maintenance Issue', hint: 'Drainage or kiosk damage' },
];

export function CitizenReportView({
  waterPoints,
  preselectedWaterPointId,
  currentUser,
  onRequireAuth,
  onReportSubmitted,
}: CitizenReportViewProps) {
  const [waterPointId, setWaterPointId] = useState(preselectedWaterPointId || waterPoints[0]?.id || '');
  const [category, setCategory] = useState<ReportCategory>('NO_WATER');
  const [description, setDescription] = useState('');
  const [locationConsent, setLocationConsent] = useState(true);
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [geoMessage, setGeoMessage] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    report: ReportRecord;
    incident: IncidentRecord | null;
    alternatives: AlternativeWaterPoint[];
    evaluation: { confidence: number; flags: string[]; status: string };
  } | null>(null);
  const [myReports, setMyReports] = useState<ReportRecord[]>([]);
  const [pendingOfflineReports, setPendingOfflineReports] = useState<PendingSubmissionRecord[]>([]);
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null);
  const [syncingPending, setSyncingPending] = useState(false);
  const draftIdempotencyKeyRef = useRef<string>('');

  useEffect(() => {
    draftIdempotencyKeyRef.current = '';
  }, [waterPointId, category, description]);

  useEffect(() => {
    if (preselectedWaterPointId) {
      setWaterPointId(preselectedWaterPointId);
    } else if (!waterPointId && waterPoints.length > 0) {
      setWaterPointId(waterPoints[0].id);
    }
  }, [preselectedWaterPointId, waterPoints, waterPointId]);

  const loadMyReports = useCallback(() => {
    if (!currentUser) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    apiFetch<{ reports: ReportRecord[] }>('/api/v1/reports?mine=true')
      .then((res) => setMyReports(res.reports))
      .catch(() => {});
  }, [currentUser]);

  const loadPendingOffline = useCallback(async () => {
    const items = await listPendingSubmissions().catch(() => []);
    setPendingOfflineReports(items.filter((i) => i.type === 'CITIZEN_REPORT'));
  }, []);

  useEffect(() => {
    loadMyReports();
    loadPendingOffline();
  }, [currentUser, loadMyReports, loadPendingOffline]);

  useEffect(() => {
    const onQueueChanged = () => {
      loadPendingOffline();
      loadMyReports();
    };
    window.addEventListener('neertrace:offline-queue-changed', onQueueChanged);
    return () => window.removeEventListener('neertrace:offline-queue-changed', onQueueChanged);
  }, [loadMyReports, loadPendingOffline]);

  const captureBrowserGps = () => {
    if (!locationConsent) {
      setGeoMessage('Enable geolocation consent before capturing coordinates.');
      return;
    }
    if (!navigator.geolocation) {
      setGeoMessage('Browser geolocation unavailable.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatitude(Number(pos.coords.latitude.toFixed(6)));
        setLongitude(Number(pos.coords.longitude.toFixed(6)));
        setGeoMessage('GPS coordinates captured with user consent.');
      },
      () => {
        setGeoMessage('Device GPS permission denied or unavailable.');
      },
      { timeout: 6000 }
    );
  };

  const fillPilotProximityCoords = () => {
    const selected = waterPoints.find((w) => w.id === waterPointId);
    if (!selected) return;
    setLocationConsent(true);
    setLatitude(Number((selected.latitude + 0.0001).toFixed(6)));
    setLongitude(Number((selected.longitude + 0.0001).toFixed(6)));
    setGeoMessage('Pilot test coordinates set within ~15m of selected Mysuru kiosk.');
  };

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const compressed = await compressImageFile(file, { maxEdgePx: 1280, quality: 0.78 });
      if (compressed.length > 2_500_000) {
        setError('Compressed photo still exceeds 1.8MB limit. Please choose a smaller image.');
        return;
      }
      setPhotoUrl(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process photo.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) {
      onRequireAuth();
      return;
    }
    setError(null);
    setQueuedNotice(null);
    setSubmitting(true);

    if (!draftIdempotencyKeyRef.current) {
      draftIdempotencyKeyRef.current = `idem-${currentUser.id}-${waterPointId}-${Date.now()}`;
    }
    const idempotencyKey = draftIdempotencyKeyRef.current;
    const payload = {
      waterPointId,
      category,
      description,
      latitude: locationConsent ? latitude : null,
      longitude: locationConsent ? longitude : null,
      photoUrl,
      idempotencyKey,
      clientTimestampIso: new Date().toISOString(),
    };
    const wpName = waterPoints.find((w) => w.id === waterPointId)?.name || waterPointId;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      try {
        await enqueuePendingSubmission({
          type: 'CITIZEN_REPORT',
          endpoint: '/api/v1/reports',
          method: 'POST',
          payload,
          waterPointId,
          waterPointName: wpName,
          summary: `${category.replace(/_/g, ' ')}: ${description.trim()}`,
        });
        draftIdempotencyKeyRef.current = '';
        setDescription('');
        setPhotoUrl(null);
        setQueuedNotice('Connectivity unavailable — geotagged report saved to IndexedDB offline queue and will sync automatically when online.');
        await loadPendingOffline();
      } finally {
        setSubmitting(false);
      }
      return;
    }

    try {
      const res = await apiFetch<{
        report: ReportRecord;
        incident: IncidentRecord | null;
        alternatives: AlternativeWaterPoint[];
        evaluation: { confidence: number; flags: string[]; status: string };
      }>('/api/v1/reports', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      draftIdempotencyKeyRef.current = '';
      setResult(res);
      setDescription('');
      setPhotoUrl(null);
      loadMyReports();
      onReportSubmitted();
    } catch (err) {
      if (isLikelyNetworkOfflineError(err)) {
        await enqueuePendingSubmission({
          type: 'CITIZEN_REPORT',
          endpoint: '/api/v1/reports',
          method: 'POST',
          payload,
          waterPointId,
          waterPointName: wpName,
          summary: `${category.replace(/_/g, ' ')}: ${description.trim()}`,
        });
        draftIdempotencyKeyRef.current = '';
        setDescription('');
        setPhotoUrl(null);
        setQueuedNotice('Network connection interrupted — report saved in IndexedDB offline queue for automatic Service Worker replay.');
        await loadPendingOffline();
      } else {
        setError(err instanceof Error ? err.message : 'Failed to submit report');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncOfflineReports = async () => {
    setSyncingPending(true);
    setError(null);
    try {
      const syncRes = await syncPendingSubmissions();
      await loadPendingOffline();
      if (syncRes.synced > 0) {
        setQueuedNotice(`Synced ${syncRes.synced} queued report(s) from IndexedDB to server.`);
        loadMyReports();
        onReportSubmitted();
      } else if (syncRes.lastError) {
        setError(syncRes.lastError);
      }
    } finally {
      setSyncingPending(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-7 p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">
          Citizen Issue Reporting
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          Reports enter NRIE Multi-Signal Evaluation. A single citizen report never auto-verifies a failure without corroboration or inspection.
        </p>

        {!currentUser && (
          <div className="mt-4 p-4 rounded-lg border border-sky-200 dark:border-sky-900 bg-sky-50 dark:bg-sky-950/30 flex items-center justify-between gap-3">
            <span className="text-xs text-sky-900 dark:text-sky-200">
              Sign in as a Citizen (or Pilot Demo user) to submit geotagged evidence.
            </span>
            <button
              type="button"
              onClick={onRequireAuth}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg whitespace-nowrap"
            >
              Sign In
            </button>
          </div>
        )}

        {error && (
          <div className="mt-4 p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}
        {queuedNotice && (
          <div className="mt-4 p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
            <CloudOff className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{queuedNotice}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="report-wp" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Select Public Water Point
            </label>
            <select
              id="report-wp"
              value={waterPointId}
              onChange={(e) => setWaterPointId(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {waterPoints.map((wp) => (
                <option key={wp.id} value={wp.id}>
                  {wp.code} — {wp.name} ({wp.ward})
                </option>
              ))}
            </select>
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Issue Category
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {CATEGORIES.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => setCategory(c.value)}
                  className={`text-left p-3 rounded-lg border transition-colors ${
                    category === c.value
                      ? 'border-sky-600 bg-sky-50 dark:bg-sky-950/40 dark:border-sky-500'
                      : 'border-slate-200 dark:border-slate-800 hover:border-slate-300'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">{c.label}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{c.hint}</div>
                </button>
              ))}
            </div>
            {category === 'SUSPECTED_CONTAMINATION' && (
              <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                <span>Note: Photographs cannot verify microbial or chemical water safety; field sampling is required.</span>
              </p>
            )}
          </div>

          <div>
            <label htmlFor="report-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Observation Details
            </label>
            <textarea
              id="report-desc"
              required
              minLength={5}
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what you observed (e.g., all 3 taps dry since 08:30 AM)..."
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>

          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2">
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={locationConsent}
                onChange={(e) => setLocationConsent(e.target.checked)}
              />
              <span>I consent to share location coordinates to validate proximity to this water point</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={captureBrowserGps}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>Capture Device GPS</span>
              </button>
              <button
                type="button"
                onClick={fillPilotProximityCoords}
                className="px-3 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-400 border border-sky-200 dark:border-sky-800 rounded-lg hover:bg-sky-50 dark:hover:bg-sky-950"
              >
                Use Site Proximity Coords (Demo)
              </button>
            </div>
            {latitude !== null && longitude !== null && (
              <div className="text-[11px] font-mono text-slate-500">
                Coords: {latitude}, {longitude} {geoMessage ? `· ${geoMessage}` : ''}
              </div>
            )}
            {latitude === null && geoMessage && (
              <div className="text-[11px] text-amber-700 dark:text-amber-400">{geoMessage}</div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Optional Photo Evidence (PNG/JPEG, max 1.8MB)
            </label>
            <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
              <Camera className="w-3.5 h-3.5" />
              <span>{photoUrl ? 'Photo Attached (Change)' : 'Upload Photo Evidence'}</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handlePhotoChange} className="hidden" />
            </label>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition-colors disabled:opacity-50"
          >
            {submitting ? 'Submitting to NRIE...' : 'Submit Geotagged Report'}
          </button>
        </form>
      </div>

      {/* Right Column: NRIE Validation Output, Nearby Alternatives & Tracker */}
      <div className="lg:col-span-5 space-y-6">
        {result && (
          <section className="p-5 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-white dark:bg-slate-900 space-y-3">
            <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 text-sm font-semibold">
              <CheckCircle2 className="w-4 h-4" />
              <span>Report Evaluated by NRIE</span>
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
              <div>
                Evaluation Status: <strong className="font-mono">{result.evaluation.status}</strong> · Confidence{' '}
                <strong className="font-mono">{Math.round(result.evaluation.confidence * 100)}%</strong>
              </div>
              {result.incident && (
                <div>
                  Linked Incident Stage: <IncidentStageText stage={result.incident.stage} /> ({result.incident.uniqueReporterCount} independent reporter(s))
                </div>
              )}
              {result.evaluation.flags.length > 0 && (
                <div className="font-mono text-[11px] text-slate-500">
                  Signals: {result.evaluation.flags.join(' · ')}
                </div>
              )}
            </div>

            {result.alternatives.length > 0 && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white mb-2">
                  Nearest Verified Operational Alternatives
                </h3>
                <div className="space-y-1.5">
                  {result.alternatives.map((alt) => (
                    <div key={alt.waterPoint.id} className="text-xs flex items-center justify-between gap-2">
                      <span className="truncate text-slate-700 dark:text-slate-300">{alt.waterPoint.name}</span>
                      <span className="font-mono text-[11px] text-sky-700 dark:text-sky-400 shrink-0">
                        {alt.distanceMeters}m ({alt.walkingMinutes}m walk)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {pendingOfflineReports.length > 0 && (
          <section className="p-5 rounded-xl border border-amber-200 dark:border-amber-900 bg-white dark:bg-slate-900 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Pending Offline Queue (IndexedDB · {pendingOfflineReports.length})
              </h2>
              <button
                type="button"
                disabled={syncingPending}
                onClick={handleSyncOfflineReports}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-md disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${syncingPending ? 'animate-spin' : ''}`} />
                <span>Sync</span>
              </button>
            </div>
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {pendingOfflineReports.map((item) => (
                <div key={item.localId} className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {item.waterPointName}
                    </span>
                    <span className="font-mono text-[11px] text-amber-700 dark:text-amber-400">
                      {item.syncStatus}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 mt-0.5">{item.summary}</p>
                  <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                    Stored in IndexedDB · {new Date(item.createdAt).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white pb-3 border-b border-slate-200 dark:border-slate-800">
            My Submitted Reports
          </h2>
          {!currentUser ? (
            <p className="py-6 text-xs text-slate-500">Sign in to track your report verification status.</p>
          ) : myReports.length === 0 ? (
            <p className="py-6 text-xs text-slate-500">You have not submitted any reports yet.</p>
          ) : (
            <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
              {myReports.map((r) => (
                <div key={r.id} className="py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {r.waterPointName || r.waterPointId}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">{r.status}</span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 mt-0.5">{r.description}</p>
                  <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                    {r.category} · Conf {Math.round(r.confidence * 100)}% · {new Date(r.createdAt).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
