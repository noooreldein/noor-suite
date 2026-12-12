/**
 * The chain runner.
 *
 * Ported from the business app's `runNextAgent`: one agent at a time, in order,
 * each one seeing the completed outputs before it, stopping at the first failure.
 * What changed:
 *
 *  - It is transport-free. The caller passes a `ModelProvider` and callbacks for
 *    persistence, so the same code runs in the page, in a test, and (if a future
 *    deploy wants it) in a worker. The app called it from a server function that
 *    wrote the rows itself.
 *  - `runOneStep` and `runAnalysis` are the same loop: the step version lets the
 *    page show progress agent by agent and survive a reload, the whole version is
 *    what the test drives.
 *  - The QA agent is not special-cased into the blueprint: the blueprint editor
 *    reads all nine outputs including QA's review, which is what the app did.
 */
import { AGENTS, AGENT_COUNT, agentById } from './agents';
import { AGENT_OUTPUT_SCHEMA, buildAgentPrompt, buildBlueprintPrompt } from './prompts';
import {
  allCompleted,
  completedRuns,
  markCompleted,
  markFailed,
  markRunning,
  nextRunnable,
  normalizeAgentOutput,
  progressFor,
  PROGRESS_AFTER_AGENTS,
} from './run';
import { assembleBlueprint } from './blueprint';
import type { AnalysisEvent, AnalysisProject, AnalysisRun, Blueprint } from './types';
import type { ModelProvider } from '../providers';

export interface OrchestratorDeps {
  project: AnalysisProject;
  runs: AnalysisRun[];
  provider: ModelProvider;
  /** Service catalogue keys the blueprint may recommend from. */
  allowedServiceKeys?: string[];
  /** Persist the runs after every change. */
  onRuns: (runs: AnalysisRun[]) => void | Promise<void>;
  /** Persist a project patch (status, progress). */
  onProject?: (patch: { status?: string; progress?: number }) => void | Promise<void>;
  /** Append one event to the workspace activity trail. */
  onEvent?: (event: AnalysisEvent) => void | Promise<void>;
  /** Persist a finished blueprint. */
  onBlueprint?: (blueprint: Blueprint) => void | Promise<void>;
  /** Mint a blueprint id. */
  makeId: (prefix: string) => string;
  /** Stop between agents (the page passes a ref that a cancel button flips). */
  shouldStop?: () => boolean;
  /** Where to write the blueprint's service keys from when none are passed. */
  now?: () => string;
}

export interface StepResult {
  runs: AnalysisRun[];
  done: boolean;
  failedAgent?: string;
  error?: string;
}

/** Runs exactly one agent. Returns the runs as they are afterwards. */
export async function runOneStep(deps: OrchestratorDeps): Promise<StepResult> {
  const next = nextRunnable(deps.runs);
  if (!next) {
    return { runs: deps.runs, done: allCompleted(deps.runs), failedAgent: deps.runs.find((r) => r.status === 'failed')?.agent_id };
  }
  const agent = agentById(next.agent_id);
  if (!agent) {
    const runs = markFailed(deps.runs, next.id, `وكيل غير معروف: ${next.agent_id}`);
    await deps.onRuns(runs);
    return { runs, done: false, failedAgent: next.agent_id, error: 'وكيل غير معروف' };
  }

  let runs = markRunning(deps.runs, next.id, deps.now?.());
  await deps.onRuns(runs);
  await deps.onEvent?.({
    type: 'agent_started',
    message: `بدأ ${agent.name.ar}`,
    actor: `agent:${agent.id}`,
    actor_name: agent.name.ar,
  });

  const previous = completedRuns(runs)
    .filter((run) => run.order < next.order)
    .map((run) => ({ agent_name: run.agent_name, output: run.output }));

  try {
    const prompt = buildAgentPrompt({ agentId: agent.id, project: deps.project, previousRuns: previous });
    const result = await deps.provider.complete({
      system: 'MADAR specialist agent. Answer with one JSON object only.',
      user: prompt,
      schema: AGENT_OUTPUT_SCHEMA,
    });
    const output = normalizeAgentOutput(result.json);
    runs = markCompleted(runs, next.id, output, deps.now?.());
    await deps.onRuns(runs);
    await deps.onProject?.({ status: 'analyzing', progress: progressFor(runs) });
    await deps.onEvent?.({
      type: 'agent_completed',
      message: `اكتمل ${agent.name.ar}`,
      actor: `agent:${agent.id}`,
      actor_name: agent.name.ar,
      meta: { summary: output.summary },
    });
    return { runs, done: !nextRunnable(runs) && allCompleted(runs) };
  } catch (error: any) {
    const message = error?.message ? String(error.message).slice(0, 500) : 'تعذّر تشغيل الوكيل';
    runs = markFailed(runs, next.id, message, deps.now?.());
    await deps.onRuns(runs);
    await deps.onProject?.({ status: 'needs_input' });
    await deps.onEvent?.({
      type: 'agent_failed',
      message: `تعذّر إكمال ${agent.name.ar}`,
      actor: `agent:${agent.id}`,
      actor_name: agent.name.ar,
      meta: { error: message },
    });
    return { runs, done: false, failedAgent: agent.id, error: message };
  }
}

