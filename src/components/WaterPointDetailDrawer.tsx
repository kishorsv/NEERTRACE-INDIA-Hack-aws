import React, { useEffect, useState } from 'react';
import { ExternalLink, Navigation, Sparkles, X } from 'lucide-react';
import type {
  AlternativeWaterPoint,
  DeviceTelemetryRecord,
  IncidentRecord,
  ReliabilityAssessment,
  ReportRecord,
  UserRecord,
  VerificationRecord,
  WaterPoint,
} from '../../shared/types';
import { apiFetch } from '../utils/api';
import { IncidentStageText, StatusText, VerificationLabel } from './StatusText';

interface AiAnalysisResult {
  engineMode: string;
  summary: string;
  anomalyExplanation: string;
  conflictingEvidenceNote: string | null;
  suggestedNextActions: string[];
  guardrailNotice: string;
}

interface WaterPointDetailResponse {
  waterPoint: WaterPoint;
  assessment: ReliabilityAssessment;
  reports: ReportRecord[];
  incidents: IncidentRecord[];
  verifications: VerificationRecord[];
  telemetry: DeviceTelemetryRecord[];
  alternatives: AlternativeWaterPoint[];
}

interface WaterPointDetailDrawerProps {
  waterPointId: string | null;
  currentUser: UserRecord | null;
  onClose: () => void;
  onReportIssue: (wpId: string) => void;
}

