import { GoogleGenAI, Type } from '@google/genai';
import { computeReliabilityAssessment, detectStatisticalAnomalies } from '../shared/nrie';
import type { IncidentRecord, ReportRecord, VerificationRecord, WaterPoint } from '../shared/types';

export interface AiAnalysisOutput {
  engineMode: 'HYBRID_GEMINI_AND_NRIE' | 'DETERMINISTIC_NRIE_FALLBACK';
  summary: string;
  anomalyExplanation: string;
  conflictingEvidenceNote: string | null;
  suggestedNextActions: string[];
  guardrailNotice: string;
}

const GUARDRAIL_NOTICE =
  'AI assists summarization and anomaly explanation only. It does not invent evidence, certify water potability, or auto-close critical incidents.';

export async function analyzeWaterPointIntelligence(
  waterPoint: WaterPoint,
  incidents: IncidentRecord[],
  reports: ReportRecord[],
  verifications: VerificationRecord[],
  allIncidents: IncidentRecord[]
): Promise<AiAnalysisOutput> {
  const assessment = computeReliabilityAssessment(waterPoint, verifications, incidents);
  const anomalies = detectStatisticalAnomalies(waterPoint.id, waterPoint.ward, allIncidents);

  // Detect conflicting evidence deterministically
  let conflictingEvidenceNote: string | null = null;
  if (
    waterPoint.adminVerifiedStatus === 'OPERATIONAL' &&
    waterPoint.reportedStatus !== 'OPERATIONAL' &&
    waterPoint.reportedStatus !== 'UNKNOWN'
  ) {
    conflictingEvidenceNote = `Admin verified status is OPERATIONAL, but latest community/sensor signal indicates ${waterPoint.reportedStatus}.`;
  } else if (
    waterPoint.sensorStatus !== 'NO_SENSOR' &&
    waterPoint.sensorStatus !== waterPoint.adminVerifiedStatus
  ) {
    conflictingEvidenceNote = `IoT telemetry reports ${waterPoint.sensorStatus} while admin record states ${waterPoint.adminVerifiedStatus}.`;
  }

  const deterministicActions: string[] = [];
  const activeIncidents = incidents.filter((i) => i.stage !== 'RESOLVED');
  if (activeIncidents.some((i) => i.stage === 'SUSPECTED' || i.stage === 'CORROBORATED')) {
    deterministicActions.push('Assign Operations Manager review to verify or reject active citizen reports.');
  }
  if (activeIncidents.some((i) => i.stage === 'VERIFIED')) {
    deterministicActions.push('Dispatch a Field Worker to inspect and begin maintenance.');
  }
  if (activeIncidents.some((i) => i.stage === 'RESTORATION_CHECK')) {
    deterministicActions.push('Complete independent Restoration Proof verification before marking operational.');
  }
  if (assessment.staleWarning) {
    deterministicActions.push('Schedule routine field inspection to refresh verification freshness.');
  }
  if (deterministicActions.length === 0) {
    deterministicActions.push('Continue periodic verification checks per standard operating schedule.');
  }

  const deterministicFallback: AiAnalysisOutput = {
    engineMode: 'DETERMINISTIC_NRIE_FALLBACK',
    summary: `${waterPoint.name} currently holds an effective status of ${waterPoint.effectiveStatus} with a ${assessment.score}/100 Water Reliability Score (${assessment.confidenceLabel} confidence, ${assessment.confidencePct}%).`,
    anomalyExplanation:
      anomalies.length > 0
        ? `Statistical checks flagged: ${anomalies.join(', ')} based on 14-day incident frequency.`
        : 'No statistical repeat-failure or ward-level Z-score anomaly detected in the past 14 days.',
    conflictingEvidenceNote,
    suggestedNextActions: deterministicActions,
    guardrailNotice: GUARDRAIL_NOTICE,
  };

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return deterministicFallback;
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const contextPayload = {
      waterPoint: {
        name: waterPoint.name,
        ward: waterPoint.ward,
        verificationStatus: waterPoint.verificationStatus,
        reportedStatus: waterPoint.reportedStatus,
        sensorStatus: waterPoint.sensorStatus,
        adminVerifiedStatus: waterPoint.adminVerifiedStatus,
        effectiveStatus: waterPoint.effectiveStatus,
        reliabilityScore: assessment.score,
        confidencePct: assessment.confidencePct,
        staleWarning: assessment.staleWarning,
      },
      statisticalAnomalies: anomalies,
      conflictingEvidenceNote,
      recentReports: reports.slice(0, 5).map((r) => ({
        category: r.category,
        description: r.description,
        confidence: r.confidence,
        flags: r.flags,
        createdAt: r.createdAt,
      })),
      activeIncidents: activeIncidents.map((i) => ({
        stage: i.stage,
        severity: i.severity,
        title: i.title,
        reportCount: i.reportCount,
      })),
    };

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Analyze this civic drinking-water point evidence payload and summarize operational status, anomalies, conflicting signals, and next steps:\n${JSON.stringify(contextPayload)}`,
      config: {
        systemInstruction:
          'You are the NEERTRACE INDIA civic water infrastructure analyst. Strictly ground every statement in the provided JSON evidence. Never invent sensor readings, never certify water potability or safety, and never recommend bypassing human verification on critical incidents. Keep responses concise and operational.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            anomalyExplanation: { type: Type.STRING },
            suggestedNextActions: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['summary', 'anomalyExplanation', 'suggestedNextActions'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      summary?: string;
      anomalyExplanation?: string;
      suggestedNextActions?: string[];
    };

    if (parsed.summary && parsed.anomalyExplanation && Array.isArray(parsed.suggestedNextActions)) {
      return {
        engineMode: 'HYBRID_GEMINI_AND_NRIE',
        summary: parsed.summary,
        anomalyExplanation: parsed.anomalyExplanation,
        conflictingEvidenceNote,
        suggestedNextActions: parsed.suggestedNextActions.slice(0, 4),
        guardrailNotice: GUARDRAIL_NOTICE,
      };
    }
  } catch {
    // Graceful fallback to deterministic NRIE summary
  }

  return deterministicFallback;
}