/** The whole chain, then the blueprint. */
export async function runAnalysis(deps: OrchestratorDeps): Promise<{ runs: AnalysisRun[]; blueprint?: Blueprint; error?: string }> {
  let runs = deps.runs;
  let step: StepResult = { runs, done: false };
  for (let guard = 0; guard < AGENT_COUNT + 2; guard++) {
    if (deps.shouldStop?.()) break;
    step = await runOneStep({ ...deps, runs });
    runs = step.runs;
    if (step.error) return { runs, error: step.error };
    if (step.done) break;
    if (!nextRunnable(runs)) break;
  }
  if (step.error) return { runs, error: step.error };
  if (!allCompleted(runs)) return { runs };
  const blueprint = await generateBlueprint({ ...deps, runs });
  return { runs, blueprint };
}

/**
 * The blueprint, from the nine completed runs. Refuses before the chain is done:
 * a blueprint assembled from five agents would read as a finished report.
 */
export async function generateBlueprint(deps: OrchestratorDeps): Promise<Blueprint> {
  if (!allCompleted(deps.runs)) {
    throw new Error(`التحليل غير مكتمل: ${completedRuns(deps.runs).length} من ${AGENT_COUNT}`);
  }
  const previous = completedRuns(deps.runs).map((run) => ({ agent_name: run.agent_name, output: run.output }));
  const prompt = buildBlueprintPrompt({
    project: deps.project,
    runs: previous,
    services: (deps.allowedServiceKeys || []).map((key) => ({ key })),
  });
  const result = await deps.provider.complete({
    system: 'MADAR report editor. Answer with one JSON object only.',
    user: prompt,
    schema: (await import('./prompts')).BLUEPRINT_SCHEMA,
  });
  const blueprint = assembleBlueprint({
    id: deps.makeId('bp'),
    project: deps.project,
    runs: deps.runs,
    raw: result.json,
    allowedServiceKeys: deps.allowedServiceKeys,
    now: deps.now?.(),
  });
  await deps.onBlueprint?.(blueprint);
  await deps.onProject?.({ status: 'completed', progress: 100 });
  await deps.onEvent?.({
    type: 'blueprint_ready',
    message: 'تم إعداد مخطط الأعمال وإرساله للمراجعة',
    actor: 'system',
    actor_name: 'MADAR',
  });
  return blueprint;
}

/** Every agent the chain will run, in order, for a "what will happen" list. */
export function plannedAgents(): { id: string; name: string; order: number }[] {
  return AGENTS.map((agent) => ({ id: agent.id, name: agent.name.ar, order: agent.order }));
}

export { PROGRESS_AFTER_AGENTS };
