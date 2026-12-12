import { describe, expect, it, vi } from 'vitest';
import { AGENT_COUNT, AGENTS } from './agents';
import { BLUEPRINT_SECTION_KEYS, AGENT_OUTPUT_SCHEMA, BLUEPRINT_SCHEMA } from './prompts';
import {
  allCompleted,
  canStart,
  initialRuns,
  markCompleted,
  markFailed,
  markRunning,
  nextRunnable,
  normalizeAgentOutput,
  progressFor,
  retryFrom,
  stateOf,
} from './run';
import { applyReview, assembleBlueprint, assembleSections, canReviewBlueprint } from './blueprint';
import { runAnalysis, runOneStep, generateBlueprint } from './orchestrator';
import { createProvider, stubFromSchema, providerKind } from '../providers';
import type { AnalysisProject, AnalysisRun, Blueprint } from './types';

const project: AnalysisProject = {
  id: 'p1',
  name: 'متجر النور',
  idea: 'متجر أجهزة منزلية بالتقسيط',
  industry: 'commerce',
  audience: 'أسر في المنصورة',
  market: 'مصر',
  objectives: 'مضاعفة المبيعات',
  stage: 'idea',
  budget: 250000,
  currency: 'EGP',
  language: 'ar',
};

let n = 0;
const makeId = (prefix: string) => `${prefix}_${++n}`;

const fakeOutput = { summary: 'ملخص', findings: [], assumptions: [], missing_information: [], recommendations: [] };

