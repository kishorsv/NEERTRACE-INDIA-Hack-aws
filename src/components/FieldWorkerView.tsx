import React, { useCallback, useEffect, useState } from 'react';
import { Camera, Database, Navigation, Radio, RefreshCw, Trash2, Wrench } from 'lucide-react';
import type { MaintenanceJob, ProximityAlertMatch, UserRecord, WaterPoint } from '../../shared/types';
import { apiFetch } from '../utils/api';
import { compressImageFile } from '../utils/imageCompress';
import { VirtualList } from './VirtualList';
import {
  enqueuePendingSubmission,
  getCachedWaterPointsSnapshot,
  isLikelyNetworkOfflineError,
  listPendingSubmissions,
  removePendingSubmission,
  syncPendingSubmissions,
  type PendingSubmissionRecord,
} from '../utils/offlineDb';
import { StatusText } from './StatusText';

interface FieldWorkerViewProps {
  waterPoints: WaterPoint[];
  currentUser: UserRecord | null;
  proximityEnabled: boolean;
  nearestHighUrgencyMeters: number | null;
  activeInsideAlerts: ProximityAlertMatch[];
  onToggleProximityWatch: () => void;
  onOpenNotifications: () => void;
  onRequireAuth: () => void;
  onUpdated: () => void;
}

