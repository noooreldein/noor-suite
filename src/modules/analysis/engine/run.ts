/**
 * The run state machine.
 *
 * Ported from the business app's `startAnalysis` / `runNextAgent` / `retryAgent`
 * in `server/fns/madar-fns.js`. What changed, and why:
 *
 *  - In the app each of those was a server function that read the rows, made the
 *    model call and wrote the rows back. Here the state machine is pure: it takes
 *    the runs it is given and returns the runs as they should be. The caller (the
 *    orchestrator, or a test) owns persistence. That is what makes the chain
 *    testable without a database or a provider.
 *  - `busy` is derived (`isRunning`) instead of being returned by the starter, so
 *    a double click is refused by the same rule everywhere.
 *  - The 90% progress ceiling while agents run is kept: the blueprint is the last
 *    10%, so progress never reads 100% before a blueprint exists.
 */
import { AGENTS, AGENT_COUNT } from './agents';
import type { AgentOutput, AnalysisRun, AnalysisState, Confidence } from './types';

export const PROGRESS_AFTER_AGENTS = 90;

const CONFIDENCES: Confidence[] = ['low', 'medium', 'high'];

export function nowIso(): string {
  return new Date().toISOString();
}

/** A fresh chain: nine pending runs, each waiting on the one before it. */
export function initialRuns(projectId: string, makeId: (agentId: string) => string, at = nowIso()): AnalysisRun[] {
  return AGENTS.map((agent) => ({
    id: makeId(agent.id),
    project_id: projectId,
    agent_id: agent.id,
    agent_name: agent.name.en,
    order: agent.order,
    status: 'pending',
    attempts: 0,
    depends_on: agent.order === 1 ? [] : [AGENTS[agent.order - 2].id],
    created_at: at,
  }));
}

export function isRunning(runs: AnalysisRun[]): boolean {
  return runs.some((run) => run.status === 'running');
}

export function completedRuns(runs: AnalysisRun[]): AnalysisRun[] {
  return runs.filter((run) => run.status === 'completed').sort((a, b) => a.order - b.order);
}

export function failedRun(runs: AnalysisRun[]): AnalysisRun | undefined {
  return runs.find((run) => run.status === 'failed');
}

export function allCompleted(runs: AnalysisRun[]): boolean {
  return runs.length === AGENT_COUNT && runs.every((run) => run.status === 'completed');
}

/** The next agent to run: the lowest-ordered pending or queued run. */
export function nextRunnable(runs: AnalysisRun[]): AnalysisRun | undefined {
  return [...runs].sort((a, b) => a.order - b.order).find((run) => run.status === 'pending' || run.status === 'queued');
}

export function progressFor(runs: AnalysisRun[]): number {
  const done = completedRuns(runs).length;
  return Math.round((done / AGENT_COUNT) * PROGRESS_AFTER_AGENTS);
}

export function stateOf(runs: AnalysisRun[]): AnalysisState {
  if (runs.length === 0) return 'idle';
  if (isRunning(runs)) return 'running';
  if (failedRun(runs)) return 'failed';
  if (allCompleted(runs)) return 'complete';
  return 'running';
}

/** Refuse a second pipeline: the app spent credits twice on a double click. */
export function canStart(runs: AnalysisRun[]): boolean {
  return !isRunning(runs);
}

export function markRunning(runs: AnalysisRun[], id: string, at = nowIso()): AnalysisRun[] {
  return runs.map((run) =>
    run.id === id ? { ...run, status: 'running', attempts: (run.attempts || 0) + 1, started_at: at, error: '' } : run,
  );
}

export function markCompleted(runs: AnalysisRun[], id: string, output: AgentOutput, at = nowIso()): AnalysisRun[] {
  return runs.map((run) =>
    run.id === id
      ? { ...run, status: 'completed', summary: output.summary, output: JSON.stringify(output), completed_at: at, error: '' }
      : run,
  );
}

export function markFailed(runs: AnalysisRun[], id: string, error: string, at = nowIso()): AnalysisRun[] {
  return runs.map((run) =>
    run.id === id ? { ...run, status: 'failed', error, completed_at: at } : run,
  );
}

/**
 * Retry from one agent: that agent and everything after it go back to pending,
 * earlier work is kept. The app did the same, and it is the only retry that
 * leaves the chain consistent — a later agent's answer was built on the failed one.
 */
export function retryFrom(runs: AnalysisRun[], agentId: string): AnalysisRun[] {
  const target = runs.find((run) => run.agent_id === agentId);
  if (!target) return runs;
  return runs.map((run) =>
    run.order >= target.order && run.status !== 'completed'
      ? { ...run, status: 'pending', error: '', started_at: undefined, completed_at: undefined }
      : run,
  );
}

/** Cancel: nothing running, everything unfinished goes back to pending. */
export function cancel(runs: AnalysisRun[]): AnalysisRun[] {
  return runs.map((run) =>
    run.status === 'running' || run.status === 'queued' ? { ...run, status: 'pending', error: '' } : run,
  );
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === 'string' ? item : item == null ? '' : String(item))).filter(Boolean);
}

function asConfidence(value: unknown): Confidence {
  return CONFIDENCES.includes(value as Confidence) ? (value as Confidence) : 'low';
}

/**
 * Whatever the model returned, in the shape the rest of the app reads.
 * A string answer (a model that ignored the schema) becomes a summary rather than
 * an exception: the run is still usable and the founder still gets the text.
 */
export function normalizeAgentOutput(raw: unknown): AgentOutput {
  let value: any = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return { summary: value, findings: [], assumptions: [], missing_information: [], recommendations: [] };
    }
  }
  if (!value || typeof value !== 'object') {
    return { summary: '', findings: [], assumptions: [], missing_information: [], recommendations: [] };
  }
  const findings = Array.isArray(value.findings)
    ? value.findings
        .filter((f: any) => f && typeof f === 'object')
        .map((f: any) => ({
          title: String(f.title ?? ''),
          detail: String(f.detail ?? ''),
          confidence: asConfidence(f.confidence),
          basis: String(f.basis ?? ''),
        }))
        .filter((f: any) => f.title || f.detail)
    : [];
  return {
    summary: String(value.summary ?? ''),
    findings,
    assumptions: asStringArray(value.assumptions),
    missing_information: asStringArray(value.missing_information),
    recommendations: asStringArray(value.recommendations),
  };
}

/** Parses a stored run's output, for the UI and for the blueprint editor. */
export function parseStoredOutput(run: AnalysisRun): AgentOutput | null {
  if (!run.output) return null;
  try {
    return normalizeAgentOutput(JSON.parse(run.output));
  } catch {
    return normalizeAgentOutput(run.output);
  }
}