describe('the chain', () => {
  it('starts nine pending runs wired in order', () => {
    const runs = initialRuns('p1', makeId, 'now');
    expect(runs).toHaveLength(AGENT_COUNT);
    expect(runs.map((r) => r.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(runs[0].depends_on).toEqual([]);
    expect(runs[1].depends_on).toEqual(['business_analyst']);
    expect(runs.every((r) => r.status === 'pending')).toBe(true);
    expect(runs[8].agent_id).toBe('qa_agent');
  });

  it('runs in order and refuses a second pipeline while one is running', () => {
    let runs = initialRuns('p1', makeId);
    expect(nextRunnable(runs)?.agent_id).toBe('business_analyst');
    runs = markRunning(runs, runs[0].id);
    expect(canStart(runs)).toBe(false);
    expect(stateOf(runs)).toBe('running');
    runs = markCompleted(runs, runs[0].id, fakeOutput);
    expect(canStart(runs)).toBe(true);
    expect(nextRunnable(runs)?.agent_id).toBe('market_research');
  });

  it('counts progress against the agents, leaving the last tenth to the blueprint', () => {
    let runs = initialRuns('p1', makeId);
    expect(progressFor(runs)).toBe(0);
    runs = markCompleted(runs, runs[0].id, fakeOutput);
    expect(progressFor(runs)).toBe(10);
    expect(allCompleted(runs)).toBe(false);
  });

  it('retries from the failed agent and keeps earlier work', () => {
    let runs = initialRuns('p1', makeId);
    runs = markCompleted(runs, runs[0].id, fakeOutput);
    runs = markCompleted(runs, runs[1].id, fakeOutput);
    runs = markFailed(runs, runs[2].id, 'boom');
    expect(stateOf(runs)).toBe('failed');
    const after = retryFrom(runs, 'financial_analyst');
    expect(after[0].status).toBe('completed');
    expect(after[1].status).toBe('completed');
    expect(after[2].status).toBe('pending');
    expect(after[2].error).toBe('');
    expect(nextRunnable(after)?.agent_id).toBe('financial_analyst');
  });

  it('turns whatever the model said into the contract', () => {
    expect(normalizeAgentOutput('{"summary":"s"}').summary).toBe('s');
    expect(normalizeAgentOutput('plain text').summary).toBe('plain text');
    expect(normalizeAgentOutput(null).findings).toEqual([]);
    const messy = normalizeAgentOutput({ summary: 1, findings: [{ title: 't', confidence: 'huge' }, 'x'], assumptions: 'no' });
    expect(messy.summary).toBe('1');
    expect(messy.findings).toHaveLength(1);
    expect(messy.findings[0].confidence).toBe('low');
    expect(messy.assumptions).toEqual([]);
  });
});

describe('the blueprint', () => {
  it('keeps the fifteen sections in order even when the model skips and shuffles', () => {
    const sections = assembleSections(
      [
        { key: 'risk_assessment', title: 'Risks', body: 'b', bullets: ['x'] },
        { key: 'made_up_key', title: 'nope', body: 'nope', bullets: [] },
        { key: 'executive_summary', title: 'Summary', body: 'a', bullets: [] },
      ],
      'ar',
    );
    expect(sections.map((s) => s.key)).toEqual([...BLUEPRINT_SECTION_KEYS]);
    expect(sections[0].body).toBe('a');
    expect(sections[11].body).toBe('b');
    expect(sections.find((s) => s.key === 'market_research')?.body).toContain('لم يغط');
    expect(sections.some((s) => s.key === 'made_up_key')).toBe(false);
  });

  it('drops a recommended service the catalogue does not have', () => {
    const bp = assembleBlueprint({
      id: 'bp1',
      project,
      runs: [],
      raw: { recommended_services: [{ service_key: 'real', reason: 'r' }, { service_key: 'invented', reason: 'r' }] },
      allowedServiceKeys: ['real'],
    });
    expect(bp.recommended_services).toEqual([{ service_key: 'real', reason: 'r' }]);
    expect(bp.status).toBe('in_review');
    expect(bp.language).toBe('ar');
  });

  it('records a review and only lets an owner or manager give one', () => {
    const bp = assembleBlueprint({ id: 'bp1', project, runs: [], raw: {} });
    const reviewed = applyReview(bp, 'approve', 'نور', 'ممتاز', 'now');
    expect(reviewed.status).toBe('approved');
    expect(reviewed.reviewed_by).toBe('نور');
    expect(reviewed.reviewed_at).toBe('now');
    expect(canReviewBlueprint('owner')).toBe(true);
    expect(canReviewBlueprint('manager')).toBe(true);
    expect(canReviewBlueprint('cashier')).toBe(false);
    expect(canReviewBlueprint('accountant')).toBe(false);
  });
});

describe('the orchestrator', () => {
  const deps = (runs: AnalysisRun[], provider: any) => {
    const events: string[] = [];
    const progress: number[] = [];
    let saved: Blueprint | undefined;
    return {
      deps: {
        project,
        runs,
        provider,
        allowedServiceKeys: ['svc_a'],
        onRuns: () => {},
        onProject: (p: any) => { if (typeof p.progress === 'number') progress.push(p.progress); },
        onEvent: (e: any) => { events.push(e.type); },
        onBlueprint: (bp: Blueprint) => { saved = bp; },
        makeId,
      },
      events,
      progress,
      blueprint: () => saved,
    };
  };

  it('walks all nine agents and then writes a blueprint', async () => {
    const runs = initialRuns('p1', makeId);
    const h = deps(runs, createProvider({ kind: 'local' }));
    const result = await runAnalysis(h.deps);
    expect(result.error).toBeUndefined();
    expect(result.runs.filter((r) => r.status === 'completed')).toHaveLength(AGENT_COUNT);
    expect(result.blueprint?.sections).toHaveLength(BLUEPRINT_SECTION_KEYS.length);
    expect(h.progress[h.progress.length - 1]).toBe(100);
    expect(h.events).toContain('blueprint_ready');
  });

  it('stops at the first failure and writes no blueprint', async () => {
    const runs = initialRuns('p1', makeId);
    const provider = {
      id: 'boom',
      label: 'boom',
      stub: false,
      complete: vi.fn().mockRejectedValue(new Error('المزوّد رفض الطلب')),
    };
    const h = deps(runs, provider);
    const result = await runAnalysis(h.deps);
    expect(result.error).toContain('رفض');
    expect(result.runs[0].status).toBe('failed');
    expect(result.runs[1].status).toBe('pending');
    expect(h.blueprint()).toBeUndefined();
    expect(h.events).toContain('agent_failed');
  });

  it('refuses a blueprint before the chain is finished', async () => {
    const runs = initialRuns('p1', makeId);
    const h = deps(runs, createProvider({ kind: 'local' }));
    await expect(generateBlueprint(h.deps)).rejects.toThrow(/غير مكتمل/);
  });

  it('runs one agent per call so a page can show progress', async () => {
    const runs = initialRuns('p1', makeId);
    const h = deps(runs, createProvider({ kind: 'local' }));
    const first = await runOneStep(h.deps);
    expect(first.runs[0].status).toBe('completed');
    expect(first.runs[1].status).toBe('pending');
    expect(first.done).toBe(false);
  });
});

describe('the provider boundary', () => {
  it('fails closed: anything that is not "remote" runs local', () => {
    expect(providerKind('remote')).toBe('remote');
    expect(providerKind('REMOTE')).toBe('local');
    expect(providerKind(undefined)).toBe('local');
    const p = createProvider({ kind: providerKind('nonsense') });
    expect(p.stub).toBe(true);
  });

  it('fills a schema-shaped stub with a visible marker', () => {
    const stub = stubFromSchema(AGENT_OUTPUT_SCHEMA, 'EMPTY');
    expect(stub.summary).toBe('EMPTY');
    expect(stub.findings).toEqual([]);
    expect(stub._stub).toBe(true);
  });

  it('posts to our own endpoint with the session token, never a key', async () => {
    const calls: any[] = [];
    const fetchMock = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return { ok: true, json: async () => ({ json: { title: 'x' }, raw: '{}', provider: 'test' }) } as any;
    });
    vi.stubGlobal('fetch', fetchMock);
    const p = createProvider({ kind: 'remote', endpoint: '/ai', getToken: () => 'session-token', orgId: 'org_x' });
    const out = await p.complete({ system: 's', user: 'u', schema: BLUEPRINT_SCHEMA });
    expect(out.json).toEqual({ title: 'x' });
    expect(calls[0].url).toBe('/ai/complete');
    expect(calls[0].init.headers.authorization).toBe('Bearer session-token');
    expect(calls[0].init.headers['x-org-id']).toBe('org_x');
    expect(JSON.parse(calls[0].init.body).org_id).toBe('org_x');
    const body = calls[0].init.body;
    expect(body).not.toMatch(/api[_-]?key/i);
    expect(body).not.toMatch(/sk-/);
    vi.unstubAllGlobals();
  });

  it('reports a refused call instead of pretending it worked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, text: async () => 'no provider' }) as any));
    const p = createProvider({ kind: 'remote', endpoint: '/ai' });
    await expect(p.complete({ system: 's', user: 'u' })).rejects.toThrow(/503/);
    vi.unstubAllGlobals();
  });
});

describe('the prompts', () => {
  it('covers every agent and the fifteen sections', () => {
    expect(AGENTS).toHaveLength(9);
    expect(BLUEPRINT_SECTION_KEYS).toHaveLength(15);
    expect(AGENT_OUTPUT_SCHEMA.required).toEqual(['summary', 'findings', 'assumptions', 'missing_information', 'recommendations']);
    expect(BLUEPRINT_SCHEMA.required).toContain('sections');
  });
});