export function FieldWorkerView({
  waterPoints,
  currentUser,
  proximityEnabled,
  nearestHighUrgencyMeters,
  activeInsideAlerts,
  onToggleProximityWatch,
  onOpenNotifications,
  onRequireAuth,
  onUpdated,
}: FieldWorkerViewProps) {
  const [jobs, setJobs] = useState<MaintenanceJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [workNotes, setWorkNotes] = useState('');
  const [checklist, setChecklist] = useState<Record<string, boolean>>({
    supplyIsolated: true,
    tapIntact: true,
    flowContinuous: true,
    drainageClear: true,
  });

  // IndexedDB offline queue & cached water point status
  const [offlineQueue, setOfflineQueue] = useState<PendingSubmissionRecord[]>([]);
  const [cachedSnapshotAt, setCachedSnapshotAt] = useState<string | null>(null);
  const [cachedWaterPoints, setCachedWaterPoints] = useState<WaterPoint[]>([]);
  const [offlineWpId, setOfflineWpId] = useState(waterPoints[0]?.id || 'wp-mys-01');
  const [offlineNotes, setOfflineNotes] = useState('');
  const [offlineOutcome, setOfflineOutcome] = useState<'OPERATIONAL_CONFIRMED' | 'FAILURE_CONFIRMED' | 'DEGRADED_CONFIRMED'>('OPERATIONAL_CONFIRMED');
  const [offlinePhotoUrl, setOfflinePhotoUrl] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const canAccessField =
    currentUser &&
    (currentUser.role === 'FIELD_WORKER' ||
      currentUser.role === 'OPS_MANAGER' ||
      currentUser.role === 'SUPER_ADMIN');

  const refreshIdbState = useCallback(async () => {
    const [pending, snap] = await Promise.all([
      listPendingSubmissions().catch(() => []),
      getCachedWaterPointsSnapshot().catch(() => ({ waterPoints: [], cachedAt: null })),
    ]);
    setOfflineQueue(pending);
    setCachedWaterPoints(snap.waterPoints.length > 0 ? snap.waterPoints : waterPoints);
    setCachedSnapshotAt(snap.cachedAt);
  }, [waterPoints]);

  const loadJobs = useCallback(() => {
    if (!canAccessField) return;
    setLoading(true);
    apiFetch<{ jobs: MaintenanceJob[] }>('/api/v1/maintenance')
      .then((res) => setJobs(res.jobs))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load maintenance jobs'))
      .finally(() => setLoading(false));
  }, [canAccessField]);

  useEffect(() => {
    loadJobs();
    refreshIdbState();
  }, [currentUser, loadJobs, refreshIdbState]);

  useEffect(() => {
    const onQueueChanged = () => {
      refreshIdbState();
    };
    window.addEventListener('neertrace:offline-queue-changed', onQueueChanged);
    return () => window.removeEventListener('neertrace:offline-queue-changed', onQueueChanged);
  }, [refreshIdbState]);

  useEffect(() => {
    if (!waterPoints.some((w) => w.id === offlineWpId) && waterPoints.length > 0) {
      setOfflineWpId(waterPoints[0].id);
    }
  }, [waterPoints, offlineWpId]);

  const updateJob = async (
    jobId: string,
    status: MaintenanceJob['status'],
    notesOverride?: string,
    checklistOverride?: Record<string, boolean>
  ) => {
    setError(null);
    setStatusMessage(null);
    const jobObj = jobs.find((j) => j.id === jobId);
    const payload = {
      status,
      workNotes: notesOverride,
      checklist: checklistOverride,
    };

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await enqueuePendingSubmission({
        type: 'MAINTENANCE_UPDATE',
        endpoint: `/api/v1/maintenance/${jobId}`,
        method: 'PATCH',
        payload,
        waterPointId: jobObj?.waterPointId || offlineWpId,
        waterPointName: jobObj?.waterPointName || jobObj?.waterPointId || jobId,
        summary: `Job ${jobId} → ${status}`,
      });
      setStatusMessage(`Offline: queued maintenance job update (${status}) in IndexedDB for automatic sync.`);
      setActiveJobId(null);
      await refreshIdbState();
      return;
    }

    try {
      await apiFetch(`/api/v1/maintenance/${jobId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setStatusMessage(
        status === 'COMPLETED_PENDING_CHECK'
          ? 'Repair submitted. Restoration Verification Request generated for Ops confirmation.'
          : `Job status updated to ${status}.`
      );
      setActiveJobId(null);
      loadJobs();
      onUpdated();
    } catch (err) {
      if (isLikelyNetworkOfflineError(err)) {
        await enqueuePendingSubmission({
          type: 'MAINTENANCE_UPDATE',
          endpoint: `/api/v1/maintenance/${jobId}`,
          method: 'PATCH',
          payload,
          waterPointId: jobObj?.waterPointId || offlineWpId,
          waterPointName: jobObj?.waterPointName || jobObj?.waterPointId || jobId,
          summary: `Job ${jobId} → ${status}`,
        });
        setStatusMessage(`Connectivity lost — queued maintenance update (${status}) in IndexedDB.`);
        setActiveJobId(null);
        await refreshIdbState();
      } else {
        setError(err instanceof Error ? err.message : 'Update failed');
      }
    }
  };

  const handleOfflinePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const compressed = await compressImageFile(file, { maxEdgePx: 1280, quality: 0.78 });
      if (compressed.length > 2_500_000) {
        setError('Compressed offline inspection photo still exceeds 1.8MB limit.');
        return;
      }
      setOfflinePhotoUrl(compressed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process photo.');
    }
  };

  const queueOfflineCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!offlineNotes.trim()) return;
    setError(null);
    const wp = cachedWaterPoints.find((w) => w.id === offlineWpId) || waterPoints.find((w) => w.id === offlineWpId);
    await enqueuePendingSubmission({
      type: 'FIELD_INSPECTION',
      endpoint: '/api/v1/verifications',
      method: 'POST',
      payload: {
        waterPointId: offlineWpId,
        verificationType: 'ROUTINE_AUDIT',
        outcome: offlineOutcome,
        checklist: { offlineSynced: true },
        photoUrl: offlinePhotoUrl,
        notes: `[Offline Sync] ${offlineNotes.trim()}`,
      },
      waterPointId: offlineWpId,
      waterPointName: wp?.name || offlineWpId,
      summary: `${offlineOutcome.replace(/_/g, ' ')}: ${offlineNotes.trim()}`,
    });
    setOfflineNotes('');
    setOfflinePhotoUrl(null);
    setStatusMessage('Inspection saved to IndexedDB offline queue (persists across reloads and restarts).');
    await refreshIdbState();
  };

  const syncOfflineQueue = async () => {
    if (!canAccessField || offlineQueue.length === 0) return;
    setError(null);
    setStatusMessage(null);
    setSyncing(true);
    try {
      const result = await syncPendingSubmissions();
      await refreshIdbState();
      if (result.synced > 0) {
        setStatusMessage(
          result.remaining > 0
            ? `Synchronized ${result.synced} IndexedDB item(s); ${result.remaining} failed and stayed queued.`
            : `Synchronized ${result.synced} offline item(s) from IndexedDB to server.`
        );
        loadJobs();
        onUpdated();
      }
      if (result.remaining > 0) {
        setError(result.lastError || 'Failed to synchronize queued IndexedDB submission(s).');
      }
    } finally {
      setSyncing(false);
    }
  };

  const discardPendingItem = async (localId: string) => {
    await removePendingSubmission(localId);
    await refreshIdbState();
  };

  if (!canAccessField) {
    return (
      <div className="p-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 max-w-xl">
        <h1 className="text-lg font-bold text-slate-900 dark:text-white">Field Worker Operations</h1>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-2">
          Field operations require Field Worker, Operations Manager, or Super Admin authorization.
        </p>
        <button
          type="button"
          onClick={onRequireAuth}
          className="mt-4 px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg"
        >
          Switch to Field Worker Account
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Field Operations & Restoration Capture
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Active maintenance assignments, standardized checklists, and offline synchronization queue
          </p>
        </div>
        {offlineQueue.length > 0 && (
          <button
            type="button"
            disabled={syncing}
            onClick={syncOfflineQueue}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing IndexedDB...' : `Sync ${offlineQueue.length} Queued Item(s)`}</span>
          </button>
        )}
      </div>

      {/* Field Proximity Guard (500m High-Urgency Failure Alert) */}
      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <Radio className={`w-4 h-4 mt-0.5 shrink-0 ${proximityEnabled ? 'text-emerald-600' : 'text-slate-400'}`} />
          <div className="text-xs">
            <div className="font-semibold text-slate-900 dark:text-white">
              Field Patrol 500m High-Urgency Alert {proximityEnabled ? '— Active' : '— Standby'}
            </div>
            <div className="text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {activeInsideAlerts.length > 0
                ? `${activeInsideAlerts.length} High-Urgency failure(s) currently within 500m (${activeInsideAlerts[0].waterPointName}, ${activeInsideAlerts[0].distanceMeters}m).`
                : nearestHighUrgencyMeters !== null
                  ? `Nearest open High-Urgency failure: ${nearestHighUrgencyMeters >= 1000 ? `${(nearestHighUrgencyMeters / 1000).toFixed(2)} km` : `${nearestHighUrgencyMeters} m`}.`
                  : 'Automatically pushes dispatch alerts when entering 500m of any High or Critical failure.'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenNotifications}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Test / Details
          </button>
          <button
            type="button"
            onClick={onToggleProximityWatch}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg ${
              proximityEnabled
                ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                : 'bg-sky-700 text-white hover:bg-sky-800'
            }`}
          >
            {proximityEnabled ? 'Pause Watch' : 'Start 500m Watch'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {statusMessage && (
        <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-700 dark:text-emerald-300">
          {statusMessage}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Assigned Maintenance Work Orders ({jobs.length})
          </h2>

          {loading ? (
            <p className="text-xs text-slate-500">Loading assigned maintenance jobs...</p>
          ) : jobs.length === 0 ? (
            <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-500">
              No maintenance jobs currently assigned. Assign an incident from the Admin/Ops console to begin repair tracking.
            </div>
          ) : (
            jobs.map((job) => (
              <article
                key={job.id}
                className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-mono text-slate-500">
                      Job {job.id} · {job.ward || 'Mysuru'} · Assigned to {job.assignedToName}
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                      {job.waterPointName || job.waterPointId}
                    </h3>
                  </div>
                  <span className="text-xs font-mono font-semibold text-sky-700 dark:text-sky-400">
                    {job.status}
                  </span>
                </div>

                {job.workNotes && (
                  <p className="text-xs text-slate-600 dark:text-slate-300">{job.workNotes}</p>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {job.latitude && job.longitude && (
                    <a
                      href={`https://www.openstreetmap.org/directions?to=${job.latitude},${job.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      <span>Navigate</span>
                    </a>
                  )}

                  {job.status === 'ASSIGNED' && (
                    <button
                      type="button"
                      onClick={() => updateJob(job.id, 'IN_PROGRESS', 'Technician arrived on site and began repair.')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      <span>Start Repair</span>
                    </button>
                  )}

                  {(job.status === 'ASSIGNED' || job.status === 'IN_PROGRESS') && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveJobId(job.id);
                        setWorkNotes(job.workNotes || 'Replaced damaged tap assembly and flushed supply manifold.');
                      }}
                      className="px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950"
                    >
                      Complete Repair & Request Restoration Check
                    </button>
                  )}
                </div>

                {activeJobId === job.id && (
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      {Object.entries(checklist).map(([key, val]) => (
                        <label key={key} className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={val}
                            onChange={(e) =>
                              setChecklist((prev) => ({ ...prev, [key]: e.target.checked }))
                            }
                          />
                          <span>{key.replace(/([A-Z])/g, ' $1')}</span>
                        </label>
                      ))}
                    </div>
                    <div>
                      <label className="block font-medium mb-1">Field Repair Summary</label>
                      <textarea
                        rows={2}
                        value={workNotes}
                        onChange={(e) => setWorkNotes(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => updateJob(job.id, 'COMPLETED_PENDING_CHECK', workNotes, checklist)}
                        className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
                      >
                        Submit for Restoration Proof
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveJobId(null)}
                        className="px-3 py-2 text-xs text-slate-600 border border-slate-300 dark:border-slate-700 rounded-lg"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))
          )}

          {/* Cached Water Point Status (IndexedDB Offline Reference) */}
          <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-sky-600" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Cached Water Point Status (IndexedDB)
                </h2>
              </div>
              <span className="text-[11px] font-mono text-slate-500">
                {cachedWaterPoints.length} cached{cachedSnapshotAt ? ` · ${new Date(cachedSnapshotAt).toLocaleTimeString()}` : ''}
              </span>
            </div>
            <VirtualList
              items={cachedWaterPoints}
              itemHeight={54}
              containerHeight={224}
              className="divide-y divide-slate-100 dark:divide-slate-800 text-xs"
              getKey={(wp) => wp.id}
              renderItem={(wp) => (
                <div className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                      {wp.name}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {wp.code} · {wp.ward} · Score {wp.reliabilityScore}/100 ({wp.confidencePct}%)
                    </div>
                  </div>
                  <StatusText status={wp.effectiveStatus} />
                </div>
              )}
            />
          </section>
        </section>

        {/* IndexedDB Offline Capture & Sync Queue Module */}
        <section className="lg:col-span-5 space-y-4 h-fit">
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Offline Field Inspection Capture (IndexedDB)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Persists observations and photos in IndexedDB when cellular connectivity is unavailable, then syncs via Service Worker.
              </p>
            </div>

            <form onSubmit={queueOfflineCheck} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium mb-1">Water Point</label>
                <select
                  value={offlineWpId}
                  onChange={(e) => setOfflineWpId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {(cachedWaterPoints.length > 0 ? cachedWaterPoints : waterPoints).map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium mb-1">Observed Field State</label>
                <select
                  value={offlineOutcome}
                  onChange={(e) => setOfflineOutcome(e.target.value as typeof offlineOutcome)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="OPERATIONAL_CONFIRMED">Operational Confirmed</option>
                  <option value="DEGRADED_CONFIRMED">Degraded Flow Confirmed</option>
                  <option value="FAILURE_CONFIRMED">Failure Confirmed</option>
                </select>
              </div>
              <div>
                <label className="block font-medium mb-1">Inspection Notes</label>
                <textarea
                  rows={2}
                  required
                  value={offlineNotes}
                  onChange={(e) => setOfflineNotes(e.target.value)}
                  placeholder="Valve pressure, tap condition..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                  <Camera className="w-3.5 h-3.5" />
                  <span>{offlinePhotoUrl ? 'Photo Cached in Queue' : 'Attach Offline Photo (Optional)'}</span>
                  <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleOfflinePhotoChange} className="hidden" />
                </label>
              </div>
              <button
                type="submit"
                className="w-full py-2 text-xs font-semibold text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
              >
                Save to IndexedDB Queue ({offlineQueue.length} pending)
              </button>
            </form>
          </div>

          {offlineQueue.length > 0 && (
            <div className="p-5 rounded-xl border border-amber-200 dark:border-amber-900 bg-white dark:bg-slate-900 space-y-3 text-xs">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                <h3 className="font-semibold text-slate-900 dark:text-white">
                  Pending IndexedDB Sync Queue ({offlineQueue.length})
                </h3>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={syncOfflineQueue}
                  className="text-sky-700 dark:text-sky-400 font-semibold hover:underline"
                >
                  Sync All
                </button>
              </div>
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {offlineQueue.map((item) => (
                  <div key={item.localId} className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {item.waterPointName}
                      </span>
                      <span className="font-mono text-[10px] text-amber-700 dark:text-amber-400">
                        {item.type} · {item.syncStatus}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400">{item.summary}</p>
                    {item.lastError && (
                      <p className="text-[11px] text-rose-600 dark:text-rose-400">{item.lastError}</p>
                    )}
                    <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-1">
                      <span>{new Date(item.createdAt).toLocaleString()}</span>
                      <button
                        type="button"
                        onClick={() => discardPendingItem(item.localId)}
                        aria-label={`Remove pending item ${item.localId}`}
                        className="inline-flex items-center gap-1 text-rose-600 hover:underline"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
