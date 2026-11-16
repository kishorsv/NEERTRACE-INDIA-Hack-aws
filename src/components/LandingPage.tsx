import React, { useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { BrandMark } from './BrandMark';

interface LandingStats {
  totalWaterPoints: number;
  operationalPoints: number;
  verifiedFailures: number;
  resolvedIncidents: number;
  avgReliabilityScore: number;
}

interface LandingPageProps {
  stats: LandingStats | null;
  onExplorePlatform: () => void;
  onOpenAuth: () => void;
}

export function LandingPage({ stats, onExplorePlatform, onOpenAuth }: LandingPageProps) {
  const [legalDialog, setLegalDialog] = useState<'privacy' | 'terms' | 'contact' | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [fieldImgFailed, setFieldImgFailed] = useState(false);
  const [citizenImgFailed, setCitizenImgFailed] = useState(false);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Top Bar Contract: exactly 3 zones */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-950/95 border-b border-slate-200 dark:border-slate-800 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="inline-flex items-center gap-2.5 text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 font-display"
          >
            <BrandMark className="w-6 h-6 text-sky-700 dark:text-sky-400 shrink-0" />
            <span>NEERTRACE INDIA</span>
          </a>

          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a href="#problem" className="hover:text-sky-700 dark:hover:text-sky-400 transition-colors whitespace-nowrap shrink-0">
              Problem
            </a>
            <a href="#engine" className="hover:text-sky-700 dark:hover:text-sky-400 transition-colors whitespace-nowrap shrink-0">
              Intelligence
            </a>
            <a href="#impact" className="hover:text-sky-700 dark:hover:text-sky-400 transition-colors whitespace-nowrap shrink-0">
              Impact
            </a>
            <a href="#architecture" className="hover:text-sky-700 dark:hover:text-sky-400 transition-colors whitespace-nowrap shrink-0">
              Architecture
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={onExplorePlatform}
              className="px-4 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Explore Platform
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Hero Split */}
        <section className="max-w-7xl mx-auto px-6 pt-12 pb-10 lg:pt-16 lg:pb-14">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium text-sky-700 dark:text-sky-400 mb-3">
                Mysuru Civic Pilot · Karnataka, India · Techfest 2026–27
              </p>
              <h1
                className="font-display font-bold tracking-tight text-slate-900 dark:text-white text-balance"
                style={{ fontSize: 'clamp(2.25rem, 3.8vw, 3.4rem)', lineHeight: 1.1 }}
              >
                Verified Reliability for Public Drinking-Water Infrastructure
              </h1>
              <p className="mt-4 text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                Every Drop. Every Location. Every Moment. NEERTRACE INDIA detects access failures through multi-signal corroboration, separates unverified reports from confirmed status, and proves repair restoration before marking public water points operational.
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={onExplorePlatform}
                  className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-lg transition-colors whitespace-nowrap"
                >
                  <span>Explore Platform</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onOpenAuth}
                  className="px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-900 rounded-lg transition-colors whitespace-nowrap"
                >
                  Sign In / Register
                </button>
              </div>
              <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
                OpenStreetMap discovery nodes are strictly separated from field-verified public water points.
              </p>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-full min-h-[300px] lg:min-h-[390px] rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-900">
                {!heroImgFailed ? (
                  <img
                    src="/src/assets/images/hero_mysuru_water_1794840002802.jpg"
                    alt="Public drinking water kiosk in Mysuru, Karnataka"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-slate-900 to-sky-950 p-8 text-center">
                    <div>
                      <BrandMark className="w-12 h-12 text-sky-400 mx-auto mb-3" />
                      <p className="text-sm font-medium text-slate-200">
                        Mysuru Public Drinking-Water Reliability Network
                      </p>
                    </div>
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-transparent p-5">
                  <p className="text-xs font-medium text-sky-300">
                    Mysuru Urban Pilot Network
                  </p>
                  <p className="text-sm font-medium text-white mt-0.5">
                    Multi-signal verification across kiosks, transit standposts, and RO stations
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Live Database-Backed Statistics Strip */}
          <div className="mt-10 grid grid-cols-2 lg:grid-cols-4 gap-4 border-t border-b border-slate-200 dark:border-slate-800 py-6">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Registered Water Points</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
                {stats ? stats.totalWaterPoints : '—'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Live SQLite database count</div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Verified Operational</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
                {stats ? stats.operationalPoints : '—'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Confirmed available locations</div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Active Verified Failures</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400 mt-1">
                {stats ? stats.verifiedFailures : '—'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Under repair or dispatch</div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Mean Reliability Score</div>
              <div className="text-2xl font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400 mt-1">
                {stats ? `${stats.avgReliabilityScore}/100` : '—'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {stats ? `${stats.resolvedIncidents} verified restoration(s)` : 'Computing from records'}
              </div>
            </div>
          </div>
        </section>

        {/* Problem & Geospatial Network Section */}
        <section id="problem" className="max-w-7xl mx-auto px-6 py-14 border-b border-slate-200 dark:border-slate-800">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-6 space-y-6">
              <div>
                <p className="text-xs font-semibold text-sky-700 dark:text-sky-400">The Reliability Gap</p>
                <h2 className="text-2xl lg:text-3xl font-bold tracking-tight text-slate-900 dark:text-white mt-1 text-balance">
                  Why Complaint Portals Fail Public Drinking-Water Access
                </h2>
              </div>
              <div className="space-y-4 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="font-semibold text-slate-900 dark:text-white">01. Invisible Failures</h3>
                  <p className="mt-1">
                    Commuters walk to public taps and bus-stand kiosks without knowing whether supply is running, dry, or under maintenance.
                  </p>
                </div>
                <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="font-semibold text-slate-900 dark:text-white">02. Unverified & Duplicate Status</h3>
                  <p className="mt-1">
                    A single unverified complaint can be noisy, while unvalidated map pins misrepresent discovery candidates as guaranteed water supply.
                  </p>
                </div>
                <div>
                  <h3 className="font-semibold text-slate-900 dark:text-white">03. Unproven Restoration</h3>
                  <p className="mt-1">
                    Closing a maintenance ticket does not prove water is flowing. NEERTRACE requires independent post-repair verification evidence.
                  </p>
                </div>
              </div>
            </div>

            {/* Animated Geospatial Infrastructure SVG Visualization */}
            <div className="lg:col-span-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-900 p-6 text-slate-100">
                <div className="flex items-center justify-between text-xs text-slate-400 mb-4">
                  <span>Mysuru Ward Telemetry & Verification Topology</span>
                  <span className="font-mono">12.307°N · 76.652°E</span>
                </div>
                <svg viewBox="0 0 520 280" className="w-full h-auto" role="img" aria-label="Animated Mysuru geospatial water verification network">
                  <defs>
                    <pattern id="grid" width="26" height="26" patternUnits="userSpaceOnUse">
                      <path d="M 26 0 L 0 0 0 26" fill="none" stroke="rgba(148,163,184,0.12)" strokeWidth="1" />
                    </pattern>
                  </defs>
                  <rect width="520" height="280" fill="url(#grid)" rx="8" />
                  {/* Feeder links */}
                  <g stroke="rgba(56,189,248,0.35)" strokeWidth="1.5" strokeDasharray="4 4">
                    <line x1="250" y1="135" x2="115" y2="75" />
                    <line x1="250" y1="135" x2="395" y2="85" />
                    <line x1="250" y1="135" x2="355" y2="215" />
                    <line x1="250" y1="135" x2="145" y2="205" />
                    <line x1="395" y1="85" x2="455" y2="175" />
                  </g>
                  {/* Animated flow ring on central node */}
                  <circle cx="250" cy="135" r="24" fill="none" stroke="#0EA5E9" strokeWidth="1.5" opacity="0.45">
                    <animate attributeName="r" values="14;28;14" dur="3.6s" repeatCount="indefinite" />
                    <animate attributeName="opacity" values="0.65;0.1;0.65" dur="3.6s" repeatCount="indefinite" />
                  </circle>
                  {/* Nodes */}
                  <g>
                    <circle cx="250" cy="135" r="9" fill="#10B981" />
                    <text x="250" y="160" textAnchor="middle" fill="#E2E8F0" fontSize="11" fontFamily="Plus Jakarta Sans">
                      K.R. Circle (94/100)
                    </text>
                  </g>
                  <g>
                    <circle cx="115" cy="75" r="8" fill="#10B981" />
                    <text x="115" y="58" textAnchor="middle" fill="#CBD5E1" fontSize="10">
                      Railway Gate (81/100)
                    </text>
                  </g>
                  <g>
                    <circle cx="395" cy="85" r="9" fill="#EF4444" />
                    <text x="395" y="68" textAnchor="middle" fill="#FCA5A5" fontSize="10">
                      Suburb Bus Stand (Unavailable)
                    </text>
                  </g>
                  <g>
                    <circle cx="145" cy="205" r="8" fill="#F59E0B" />
                    <text x="145" y="228" textAnchor="middle" fill="#FDE68A" fontSize="10">
                      Saraswathipuram (Maintenance)
                    </text>
                  </g>
                  <g>
                    <circle cx="355" cy="215" r="8" fill="#10B981" />
                    <text x="355" y="238" textAnchor="middle" fill="#CBD5E1" fontSize="10">
                      Palace North Gate (Verified Alt)
                    </text>
                  </g>
                  <g>
                    <circle cx="455" cy="175" r="7" fill="#94A3B8" />
                    <text x="455" y="198" textAnchor="middle" fill="#94A3B8" fontSize="10">
                      OSM Candidate
                    </text>
                  </g>
                </svg>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 border-t border-slate-800 pt-3">
                  <span>Green: Verified Operational · Amber: Maintenance/Suspected · Red: Verified Failure · Grey: Unverified OSM</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Three Innovation Modules */}
        <section id="engine" className="max-w-7xl mx-auto px-6 py-14 border-b border-slate-200 dark:border-slate-800">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold text-sky-700 dark:text-sky-400">
              NEERTRACE Reliability Intelligence Engine (NRIE)
            </p>
            <h2 className="text-2xl lg:text-3xl font-bold tracking-tight text-slate-900 dark:text-white mt-1 text-balance">
              Three Deterministic and Explainable Verification Modules
            </h2>
          </div>

          <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-6">
            <article className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <p className="text-xs font-mono text-sky-700 dark:text-sky-400">Module A</p>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white mt-1">
                Multi-Signal Failure Intelligence
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Combines citizen reports, field inspections, operating schedules, and optional IoT sensors. Evaluates Haversine proximity, suppresses 6-hour duplicates, and requires independent user corroboration before advancing beyond Suspected.
              </p>
              <p className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs font-mono text-slate-500 dark:text-slate-400">
                SUBMITTED → SUSPECTED → CORROBORATED → VERIFIED
              </p>
            </article>

            <article className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <p className="text-xs font-mono text-sky-700 dark:text-sky-400">Module B</p>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white mt-1">
                Transparent Water Reliability Score
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Computes an explainable 0–100 score from 5 weighted factors with an explicit confidence percentage. Stale verification (&gt;72h) or unverified OSM records reduce confidence rather than producing false positive availability.
              </p>
              <p className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs font-mono text-slate-500 dark:text-slate-400">
                30% Obs · 25% Status · 20% Incidents · 15% Maint · 10% Uptime
              </p>
            </article>

            <article className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <p className="text-xs font-mono text-sky-700 dark:text-sky-400">Module C</p>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white mt-1">
                Restoration Proof Engine
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Separates repair completion from public restoration. Demands physical checklist completion, field notes, and an independent post-repair verification observation—or a documented admin override logged in the audit trail.
              </p>
              <p className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs font-mono text-slate-500 dark:text-slate-400">
                REPAIR_IN_PROGRESS → RESTORATION_CHECK → RESOLVED
              </p>
            </article>
          </div>
        </section>

        {/* Real-World Impact */}
        <section id="impact" className="max-w-7xl mx-auto px-6 py-14 border-b border-slate-200 dark:border-slate-800">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8 items-stretch">
            <article className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col">
              <div className="aspect-[4/3] bg-slate-200 dark:bg-slate-800 overflow-hidden">
                {!citizenImgFailed ? (
                  <img
                    src="/src/assets/images/citizen_water_access_1794840002199.jpg"
                    alt="Citizens accessing clean verified public drinking water in South India"
                    referrerPolicy="no-referrer"
                    onError={() => setCitizenImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs text-slate-500">
                    Citizen Water Access Photo
                  </div>
                )}
              </div>
              <div className="p-6 flex-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">For Commuters & Residents</p>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white mt-1">
                  Verified Nearby Alternatives During Outages
                </h3>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  When a water kiosk goes down, NEERTRACE automatically ranks the nearest verified operational water points by walking distance, freshness timestamp, and confidence—never recommending unverified candidates.
                </p>
              </div>
            </article>

            <article className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col">
              <div className="aspect-[4/3] bg-slate-200 dark:bg-slate-800 overflow-hidden">
                {!fieldImgFailed ? (
                  <img
                    src="/src/assets/images/field_worker_inspection_1794840003066.jpg"
                    alt="Field water utility engineer inspecting municipal tap pressure valve"
                    referrerPolicy="no-referrer"
                    onError={() => setFieldImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs text-slate-500">
                    Field Worker Inspection Photo
                  </div>
                )}
              </div>
              <div className="p-6 flex-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">For Field Teams & Municipal Ops</p>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white mt-1">
                  Offline-Ready Field Capture & Audit Accountability
                </h3>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Technicians receive prioritized dispatches, capture before/after evidence offline or online, and complete standardized restoration checklists backed by immutable administrative audit trails.
                </p>
              </div>
            </article>
          </div>
        </section>

        {/* Architecture */}
        <section id="architecture" className="max-w-7xl mx-auto px-6 py-14">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold text-sky-700 dark:text-sky-400">Serverless-First AWS & Full-Stack Design</p>
            <h2 className="text-2xl lg:text-3xl font-bold tracking-tight text-slate-900 dark:text-white mt-1 text-balance">
              Transparent Data Provenance & Cloud Architecture
            </h2>
          </div>

          <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-xs font-mono text-slate-500">01 · Ingress & Auth</div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white mt-1">Amazon Cognito & API Gateway</div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                Least-privilege RBAC across Citizen, Field Worker, Ops Manager, and Super Admin roles with JWT verification and rate limiting.
              </p>
            </div>
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-xs font-mono text-slate-500">02 · Intelligence & State</div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white mt-1">AWS Lambda & DynamoDB / SQLite</div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                Event-driven NRIE processing with DynamoDB Streams / WebSockets, idempotent report ingestion, and full audit history.
              </p>
            </div>
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-xs font-mono text-slate-500">03 · Hybrid AI Guardrails</div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white mt-1">Deterministic + Gemini Server-Side</div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                Statistical Z-score anomalies paired with server-side Gemini summarization—never fabricating readings or auto-closing critical failures.
              </p>
            </div>
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="text-xs font-mono text-slate-500">04 · Open Adapters</div>
              <div className="text-sm font-semibold text-slate-900 dark:text-white mt-1">OSM Overpass & IoT Telemetry</div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                Pluggable adapters with timeouts, backoff retries, and strict tagging so unverified discovery data is never conflated with official status.
              </p>
            </div>
          </div>

          <div className="mt-10 p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Inspect the Live Mysuru Civic Water Network
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                Test the complete 13-step multi-user failure verification and restoration proof workflow in real time.
              </p>
            </div>
            <button
              type="button"
              onClick={onExplorePlatform}
              className="px-5 py-2.5 text-sm font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Launch Intelligence Console
            </button>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="max-w-7xl mx-auto px-6 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div>
            <span className="font-semibold text-slate-800 dark:text-slate-200">NEERTRACE INDIA</span>
            <span className="mx-2">·</span>
            <span>Mysuru Pilot Civic Infrastructure Platform</span>
          </div>
          <div className="flex items-center gap-6">
            <button type="button" onClick={() => setLegalDialog('privacy')} className="hover:text-slate-900 dark:hover:text-slate-200">
              Privacy Policy
            </button>
            <button type="button" onClick={() => setLegalDialog('terms')} className="hover:text-slate-900 dark:hover:text-slate-200">
              Terms of Use
            </button>
            <button type="button" onClick={() => setLegalDialog('contact')} className="hover:text-slate-900 dark:hover:text-slate-200">
              Contact
            </button>
          </div>
        </div>
      </footer>

      {legalDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-semibold capitalize">{legalDialog} Notice</h3>
              <button
                type="button"
                onClick={() => setLegalDialog(null)}
                aria-label="Close legal dialog"
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mt-4 text-xs text-slate-600 dark:text-slate-300 space-y-2 leading-relaxed">
              {legalDialog === 'privacy' && (
                <p>
                  NEERTRACE INDIA collects geolocation coordinates and evidence photos strictly with explicit user consent for validating civic water infrastructure reports. No unnecessary personal telemetry or background location tracking is performed.
                </p>
              )}
              {legalDialog === 'terms' && (
                <p>
                  OpenStreetMap discovery markers represent community-mapped points only and do not guarantee water availability. Official status reflects field-worker or administrator verification records.
                </p>
              )}
              {legalDialog === 'contact' && (
                <p>
                  Pilot Operations Desk: Mysuru Civic Reliability Pilot Team · Email: operations@neertrace.in · Techfest 2026–27 Campus to Cloud Track.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