export function WaterPointDetailDrawer({
  waterPointId,
  currentUser,
  onClose,
  onReportIssue,
}: WaterPointDetailDrawerProps) {
  const [data, setData] = useState<WaterPointDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<AiAnalysisResult | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!waterPointId) {
      setData(null);
      setAiResult(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAiResult(null);
    setAiError(null);
    apiFetch<WaterPointDetailResponse>(`/api/v1/water-points/${waterPointId}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load water point');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [waterPointId, reloadTick]);

  if (!waterPointId) return null;

  const runAiAnalysis = async () => {
    if (!currentUser) {
      setAiError('Sign in to run the Hybrid AI Intelligence briefing.');
      return;
    }
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await apiFetch<{ analysis: AiAnalysisResult }>('/api/v1/ai/analyze', {
        method: 'POST',
        body: JSON.stringify({ waterPointId }),
      });
      setAiResult(res.analysis);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI analysis failed');
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-950/50"
      role="dialog"
      aria-modal="true"
      aria-label="Water point reliability inspector"
    >
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 h-full overflow-y-auto p-6">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            {data ? (
              <>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {data.waterPoint.code} · {data.waterPoint.ward} · {data.waterPoint.isDemoData ? 'Demo Pilot Record' : data.waterPoint.dataSource}
                </p>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white mt-1">
                  {data.waterPoint.name}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{data.waterPoint.address}</p>
              </>
            ) : (
              <h2 className="text-lg font-semibold">Loading Water Point Details...</h2>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close water point detail drawer"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading && (
          <div className="mt-5 space-y-5 animate-pulse" aria-busy="true" aria-label="Loading reliability intelligence">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-5 border-b border-slate-200 dark:border-slate-800">
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="space-y-2">
                  <div className="h-3 w-20 bg-slate-200 dark:bg-slate-800 rounded" />
                  <div className="h-4 w-24 bg-slate-200 dark:bg-slate-800 rounded" />
                </div>
              ))}
            </div>
            <div className="space-y-3">
              <div className="h-5 w-48 bg-slate-200 dark:bg-slate-800 rounded" />
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="space-y-1.5">
                  <div className="h-3 w-full bg-slate-200 dark:bg-slate-800 rounded" />
                  <div className="h-1.5 w-full bg-slate-100 dark:bg-slate-800 rounded-full" />
                </div>
              ))}
            </div>
            <div className="h-24 w-full bg-slate-100 dark:bg-slate-800/70 rounded-xl" />
          </div>
        )}
        {error && !loading && (
          <div className="mt-5 p-4 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setReloadTick((n) => n + 1)}
              className="px-3 py-1.5 rounded-lg bg-rose-700 text-white font-semibold hover:bg-rose-800 shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {data && (
          <div className="mt-5 space-y-6">
            {/* Provenance Separation Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-5 border-b border-slate-200 dark:border-slate-800">
              <div>
                <div className="text-[11px] text-slate-500">Effective Status</div>
                <div className="mt-1"><StatusText status={data.waterPoint.effectiveStatus} /></div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Admin Verified</div>
                <div className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                  {data.waterPoint.adminVerifiedStatus}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Citizen Reported</div>
                <div className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                  {data.waterPoint.reportedStatus}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">IoT Sensor State</div>
                <div className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                  {data.waterPoint.sensorStatus === 'NO_SENSOR' ? 'Not Equipped' : data.waterPoint.sensorStatus}
                </div>
              </div>
            </div>

            {/* Module B: Water Reliability Score Explainability */}
            <section>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Water Reliability Score ({data.assessment.formulaVersion})
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    <VerificationLabel status={data.waterPoint.verificationStatus} /> · Schedule: {data.waterPoint.operatingSchedule} · Evidence count: {data.waterPoint.evidenceCount}
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-2xl font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400">
                    {data.assessment.score}/100
                  </span>
                  <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    Confidence: {data.assessment.confidencePct}% ({data.assessment.confidenceLabel})
                  </div>
                </div>
              </div>

              {data.assessment.staleWarning && (
                <div className="mt-3 p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
                  Confidence Guardrail: {data.assessment.staleWarning}
                </div>
              )}

              <div className="mt-3 space-y-2">
                {data.assessment.factors.map((f) => (
                  <div key={f.key} className="text-xs">
                    <div className="flex items-center justify-between text-slate-700 dark:text-slate-300">
                      <span>
                        {f.label} <span className="text-slate-400 font-mono">({Math.round(f.weight * 100)}%)</span>
                      </span>
                      <span className="font-mono tabular-nums">
                        {f.rawValue}/100 → +{f.weightedContribution}
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-sky-600 dark:bg-sky-500"
                        style={{ width: `${Math.min(100, Math.max(0, f.rawValue))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <ul className="mt-3 space-y-1 text-xs text-slate-600 dark:text-slate-400 list-disc pl-4">
                {data.assessment.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </section>

            {/* Primary Actions */}
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => onReportIssue(data.waterPoint.id)}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg transition-colors"
              >
                Report Issue at This Location
              </button>
              <button
                type="button"
                onClick={runAiAnalysis}
                disabled={aiLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 border border-sky-300 dark:border-sky-800 hover:bg-sky-50 dark:hover:bg-sky-950 rounded-lg transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{aiLoading ? 'Analyzing Evidence...' : 'Run Hybrid AI Briefing'}</span>
              </button>
              <a
                href={`https://www.openstreetmap.org/directions?to=${data.waterPoint.latitude},${data.waterPoint.longitude}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
              >
                <Navigation className="w-3.5 h-3.5" />
                <span>OpenStreetMap Route</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {aiError && <p className="text-xs text-rose-600">{aiError}</p>}
            {aiLoading && !aiResult && (
              <div className="p-4 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/40 dark:bg-sky-950/20 space-y-2 animate-pulse">
                <div className="h-4 w-44 bg-sky-200/80 dark:bg-sky-900 rounded" />
                <div className="h-3 w-full bg-sky-100 dark:bg-sky-900/60 rounded" />
                <div className="h-3 w-5/6 bg-sky-100 dark:bg-sky-900/60 rounded" />
              </div>
            )}
            {aiResult && (
              <section className="p-4 rounded-xl border border-sky-200 dark:border-sky-900 bg-sky-50/60 dark:bg-sky-950/30 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sky-900 dark:text-sky-200">
                    Hybrid Intelligence Briefing
                  </span>
                  <span className="font-mono text-[11px] text-sky-700 dark:text-sky-400">
                    {aiResult.engineMode}
                  </span>
                </div>
                <p className="text-slate-700 dark:text-slate-200 leading-relaxed">{aiResult.summary}</p>
                <p className="text-slate-600 dark:text-slate-300">
                  <strong>Anomaly Check:</strong> {aiResult.anomalyExplanation}
                </p>
                {aiResult.conflictingEvidenceNote && (
                  <p className="text-amber-700 dark:text-amber-300">
                    <strong>Conflicting Signals:</strong> {aiResult.conflictingEvidenceNote}
                  </p>
                )}
                <div>
                  <strong className="text-slate-800 dark:text-slate-200">Suggested Next Actions:</strong>
                  <ul className="mt-1 list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-300">
                    {aiResult.suggestedNextActions.map((act, idx) => (
                      <li key={idx}>{act}</li>
                    ))}
                  </ul>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-sky-200/70 dark:border-sky-900">
                  {aiResult.guardrailNotice}
                </p>
              </section>
            )}

            {/* Nearby Verified Alternatives */}
            <section className="pt-4 border-t border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Nearby Verified Operational Alternatives
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Excludes unverified OSM discovery points and unavailable locations.
              </p>
              <div className="mt-3 space-y-2">
                {data.alternatives.length === 0 ? (
                  <p className="text-xs text-slate-500">No verified operational alternatives found in registry.</p>
                ) : (
                  data.alternatives.map((alt) => (
                    <div
                      key={alt.waterPoint.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-lg border border-slate-200 dark:border-slate-800"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {alt.waterPoint.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {alt.distanceMeters}m (~{alt.walkingMinutes} min walk) · Score {alt.waterPoint.reliabilityScore}/100 ({alt.waterPoint.confidenceLabel}) ·{' '}
                          {alt.freshnessHours !== null ? `Verified ${alt.freshnessHours}h ago` : 'Unverified age'}
                        </div>
                        {alt.cautionNote && (
                          <div className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">{alt.cautionNote}</div>
                        )}
                      </div>
                      <a
                        href={`https://www.openstreetmap.org/directions?from=${data.waterPoint.latitude},${data.waterPoint.longitude}&to=${alt.waterPoint.latitude},${alt.waterPoint.longitude}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-400 border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                      >
                        Directions
                      </a>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Incidents & Verification Timeline */}
            <section className="pt-4 border-t border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Incidents & Verification History
              </h3>
              <div className="mt-3 space-y-2">
                {data.incidents.map((inc) => (
                  <div key={inc.id} className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{inc.title}</span>
                      <IncidentStageText stage={inc.stage} />
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 mt-1">{inc.summary}</p>
                    <div className="text-[11px] font-mono text-slate-400 mt-1">
                      Reports: {inc.reportCount} ({inc.uniqueReporterCount} independent) · Severity: {inc.severity}
                    </div>
                  </div>
                ))}
                {data.verifications.map((v) => (
                  <div key={v.id} className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {v.verificationType.replace(/_/g, ' ')} — {v.outcome.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {new Date(v.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 mt-1">
                      {v.verifierName} ({v.verifierRole}): {v.notes}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
