import React, { useEffect, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { apiFetch } from '../utils/api';

interface ReliabilityAnalytics {
  wardBreakdown: Array<{
    ward: string;
    total: number;
    operational: number;
    availabilityPct: number;
    avgReliabilityScore: number;
    incidentCount: number;
  }>;
  categoryCounts: Record<string, number>;
  repeatLocations: Array<{
    id: string;
    code: string;
    name: string;
    ward: string;
    incidentCount: number;
    reliabilityScore: number;
  }>;
  scoreDistribution: Array<{
    code: string;
    name: string;
    score: number;
    confidencePct: number;
    status: string;
    hasSufficientObservations: boolean;
  }>;
}

interface RestorationAnalytics {
  totalResolved: number;
  pendingRestorationCheck: number;
  avgRestorationHours: number | null;
}

export function AnalyticsView() {
  const [rel, setRel] = useState<ReliabilityAnalytics | null>(null);
  const [rest, setRest] = useState<RestorationAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = () => {
    setLoading(true);
    setError(null);
    Promise.all([
      apiFetch<ReliabilityAnalytics>('/api/v1/analytics/reliability'),
      apiFetch<RestorationAnalytics>('/api/v1/analytics/restoration'),
    ])
      .then(([r1, r2]) => {
        setRel(r1);
        setRest(r2);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load reliability analytics');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadAnalytics();
  }, []);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading reliability analytics">
        <div className="h-7 w-72 bg-slate-200 dark:bg-slate-800 rounded" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
              <div className="h-3 w-32 bg-slate-200 dark:bg-slate-800 rounded" />
              <div className="h-7 w-16 bg-slate-200 dark:bg-slate-800 rounded" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 h-72 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900" />
          <div className="lg:col-span-5 h-72 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900" />
        </div>
      </div>
    );
  }

  if (error || !rel || !rest) {
    return (
      <div className="p-5 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-3">
        <span>{error || 'Analytics data unavailable.'}</span>
        <button
          type="button"
          onClick={loadAnalytics}
          className="px-3 py-1.5 rounded-lg bg-rose-700 text-white font-semibold hover:bg-rose-800 shrink-0"
        >
          Retry
        </button>
      </div>
    );
  }

  const maxCategoryCount = Math.max(1, ...Object.values(rel.categoryCounts));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Reliability Analytics & Audit Exports
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Actual observed database metrics. Points with &lt;5 observations are flagged as baseline estimates only.
          </p>
        </div>

        <div className="flex items-center gap-2 no-print">
          <a
            href="/api/v1/analytics/export.csv"
            download="neertrace-mysuru-reliability.csv"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </a>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print / PDF Report</span>
          </button>
        </div>
      </div>

      {/* Restoration SLA Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Verified Restorations (Actual)</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
            {rest.totalResolved}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Awaiting Restoration Proof</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-indigo-700 dark:text-indigo-400 mt-1">
            {rest.pendingRestorationCheck}
          </div>
        </div>
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-xs text-slate-500">Mean Time to Restoration</div>
          <div className="text-2xl font-bold font-mono tabular-nums mt-1">
            {rest.avgRestorationHours !== null ? `${rest.avgRestorationHours}h` : 'Insufficient resolved data'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Water Reliability Score Distribution */}
        <section className="lg:col-span-7 p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white pb-3 border-b border-slate-200 dark:border-slate-800">
            Water-Point Reliability Scores (0–100)
          </h2>
          <div className="mt-4 space-y-2.5">
            {rel.scoreDistribution.map((pt) => (
              <div key={pt.code} className="text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-800 dark:text-slate-200 truncate pr-2">
                    <span className="font-mono text-slate-400 mr-1.5">{pt.code}</span>
                    {pt.name}
                    {!pt.hasSufficientObservations && (
                      <span className="ml-1.5 text-[10px] text-amber-600 dark:text-amber-400">
                        (Baseline &lt;5 obs)
                      </span>
                    )}
                  </span>
                  <span className="font-mono tabular-nums shrink-0 text-slate-700 dark:text-slate-300">
                    {pt.score}/100 · {pt.confidencePct}% conf
                  </span>
                </div>
                <div className="mt-1 h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full ${
                      pt.score >= 75
                        ? 'bg-emerald-600'
                        : pt.score >= 50
                          ? 'bg-amber-500'
                          : 'bg-rose-600'
                    }`}
                    style={{ width: `${pt.score}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Incident Categories & Repeat Hotspots */}
        <section className="lg:col-span-5 space-y-6">
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white pb-3 border-b border-slate-200 dark:border-slate-800">
              Incident Categories (Observed)
            </h2>
            <div className="mt-3 space-y-2.5 text-xs">
              {Object.entries(rel.categoryCounts).map(([cat, count]) => (
                <div key={cat}>
                  <div className="flex justify-between">
                    <span>{cat.replace(/_/g, ' ')}</span>
                    <span className="font-mono tabular-nums">{count}</span>
                  </div>
                  <div className="mt-1 h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-sky-600"
                      style={{ width: `${Math.round((count / maxCategoryCount) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white pb-3 border-b border-slate-200 dark:border-slate-800">
              Repeated Failure Locations
            </h2>
            <div className="mt-3 space-y-2 text-xs">
              {rel.repeatLocations.length === 0 ? (
                <p className="text-slate-500">No repeated failures recorded.</p>
              ) : (
                rel.repeatLocations.map((loc) => (
                  <div key={loc.id} className="flex items-center justify-between">
                    <span className="truncate pr-2">{loc.name}</span>
                    <span className="font-mono tabular-nums text-rose-600 dark:text-rose-400 shrink-0">
                      {loc.incidentCount} incident(s)
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Ward-Wise Availability Table */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Ward-Wise Availability & Resource Distribution
          </h2>
        </div>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <th className="py-2.5 px-4 font-medium">Mysuru Ward</th>
              <th className="py-2.5 px-4 font-medium text-right">Points</th>
              <th className="py-2.5 px-4 font-medium text-right">Operational</th>
              <th className="py-2.5 px-4 font-medium text-right">Availability %</th>
              <th className="py-2.5 px-4 font-medium text-right">Mean Score</th>
              <th className="py-2.5 px-4 font-medium text-right">Incidents</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rel.wardBreakdown.map((w) => (
              <tr key={w.ward}>
                <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white">{w.ward}</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{w.total}</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{w.operational}</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{w.availabilityPct}%</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{w.avgReliabilityScore}/100</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{w.incidentCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
