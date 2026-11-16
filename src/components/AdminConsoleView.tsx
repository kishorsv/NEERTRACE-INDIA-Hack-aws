import React, { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import type {
  AuditLogRecord,
  DataSourceRecord,
  IncidentRecord,
  ReportRecord,
  UserRecord,
  UserRole,
  WaterPoint,
  WaterPointStatus,
} from '../../shared/types';
import { apiFetch } from '../utils/api';
import { IncidentStageText } from './StatusText';

interface AdminConsoleViewProps {
  currentUser: UserRecord | null;
  incidents: IncidentRecord[];
  waterPoints: WaterPoint[];
  onRequireAuth: () => void;
  onRefresh: () => void;
}

export function AdminConsoleView({
  currentUser,
  incidents,
  waterPoints,
  onRequireAuth,
  onRefresh,
}: AdminConsoleViewProps) {
  const [subTab, setSubTab] = useState<'incidents' | 'moderation' | 'users' | 'sources' | 'audit'>('incidents');
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [reports, setReports] = useState<ReportRecord[]>([]);
  const [dataSources, setDataSources] = useState<DataSourceRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Override / Restoration state
  const [overrideIncidentId, setOverrideIncidentId] = useState<string | null>(null);
  const [overrideStatus, setOverrideStatus] = useState<WaterPointStatus>('OPERATIONAL');
  const [overrideReason, setOverrideReason] = useState('');
  const [restorationNotes, setRestorationNotes] = useState('Independent post-repair inspection confirmed continuous clean flow across taps.');
  const [importJson, setImportJson] = useState(
    JSON.stringify(
      [
        {
          name: 'Bogadi Ring Road Municipal Water Kiosk',
          address: 'Bogadi Main Road, Mysuru 570026',
          ward: 'Ward 42 - Bogadi',
          latitude: 12.2974,
          longitude: 76.6095,
          category: 'PUBLIC_KIOSK',
        },
      ],
      null,
      2
    )
  );

  const isAuthorized = currentUser?.role === 'OPS_MANAGER' || currentUser?.role === 'SUPER_ADMIN';
  const isSuperAdmin = currentUser?.role === 'SUPER_ADMIN';

  const loadAdminData = () => {
    if (!isAuthorized) return;
    Promise.all([
      apiFetch<{ users: UserRecord[] }>('/api/v1/admin/users'),
      apiFetch<{ reports: ReportRecord[] }>('/api/v1/reports'),
      apiFetch<{ dataSources: DataSourceRecord[] }>('/api/v1/system/data-sources'),
      apiFetch<{ auditLogs: AuditLogRecord[] }>('/api/v1/admin/audit-logs'),
    ])
      .then(([u, r, d, a]) => {
        setUsers(u.users);
        setReports(r.reports);
        setDataSources(d.dataSources);
        setAuditLogs(a.auditLogs);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load governance data'));
  };

  useEffect(() => {
    loadAdminData();
  }, [currentUser]);

  if (!isAuthorized) {
    return (
      <div className="p-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 max-w-xl">
        <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400 font-semibold text-sm">
          <ShieldCheck className="w-4 h-4" />
          <span>Operations Manager or Super Administrator Role Required</span>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-2">
          Role-based access control restricts governance, incident verification, role management, and audit logs from Citizen and Field Worker accounts.
        </p>
        <button
          type="button"
          onClick={onRequireAuth}
          className="mt-4 px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg"
        >
          Sign In as Ops Manager / Super Admin
        </button>
      </div>
    );
  }

  const fieldWorkers = users.filter((u) => u.role === 'FIELD_WORKER');

  const verifyIncident = async (incId: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/v1/incidents/${incId}`, {
        method: 'PATCH',
        body: JSON.stringify({ stage: 'VERIFIED' }),
      });
      setMessage('Incident verified and water point status updated.');
      onRefresh();
      loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    }
  };

  const assignFieldWorker = async (incId: string, workerId: string) => {
    if (!workerId) return;
    setError(null);
    try {
      await apiFetch('/api/v1/maintenance', {
        method: 'POST',
        body: JSON.stringify({ incidentId: incId, assignedToId: workerId }),
      });
      setMessage('Maintenance job assigned to field worker.');
      onRefresh();
      loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Assignment failed');
    }
  };

  const confirmRestorationProof = async (inc: IncidentRecord) => {
    setError(null);
    try {
      await apiFetch('/api/v1/verifications', {
        method: 'POST',
        body: JSON.stringify({
          waterPointId: inc.waterPointId,
          incidentId: inc.id,
          verificationType: 'RESTORATION_PROOF',
          outcome: 'OPERATIONAL_CONFIRMED',
          checklist: { flowContinuous: true, tapIntact: true, drainageClear: true },
          notes: restorationNotes,
        }),
      });
      setMessage('Restoration Proof confirmed. Incident marked RESOLVED and water point restored to OPERATIONAL.');
      onRefresh();
      loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restoration confirmation failed');
    }
  };

  const submitAdminOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideIncidentId) return;
    setError(null);
    try {
      await apiFetch(`/api/v1/incidents/${overrideIncidentId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          stage: overrideStatus === 'OPERATIONAL' ? 'RESOLVED' : 'VERIFIED',
          adminStatusOverride: overrideStatus,
          overrideReason,
        }),
      });
      setMessage('Administrative override recorded with mandatory audit reason.');
      setOverrideIncidentId(null);
      setOverrideReason('');
      onRefresh();
      loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Override failed');
    }
  };

  const handleModerateReport = async (reportId: string, status: string) => {
    try {
      await apiFetch(`/api/v1/reports/${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reason: `Moderated to ${status}` }),
      });
      loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Moderation failed');
    }
  };

  const handleRoleChange = async (userId: string, role: UserRole) => {
    setError(null);
    try {
      await apiFetch(`/api/v1/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role, reason: `Governance role update to ${role}` }),
      });
      setMessage('User role updated and logged.');
      loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Role update failed');
    }
  };

  const handleSyncOsm = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/v1/system/sync-osm', { method: 'POST' });
      setMessage(res.message);
      onRefresh();
      loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OSM sync failed');
    } finally {
      setBusy(false);
    }
  };

  const handleManualImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const items = JSON.parse(importJson);
      const res = await apiFetch<{ imported: number; errors: string[] }>('/api/v1/system/import', {
        method: 'POST',
        body: JSON.stringify({ items, sourceLabel: 'Municipal Verified JSON Import' }),
      });
      setMessage(`Imported ${res.imported} verified water point(s).`);
      onRefresh();
      loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON or import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Governance & Operations Console
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Authorized actions are logged with actor identity, request ID, and written justification.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg overflow-x-auto">
          {(
            [
              ['incidents', 'Incidents & Restoration'],
              ['moderation', 'Report Moderation'],
              ['users', 'Users & Roles'],
              ['sources', 'Data Adapters'],
              ['audit', 'Audit Logs'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                subTab === id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-700 dark:text-emerald-300">
          {message}
        </div>
      )}

      {subTab === 'incidents' && (
        <div className="space-y-4">
          {incidents.map((inc) => (
            <article
              key={inc.id}
              className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-mono text-slate-500">
                    {inc.id} · {inc.waterPointName} · Severity {inc.severity}
                  </div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">{inc.title}</h2>
                </div>
                <IncidentStageText stage={inc.stage} />
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-300">{inc.summary}</p>
              <div className="text-[11px] font-mono text-slate-500">
                Reports: {inc.reportCount} ({inc.uniqueReporterCount} independent) · Assigned:{' '}
                {inc.assignedToName || 'Unassigned'}
              </div>

              {inc.stage !== 'RESOLVED' && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {(inc.stage === 'SUBMITTED' || inc.stage === 'SUSPECTED' || inc.stage === 'CORROBORATED') && (
                    <button
                      type="button"
                      onClick={() => verifyIncident(inc.id)}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg"
                    >
                      Verify Failure Incident
                    </button>
                  )}

                  {!inc.assignedToUserId && (inc.stage === 'VERIFIED' || inc.stage === 'CORROBORATED') && (
                    <select
                      aria-label={`Assign field worker for ${inc.title}`}
                      defaultValue=""
                      onChange={(e) => assignFieldWorker(inc.id, e.target.value)}
                      className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="" disabled>
                        Assign Field Worker...
                      </option>
                      {fieldWorkers.map((fw) => (
                        <option key={fw.id} value={fw.id}>
                          {fw.name} ({fw.ward})
                        </option>
                      ))}
                    </select>
                  )}

                  {inc.stage === 'RESTORATION_CHECK' && (
                    <div className="flex flex-wrap items-center gap-2 w-full">
                      <input
                        type="text"
                        value={restorationNotes}
                        onChange={(e) => setRestorationNotes(e.target.value)}
                        aria-label="Restoration verification notes"
                        className="flex-1 min-w-[220px] px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                      <button
                        type="button"
                        onClick={() => confirmRestorationProof(inc)}
                        className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap"
                      >
                        Confirm Restoration Proof & Resolve
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setOverrideIncidentId(inc.id)}
                    className="px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Admin Override
                  </button>
                </div>
              )}

              {overrideIncidentId === inc.id && (
                <form onSubmit={submitAdminOverride} className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={overrideStatus}
                      onChange={(e) => setOverrideStatus(e.target.value as WaterPointStatus)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="OPERATIONAL">Override → OPERATIONAL</option>
                      <option value="MAINTENANCE">Override → MAINTENANCE</option>
                      <option value="UNAVAILABLE">Override → UNAVAILABLE</option>
                    </select>
                    <input
                      type="text"
                      required
                      minLength={8}
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="Mandatory documented reason (>=8 chars)..."
                      className="sm:col-span-2 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button type="submit" className="px-3 py-1.5 text-white bg-amber-700 hover:bg-amber-800 rounded-lg font-semibold">
                      Apply Documented Override
                    </button>
                    <button type="button" onClick={() => setOverrideIncidentId(null)} className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded-lg">
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </article>
          ))}
        </div>
      )}

      {subTab === 'moderation' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-3 px-4">Water Point</th>
                <th className="py-3 px-4">Reporter</th>
                <th className="py-3 px-4">Category & Signals</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Moderation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {reports.map((r) => (
                <tr key={r.id}>
                  <td className="py-3 px-4 font-medium">{r.waterPointName || r.waterPointId}</td>
                  <td className="py-3 px-4">{r.userName}</td>
                  <td className="py-3 px-4">
                    <div>{r.category} · Conf {Math.round(r.confidence * 100)}%</div>
                    <div className="text-[11px] font-mono text-slate-400">{r.flags.join(', ') || 'CLEAN'}</div>
                  </td>
                  <td className="py-3 px-4 font-mono">{r.status}</td>
                  <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleModerateReport(r.id, 'ACCEPTED')}
                      className="text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModerateReport(r.id, 'MODERATED')}
                      className="text-rose-600 hover:underline"
                    >
                      Dismiss
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'users' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-3 px-4">Name</th>
                <th className="py-3 px-4">Email</th>
                <th className="py-3 px-4">Ward</th>
                <th className="py-3 px-4">Role</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="py-3 px-4 font-medium">{u.name}</td>
                  <td className="py-3 px-4 font-mono">{u.email}</td>
                  <td className="py-3 px-4">{u.ward}</td>
                  <td className="py-3 px-4">
                    {isSuperAdmin ? (
                      <select
                        aria-label={`Change role for ${u.name}`}
                        value={u.role}
                        onChange={(e) => handleRoleChange(u.id, e.target.value as UserRole)}
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                      >
                        <option value="CITIZEN">CITIZEN</option>
                        <option value="FIELD_WORKER">FIELD_WORKER</option>
                        <option value="OPS_MANAGER">OPS_MANAGER</option>
                        <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                      </select>
                    ) : (
                      <span className="font-mono">{u.role}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'sources' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Registered Data Adapters ({dataSources.length})</h2>
              <button
                type="button"
                disabled={busy}
                onClick={handleSyncOsm}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Sync OpenStreetMap Mysuru</span>
              </button>
            </div>
            {dataSources.map((src) => (
              <div key={src.id} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 dark:text-white">{src.name}</span>
                  <span className="font-mono text-slate-500">{src.status} · {src.recordCount} records</span>
                </div>
                <p className="text-slate-600 dark:text-slate-400 mt-1">{src.reliabilityNote}</p>
                {src.errorMessage && <p className="text-amber-600 mt-1">{src.errorMessage}</p>}
              </div>
            ))}
          </div>

          <form onSubmit={handleManualImport} className="lg:col-span-5 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3 text-xs h-fit">
            <div className="flex items-center gap-1.5 font-semibold text-sm">
              <Upload className="w-4 h-4 text-sky-600" />
              <span>Manual Verified Dataset Import</span>
            </div>
            <p className="text-slate-500">
              Import verified municipal water-point JSON records when official municipal APIs are unavailable.
            </p>
            <textarea
              rows={8}
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
              className="w-full px-3 py-2 font-mono text-[11px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2 font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg"
            >
              Import Verified Records ({waterPoints.length} total in registry)
            </button>
          </form>
        </div>
      )}

      {subTab === 'audit' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Actor</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4">Target</th>
                <th className="py-3 px-4">Reason / Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {auditLogs.map((a) => (
                <tr key={a.id}>
                  <td className="py-2.5 px-4 font-mono text-[11px] whitespace-nowrap">
                    {new Date(a.createdAt).toLocaleString()}
                  </td>
                  <td className="py-2.5 px-4">
                    {a.actorName} <span className="text-slate-400 font-mono">({a.actorRole})</span>
                  </td>
                  <td className="py-2.5 px-4 font-mono">{a.action}</td>
                  <td className="py-2.5 px-4 font-mono">{a.targetType}:{a.targetId}</td>
                  <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{a.reason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
