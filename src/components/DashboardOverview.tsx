import React from 'react';
import { ArrowRight, CheckCircle2, ShieldAlert } from 'lucide-react';
import type {
  AuditLogRecord,
  IncidentRecord,
  UserRecord,
  WaterPoint,
} from '../../shared/types';
import { IncidentStageText, StatusText } from './StatusText';

export interface OverviewPayload {
  totals: {
    totalWaterPoints: number;
    operationalPoints: number;
    degradedPoints: number;
    unavailablePoints: number;
    maintenancePoints: number;
    unknownPoints: number;
    suspectedFailures: number;
    verifiedFailures: number;
    restorationRequests: number;
    resolvedIncidents: number;
    avgVerificationTimeHours: number | null;
    avgFreshnessHours: number | null;
    avgReliabilityScore: number;
  };
  recentlyVerified: WaterPoint[];
  recentActivities: AuditLogRecord[];
}

interface DashboardOverviewProps {
  overview: OverviewPayload | null;
  incidents: IncidentRecord[];
  apiHealthy: boolean;
  currentUser: UserRecord | null;
  onSelectWaterPoint: (wpId: string) => void;
  onNavigateTab: (tab: string) => void;
}

export function DashboardOverview({
  overview,
  incidents,
  apiHealthy,
  currentUser,
  onSelectWaterPoint,
  onNavigateTab,
}: DashboardOverviewProps) {
  if (!overview) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const { totals } = overview;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Mysuru Water Reliability Operations Overview
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Live database intelligence · Pilot locations labeled as Demo Data · WebSocket synchronized
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono text-slate-600 dark:text-slate-300">
          <span>API: {apiHealthy ? 'Healthy' : 'Degraded'}</span>
          <span>·</span>
          <span>Freshness: {totals.avgFreshnessHours !== null ? `${totals.avgFreshnessHours}h avg` : 'N/A'}</span>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Registered</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">{totals.totalWaterPoints}</div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Operational</div>
          <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
            {totals.operationalPoints}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Suspected</div>
          <div className="text-xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400 mt-1">
            {totals.suspectedFailures}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Verified Fail</div>
          <div className="text-xl font-bold font-mono tabular-nums text-rose-700 dark:text-rose-400 mt-1">
            {totals.verifiedFailures}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Maintenance</div>
          <div className="text-xl font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400 mt-1">
            {totals.maintenancePoints}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Restoration Check</div>
          <div className="text-xl font-bold font-mono tabular-nums text-indigo-700 dark:text-indigo-400 mt-1">
            {totals.restorationRequests}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Avg Verify Time</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">
            {totals.avgVerificationTimeHours !== null ? `${totals.avgVerificationTimeHours}h` : '—'}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Mean Score</div>
          <div className="text-xl font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400 mt-1">
            {totals.avgReliabilityScore}
          </div>
        </div>
      </div>

      {/* End-to-End Pilot Verification Guide */}
      <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Reproducible Mysuru Pilot Workflow
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Current session: {currentUser ? `${currentUser.name} (${currentUser.role})` : 'Guest Observer — Sign in to submit or verify'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigateTab('report')}
              className="px-3 py-1.5 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-lg whitespace-nowrap"
            >
              1. Submit Citizen Report
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('field')}
              className="px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg whitespace-nowrap"
            >
              2. Field Repair
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('admin')}
              className="px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg whitespace-nowrap"
            >
              3. Verify & Restore
            </button>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs text-slate-600 dark:text-slate-300">
          <div>
            <strong className="text-slate-900 dark:text-white">Step 1–4 · Report & Validate</strong>
            <p className="mt-0.5">Citizen 1 submits geotagged report → NRIE sets SUSPECTED (never auto-verified).</p>
          </div>
          <div>
            <strong className="text-slate-900 dark:text-white">Step 5–6 · Corroborate</strong>
            <p className="mt-0.5">Citizen 2 independently confirms → stage promotes to CORROBORATED.</p>
          </div>
          <div>
            <strong className="text-slate-900 dark:text-white">Step 7–9 · Verify & Repair</strong>
            <p className="mt-0.5">Ops Manager verifies & assigns Field Worker → technician logs repair & checklist.</p>
          </div>
          <div>
            <strong className="text-slate-900 dark:text-white">Step 10–13 · Restoration Proof</strong>
            <p className="mt-0.5">Restoration check confirms flow → incident resolves & reliability history updates.</p>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Active Incidents Table */}
        <section className="min-w-0 lg:col-span-7 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Active Incident Pipeline
            </h2>
            <button
              type="button"
              onClick={() => onNavigateTab('admin')}
              className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline inline-flex items-center gap-1"
            >
              <span>Manage Queue</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {incidents.length === 0 ? (
              <p className="py-6 text-xs text-slate-500 text-center">No incidents recorded.</p>
            ) : (
              incidents.slice(0, 6).map((inc) => (
                <div key={inc.id} className="py-3 flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => onSelectWaterPoint(inc.waterPointId)}
                      className="w-full text-left text-xs font-semibold text-slate-900 dark:text-slate-100 hover:text-sky-700 dark:hover:text-sky-400 truncate block"
                    >
                      {inc.title}
                    </button>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {inc.waterPointName} · {inc.reportCount} report(s) ({inc.uniqueReporterCount} independent) · Severity {inc.severity}
                    </p>
                    {inc.anomalyFlags.length > 0 && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5 inline-flex items-center gap-1">
                        <ShieldAlert className="w-3 h-3 shrink-0" />
                        <span>
                          {inc.anomalyFlags
                            .map((f) =>
                              f
                                .toLowerCase()
                                .replace(/_/g, ' ')
                                .replace(/^\w/, (c) => c.toUpperCase())
                            )
                            .join(' · ')}
                        </span>
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <IncidentStageText stage={inc.stage} />
                    <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                      {new Date(inc.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Recently Verified & Audit Stream */}
        <section className="min-w-0 lg:col-span-5 space-y-6">
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white pb-3 border-b border-slate-200 dark:border-slate-800">
              Recently Verified Locations
            </h2>
            <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {overview.recentlyVerified.map((wp) => (
                <div key={wp.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => onSelectWaterPoint(wp.id)}
                      className="w-full text-xs font-medium text-slate-900 dark:text-slate-100 hover:text-sky-700 dark:hover:text-sky-400 truncate block text-left"
                    >
                      {wp.name}
                    </button>
                    <div className="text-[11px] text-slate-500 font-mono">
                      Score {wp.reliabilityScore}/100 · Conf {wp.confidencePct}%
                    </div>
                  </div>
                  <StatusText status={wp.effectiveStatus} />
                </div>
              ))}
            </div>
          </div>

          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white pb-3 border-b border-slate-200 dark:border-slate-800">
              Recent System Audit Activity
            </h2>
            <div className="mt-3 space-y-2.5 max-h-56 overflow-y-auto">
              {overview.recentActivities.slice(0, 8).map((aud) => (
                <div key={aud.id} className="text-xs flex items-start gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-sky-600 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <span className="font-medium text-slate-900 dark:text-slate-100">{aud.action}</span>{' '}
                    <span className="text-slate-500">by {aud.actorName}</span>
                    {aud.reason && <p className="text-[11px] text-slate-500 truncate">{aud.reason}</p>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
