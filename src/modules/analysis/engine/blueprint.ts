/**
 * Blueprint assembly and review.
 *
 * Ported from `generateBlueprint` / `reviewBlueprint` in the business app. What
 * changed:
 *  - The model's answer is not trusted to be complete. The fifteen sections are
 *    rebuilt in the declared order from whatever came back; a section the model
 *    skipped is kept and marked as not covered, instead of vanishing from the
 *    report the client reads. In the app a missing section simply disappeared.
 *  - `recommended_services` is filtered against the keys the caller passed, so a
 *    hallucinated service key cannot reach the client's quotation.
 *  - The review step was platform-staff-only in the app (user.role === 'admin'),
 *    because a team there reviewed client reports. The Suite has no platform
 *    operator, so the equivalent is the company's owner or manager. That is a
 *    deliberate change, not an oversight: see PORT-SPEC.md.
 */
import { BLUEPRINT_SECTION_KEYS, BLUEPRINT_SECTION_TITLES } from './prompts';
import type {
  AnalysisProject,
  AnalysisRun,
  Blueprint,
  BlueprintSection,
  BlueprintStatus,
  Confidence,
  FinancialScenario,
  RecommendedService,
  RoadmapPhase,
} from './types';
import type { Role } from '../../../lib/permissions';
import { nowIso } from './run';

const CONFIDENCES: Confidence[] = ['low', 'medium', 'high'];

export function canReviewBlueprint(role: Role | null): boolean {
  // A guest/local workspace has no roles and is its own owner.
  if (!role) return true;
  return role === 'owner' || role === 'manager';
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (item == null ? '' : String(item))).filter(Boolean);
}

function asNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The fifteen sections, in order, with the model's text where it gave any.
 * A key the model invented is dropped; a key it skipped is filled with an
 * explicit "not covered" line so the gap is visible to the reader.
 */
export function assembleSections(raw: unknown, lang: 'ar' | 'en'): BlueprintSection[] {
  const given = Array.isArray(raw) ? raw : [];
  const byKey = new Map<string, any>();
  for (const section of given) {
    if (section && typeof section === 'object' && typeof section.key === 'string') byKey.set(section.key, section);
  }
  const empty = lang === 'ar' ? 'لم يغطِّ هذا القسم في هذه النسخة من التحليل.' : 'This section was not covered in this analysis.';
  return BLUEPRINT_SECTION_KEYS.map((key) => {
    const section = byKey.get(key);
    const title = (section?.title && String(section.title)) || BLUEPRINT_SECTION_TITLES[key][lang];
    const body = section?.body ? String(section.body) : empty;
    return { key, title, body, bullets: asStringArray(section?.bullets) };
  });
}

export interface AssembleBlueprintArgs {
  id: string;
  project: AnalysisProject;
  runs: AnalysisRun[];
  /** The model's answer, or {} when there is none. */
  raw: any;
  /** The service catalogue the blueprint may recommend from. */
  allowedServiceKeys?: string[];
  now?: string;
}

export function assembleBlueprint(args: AssembleBlueprintArgs): Blueprint {
  const { id, project, raw, allowedServiceKeys = [], now = nowIso() } = args;
  const lang: 'ar' | 'en' = project.language === 'en' ? 'en' : 'ar';
  const value = raw && typeof raw === 'object' ? raw : {};
  const allowed = new Set(allowedServiceKeys);
  const recommended: RecommendedService[] = Array.isArray(value.recommended_services)
    ? value.recommended_services
        .filter((s: any) => s && typeof s === 'object' && typeof s.service_key === 'string')
        .filter((s: any) => (allowed.size === 0 ? true : allowed.has(s.service_key)))
        .map((s: any) => ({ service_key: s.service_key, reason: String(s.reason ?? '') }))
    : [];
  const scenarios: FinancialScenario[] = Array.isArray(value.financial_scenarios)
    ? value.financial_scenarios
        .filter((s: any) => s && typeof s === 'object')
        .map((s: any) => ({ label: String(s.label ?? ''), amount: asNumber(s.amount), note: String(s.note ?? '') }))
    : [];
  const roadmap: RoadmapPhase[] = Array.isArray(value.roadmap)
    ? value.roadmap
        .filter((p: any) => p && typeof p === 'object')
        .map((p: any) => ({
          phase: String(p.phase ?? ''),
          timeframe: String(p.timeframe ?? ''),
          focus: String(p.focus ?? ''),
          deliverables: String(p.deliverables ?? ''),
        }))
    : [];
  const sources = Array.isArray(value.sources)
    ? value.sources
        .filter((s: any) => s && typeof s === 'object')
        .map((s: any) => ({ label: String(s.label ?? ''), note: String(s.note ?? '') }))
    : [];

  return {
    id,
    project_id: project.id,
    title: String(value.title || `${project.name} — Business Blueprint`),
    language: lang,
    version: 1,
    status: 'in_review',
    executive_summary: String(value.executive_summary ?? ''),
    confidence: CONFIDENCES.includes(value.confidence) ? value.confidence : 'medium',
    limitations: String(value.limitations ?? ''),
    assumptions: asStringArray(value.assumptions),
    sections: assembleSections(value.sections, lang),
    financial_scenarios: scenarios,
    roadmap,
    recommended_services: recommended,
    sources,
    created_at: now,
  };
}

export type ReviewDecision = 'approve' | 'reject' | 'changes';

const REVIEW_STATUS: Record<ReviewDecision, BlueprintStatus> = {
  approve: 'approved',
  reject: 'rejected',
  changes: 'changes_requested',
};

/** The decision a person makes on a finished blueprint. */
export function applyReview(
  blueprint: Blueprint,
  decision: ReviewDecision,
  reviewer: string,
  note = '',
  at = nowIso(),
): Blueprint {
  return {
    ...blueprint,
    status: REVIEW_STATUS[decision],
    reviewed_by: reviewer,
    reviewed_at: at,
    review_note: note,
  };
}

/** A new version keeps the report and its history honest when a change is asked for. */
export function nextVersion(blueprint: Blueprint): number {
  return (blueprint.version || 1) + 1;
}
