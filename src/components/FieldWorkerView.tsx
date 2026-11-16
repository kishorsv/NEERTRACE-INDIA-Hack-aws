import React, { useEffect, useState } from 'react';
import { Navigation, Radio, RefreshCw, Wrench } from 'lucide-react';
import type { MaintenanceJob, ProximityAlertMatch, UserRecord, WaterPoint } from '../../shared/types';
import { apiFetch } from '../utils/api';

const OFFLINE_QUEUE_KEY = 'neertrace_field_offline_queue';

interface OfflineFieldNote {
  localId: string;
  waterPointId: string;
  notes: string;
  outcome: 'OPERATIONAL_CONFIRMED' | 'FAILURE_CONFIRMED' | 'DEGRADED_CONFIRMED';
  createdAt: string;
}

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

  // Offline capture queue
  const [offlineQueue, setOfflineQueue] = useState<OfflineFieldNote[]>(() => {
    try {
      const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
      return raw ? (JSON.parse(raw) as OfflineFieldNote[]) : [];
    } catch {
      return [];
    }
  });
  const [offlineWpId, setOfflineWpId] = useState(waterPoints[0]?.id || 'wp-mys-01');
  const [offlineNotes, setOfflineNotes] = useState('');
  const [offlineOutcome, setOfflineOutcome] = useState<'OPERATIONAL_CONFIRMED' | 'FAILURE_CONFIRMED' | 'DEGRADED_CONFIRMED'>('OPERATIONAL_CONFIRMED');

  const canAccessField =
    currentUser &&
    (currentUser.role === 'FIELD_WORKER' ||
      currentUser.role === 'OPS_MANAGER' ||
      currentUser.role === 'SUPER_ADMIN');

  const loadJobs = () => {
    if (!canAccessField) return;
    setLoading(true);
    apiFetch<{ jobs: MaintenanceJob[] }>('/api/v1/maintenance')
      .then((res) => setJobs(res.jobs))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load maintenance jobs'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadJobs();
  }, [currentUser]);

  useEffect(() => {
    if (!waterPoints.some((w) => w.id === offlineWpId) && waterPoints.length > 0) {
      setOfflineWpId(waterPoints[0].id);
    }
  }, [waterPoints, offlineWpId]);

  useEffect(() => {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(offlineQueue));
  }, [offlineQueue]);

  const updateJob = async (
    jobId: string,
    status: MaintenanceJob['status'],
    notesOverride?: string,
    checklistOverride?: Record<string, boolean>
  ) => {
    setError(null);
    setStatusMessage(null);
    try {
      await apiFetch(`/api/v1/maintenance/${jobId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          workNotes: notesOverride,
          checklist: checklistOverride,
        }),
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
      setError(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const queueOfflineCheck = (e: React.FormEvent) => {
    e.preventDefault();
    if (!offlineNotes.trim()) return;
    const item: OfflineFieldNote = {
      localId: `off-${Date.now()}`,
      waterPointId: offlineWpId,
      notes: offlineNotes.trim(),
      outcome: offlineOutcome,
      createdAt: new Date().toISOString(),
    };
    setOfflineQueue((q) => [item, ...q]);
    setOfflineNotes('');
    setStatusMessage('Inspection queued locally in browser offline storage.');
  };

  const syncOfflineQueue = async () => {
    if (!canAccessField || offlineQueue.length === 0) return;
    setError(null);
    setStatusMessage(null);
    const remaining: OfflineFieldNote[] = [];
    let synced = 0;
    let lastErrMsg: string | null = null;

    for (const item of offlineQueue) {
      try {
        await apiFetch('/api/v1/verifications', {
          method: 'POST',
          body: JSON.stringify({
            waterPointId: item.waterPointId,
            verificationType: 'ROUTINE_AUDIT',
            outcome: item.outcome,
            checklist: { offlineSynced: true },
            notes: `[Offline Sync] ${item.notes}`,
          }),
        });
        synced++;
      } catch (err) {
        remaining.push(item);
        lastErrMsg = err instanceof Error ? err.message : 'Server rejected inspection sync';
      }
    }
    setOfflineQueue(remaining);
    if (synced > 0) {
      setStatusMessage(
        remaining.length > 0
          ? `Synchronized ${synced} offline field inspection(s); ${remaining.length} failed and stayed queued.`
          : `Synchronized ${synced} offline field inspection(s) to server.`
      );
      onUpdated();
    }
    if (remaining.length > 0) {
      setError(lastErrMsg || 'Failed to synchronize queued offline inspection(s).');
    }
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
            onClick={syncOfflineQueue}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Sync {offlineQueue.length} Offline Inspection(s)</span>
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
        </section>

        {/* Offline Capture Module */}
        <section className="lg:col-span-5 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4 h-fit">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Offline Field Inspection Capture
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Store observations locally when cellular connectivity is unavailable, then synchronize with the server.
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
                {waterPoints.map((w) => (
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
            <button
              type="submit"
              className="w-full py-2 text-xs font-semibold text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
            >
              Save to Offline Queue ({offlineQueue.length} pending)
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
