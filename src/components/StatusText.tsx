import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { IncidentStage, VerificationStatus, WaterPointStatus } from '../../shared/types';

export function StatusText({ status }: { status: WaterPointStatus }) {
  switch (status) {
    case 'OPERATIONAL':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Operational
        </span>
      );
    case 'DEGRADED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400 whitespace-nowrap">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Degraded Flow
        </span>
      );
    case 'UNAVAILABLE':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Unavailable
        </span>
      );
    case 'MAINTENANCE':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700 dark:text-sky-400 whitespace-nowrap">
          <Wrench className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Maintenance
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 whitespace-nowrap">
          <HelpCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Unverified / Unknown
        </span>
      );
  }
}

export function VerificationLabel({ status }: { status: VerificationStatus }) {
  const labels: Record<VerificationStatus, string> = {
    OFFICIAL_VERIFIED: 'Official Verified',
    FIELD_VERIFIED: 'Field Verified',
    OSM_DISCOVERY: 'OSM Discovery (Unverified)',
    COMMUNITY_CANDIDATE: 'Community Candidate',
  };
  const colors: Record<VerificationStatus, string> = {
    OFFICIAL_VERIFIED: 'text-emerald-700 dark:text-emerald-400',
    FIELD_VERIFIED: 'text-sky-700 dark:text-sky-400',
    OSM_DISCOVERY: 'text-amber-700 dark:text-amber-400',
    COMMUNITY_CANDIDATE: 'text-slate-600 dark:text-slate-400',
  };
  return <span className={`text-xs font-medium ${colors[status]}`}>{labels[status]}</span>;
}

export function IncidentStageText({ stage }: { stage: IncidentStage }) {
  const map: Record<IncidentStage, { label: string; cls: string }> = {
    SUBMITTED: { label: 'Submitted', cls: 'text-slate-600 dark:text-slate-400' },
    SUSPECTED: { label: 'Suspected', cls: 'text-amber-700 dark:text-amber-400' },
    CORROBORATED: { label: 'Corroborated', cls: 'text-amber-700 dark:text-amber-300' },
    VERIFIED: { label: 'Verified Failure', cls: 'text-rose-700 dark:text-rose-400' },
    ASSIGNED: { label: 'Assigned', cls: 'text-sky-700 dark:text-sky-400' },
    REPAIR_IN_PROGRESS: { label: 'Repair in Progress', cls: 'text-sky-700 dark:text-sky-300' },
    RESTORATION_CHECK: { label: 'Restoration Check', cls: 'text-indigo-700 dark:text-indigo-400' },
    RESOLVED: { label: 'Resolved', cls: 'text-emerald-700 dark:text-emerald-400' },
  };
  const item = map[stage];
  return <span className={`text-xs font-semibold whitespace-nowrap ${item.cls}`}>{item.label}</span>;
}
