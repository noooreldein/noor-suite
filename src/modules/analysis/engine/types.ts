/**
 * The analysis engine's data contracts.
 *
 * These types are the port's boundary: the Suite's own tables (ns_analysis_runs,
 * ns_blueprints) store exactly these shapes, the orchestrator only reads and
 * writes them, and the UI renders them. Nothing here knows about a model
 * provider or a transport.
 */

export type AgentRunStatus = 'pending' | 'queued' | 'running' | 'completed' | 'failed';

export type AnalysisState = 'idle' | 'running' | 'failed' | 'complete';

export type Confidence = 'low' | 'medium' | 'high';

export interface AgentFinding {
  title: string;
  detail: string;
  confidence: Confidence;
  /** What the finding rests on: the brief, an assumption, or general knowledge. */
  basis: string;
}

/** One specialist's answer, after normalisation. */
export interface AgentOutput {
  summary: string;
  findings: AgentFinding[];
  assumptions: string[];
  missing_information: string[];
  recommendations: string[];
}

export interface AnalysisRun {
  id: string;
  project_id: string;
  agent_id: string;
  agent_name: string;
  /** 1-based position in the chain; the QA agent is last. */
  order: number;
  status: AgentRunStatus;
  attempts: number;
  /** Agent ids this run waits for. Only the previous agent, so the chain is linear. */
  depends_on: string[];
  summary?: string;
  /** The normalised AgentOutput, JSON-encoded, as stored. */
  output?: string;
  error?: string;
  started_at?: string;
  completed_at?: string;
  created_at?: string;
}

export interface BlueprintSection {
  key: string;
  title: string;
  body: string;
  bullets: string[];
}

export interface FinancialScenario {
  label: string;
  amount: number;
  note: string;
}

export interface RoadmapPhase {
  phase: string;
  timeframe: string;
  focus: string;
  deliverables: string;
}

export interface RecommendedService {
  service_key: string;
  reason: string;
}

export interface BlueprintSource {
  label: string;
  note: string;
}

export type BlueprintStatus = 'draft' | 'in_review' | 'approved' | 'rejected' | 'changes_requested';

export interface Blueprint {
  id: string;
  project_id: string;
  title: string;
  language: 'ar' | 'en';
  version: number;
  status: BlueprintStatus;
  executive_summary: string;
  confidence: Confidence;
  limitations: string;
  assumptions: string[];
  sections: BlueprintSection[];
  financial_scenarios: FinancialScenario[];
  roadmap: RoadmapPhase[];
  recommended_services: RecommendedService[];
  sources: BlueprintSource[];
  /** Who reviewed it and what they said, once a person has decided. */
  reviewed_by?: string;
  reviewed_at?: string;
  review_note?: string;
  created_at?: string;
}

/** The project fields the engine reads. The Suite's client-project row supplies them. */
export interface AnalysisProject {
  id: string;
  name: string;
  idea?: string | null;
  industry?: string | null;
  audience?: string | null;
  market?: string | null;
  objectives?: string | null;
  stage?: string | null;
  organization_type?: string | null;
  budget?: number | null;
  currency?: string | null;
  website?: string | null;
  brand_status?: string | null;
  social_links?: string[] | null;
  services_requested?: string[] | null;
  notes?: string | null;
  language?: string | null;
}

export interface AnalysisEvent {
  type:
    | 'analysis_started'
    | 'agent_started'
    | 'agent_completed'
    | 'agent_failed'
    | 'analysis_failed'
    | 'blueprint_ready'
    | 'blueprint_reviewed';
  message: string;
  actor: string;
  actor_name: string;
  meta?: Record<string, unknown>;
}
