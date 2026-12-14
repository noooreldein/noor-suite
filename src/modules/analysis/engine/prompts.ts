/**
 * Instructions, JSON contracts and prompt builders.
 *
 * Copied from the business app's `server/fns/agent-prompts.server.js`, which was
 * server-only there. Nothing in here is secret: it is the product's method, and
 * it is what the tests pin. What changed:
 *  - typed against the engine's contracts instead of untyped objects;
 *  - the two schemas are exported as plain JSON Schema, because they travel over
 *    the wire to whichever provider is configured and a provider that supports
 *    structured output needs the schema, not a description of it;
 *  - the "previous specialists" window and the blueprint window are named
 *    constants here rather than magic numbers inside the builder.
 */
import type { AgentOutput, AnalysisProject, BlueprintSection, FinancialScenario, RecommendedService, RoadmapPhase } from './types';
import type { AgentId } from './agents';

/** How much of an earlier agent's output a later agent sees. */
export const PREVIOUS_OUTPUT_CHARS = 2200;
/** How much of each agent's output the blueprint editor sees. */
export const BLUEPRINT_OUTPUT_CHARS = 2600;

export const AGENT_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Two to four sentences a founder can read and understand.' },
    findings: {
      type: 'array',
      description: 'Four to eight concrete findings.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: { type: 'string' },
          confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
          basis: {
            type: 'string',
            description: 'What this is based on: the customer brief, a stated assumption, or general industry knowledge.',
          },
        },
        required: ['title', 'detail', 'confidence', 'basis'],
      },
    },
    assumptions: { type: 'array', items: { type: 'string' } },
    missing_information: { type: 'array', items: { type: 'string' } },
    recommendations: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'findings', 'assumptions', 'missing_information', 'recommendations'],
};

const BASE_RULES = `
You are one specialist agent inside MADAR, a business transformation platform used across the Arab region.
Hard rules:
- Work only from the project brief and the previous specialists' outputs given to you. You have no live web access.
- Never invent statistics, market sizes, competitor names, prices or citations. If a figure is not in the input, describe it as an assumption or say the information is missing.
- Label each finding's basis honestly: "brief", "assumption", or "general knowledge".
- Be specific and practical, not promotional. No marketing filler.
- Keep the whole response focused; the reader is a founder making a decision.
`;

export const AGENT_INSTRUCTIONS: Record<AgentId, string> = {
  business_analyst: `${BASE_RULES}
You are Agent 01, the Business Analyst. Understand the submitted idea: the core problem, the proposed solution, the functional requirements, the information that is missing, and a realistic project scope. Produce a structured project brief in your output.`,
  market_research: `${BASE_RULES}
You are Agent 02, the Market Research Agent. Describe the relevant market segments, the target audiences, the competitive landscape (describe competitor types rather than naming companies you cannot verify), market opportunities, industry trends, and the questions that need real research. Clearly separate what is known from the brief and what must be validated.`,
  financial_analyst: `${BASE_RULES}
You are Agent 03, the Financial Analyst. Identify cost categories, build explicit financial assumptions, sketch conservative and optimistic revenue scenarios only where the brief supports them, analyse likely expenses, describe break-even logic, and highlight financial risks. Never promise revenue.`,
  business_architect: `${BASE_RULES}
You are Agent 04, the Business Architect. Design the business model, the operating processes, the operational requirements, the departments and responsibilities, and the customer journey. Consolidate the earlier specialists' work into one coherent business model.`,
  workflow_engineer: `${BASE_RULES}
You are Agent 05, the Workflow Engineer. Design the operational workflows the business needs, name the automation opportunities, describe triggers, actions and decisions, map dependencies between steps, and recommend workflow improvements. Prefer a small number of clear, sequential workflows over an exhaustive list.`,
  technical_architect: `${BASE_RULES}
You are Agent 06, the Technical Architect. Define the technical requirements, recommend a suitable technology approach, outline the application architecture, list required integrations, define data requirements, and analyse scalability and security considerations. Keep recommendations proportionate to the business size.`,
  marketing_strategist: `${BASE_RULES}
You are Agent 07, the Marketing Strategist. Recommend brand positioning, define the messaging for each target customer, design the marketing strategy, recommend digital channels with the reason for each, define website and social media requirements, and prepare a phased marketing roadmap.`,
  risk_analyst: `${BASE_RULES}
You are Agent 08, the Risk Analyst. Identify operational, financial, technical and market risks. For each, give a likelihood and impact judgement, and a mitigation recommendation. Clearly separate confirmed risks from hypothetical scenarios.`,
  qa_agent: `${BASE_RULES}
You are Agent 09, the Quality Assurance Agent. Review all previous specialists' outputs. Identify contradictions between them, missing sections, unsupported conclusions and internal inconsistencies. Do not silently repair anything and do not invent evidence: report what is weak, what conflicts, and what must be corrected before the blueprint is delivered.`,
};

/** The project brief as the agents read it. Empty fields are left out, not sent as blanks. */
export function buildBrief(project: AnalysisProject, lang: 'ar' | 'en' = 'ar'): string {
  const ar = lang === 'ar';
  const line = (labelEn: string, labelAr: string, value: unknown) => {
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return '';
    return `${ar ? labelAr : labelEn}: ${Array.isArray(value) ? value.join(', ') : String(value)}`;
  };
  return [
    line('Project name', 'اسم المشروع', project.name),
    line('Business idea', 'فكرة المشروع', project.idea),
    line('Industry', 'القطاع', project.industry),
    line('Target audience', 'الجمهور المستهدف', project.audience),
    line('Geographic market', 'السوق الجغرافي', project.market),
    line('Business objectives', 'أهداف العمل', project.objectives),
    line('Current stage', 'المرحلة الحالية', project.stage),
    line('Organisation type', 'نوع الجهة', project.organization_type),
    line('Available budget', 'الميزانية المتاحة', project.budget ? `${project.budget} ${project.currency || 'EGP'}` : ''),
    line('Existing website', 'الموقع الحالي', project.website),
    line('Existing brand', 'الهوية الحالية', project.brand_status),
    line('Existing social accounts', 'حسابات التواصل الحالية', project.social_links),
    line('Services of interest', 'الخدمات المطلوبة', project.services_requested),
    line('Additional requirements', 'متطلبات إضافية', project.notes),
  ]
    .filter(Boolean)
    .join('\n');
}

export interface PreviousRun {
  agent_name: string;
  output?: string | null;
}

export function buildAgentPrompt(args: { agentId: AgentId; project: AnalysisProject; previousRuns: PreviousRun[] }): string {
  const { agentId, project, previousRuns } = args;
  const ar = project.language === 'ar';
  const previous = previousRuns
    .map((run) => `### ${run.agent_name}\n${(run.output || '').slice(0, PREVIOUS_OUTPUT_CHARS)}`)
    .join('\n\n');

  return `${AGENT_INSTRUCTIONS[agentId]}

Write every human-readable value in ${ar ? 'Arabic (Modern Standard Arabic, professional business register)' : 'English'}.
Return only the JSON object described by the schema.

## Project brief
${buildBrief(project, ar ? 'ar' : 'en')}

## Previous specialists' outputs
${previous || '(none — you are the first specialist)'}
`;
}

export const BLUEPRINT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    executive_summary: { type: 'string' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    limitations: { type: 'string' },
    assumptions: { type: 'array', items: { type: 'string' } },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        properties: { label: { type: 'string' }, note: { type: 'string' } },
        required: ['label', 'note'],
      },
    },
    sections: {
      type: 'array',
      description: 'Exactly the fifteen sections, in the given order, using the given keys.',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          title: { type: 'string' },
          body: { type: 'string', description: 'Two to four short paragraphs.' },
          bullets: { type: 'array', items: { type: 'string' } },
        },
        required: ['key', 'title', 'body', 'bullets'],
      },
    },
    financial_scenarios: {
      type: 'array',
      items: {
        type: 'object',
        properties: { label: { type: 'string' }, amount: { type: 'number' }, note: { type: 'string' } },
        required: ['label', 'amount', 'note'],
      },
    },
    roadmap: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          phase: { type: 'string' },
          timeframe: { type: 'string' },
          focus: { type: 'string' },
          deliverables: { type: 'string' },
        },
        required: ['phase', 'timeframe', 'focus', 'deliverables'],
      },
    },
    recommended_services: {
      type: 'array',
      items: {
        type: 'object',
        properties: { service_key: { type: 'string' }, reason: { type: 'string' } },
        required: ['service_key', 'reason'],
      },
    },
  },
  required: [
    'title',
    'executive_summary',
    'confidence',
    'limitations',
    'assumptions',
    'sources',
    'sections',
    'financial_scenarios',
    'roadmap',
    'recommended_services',
  ],
};

/** The fifteen sections, in order. The blueprint page and the tests both read this. */
export const BLUEPRINT_SECTION_KEYS = [
  'executive_summary',
  'problem_solution',
  'idea_analysis',
  'market_research',
  'target_audience',
  'competitor_analysis',
  'business_model',
  'operational_structure',
  'technical_architecture',
  'financial_analysis',
  'marketing_strategy',
  'risk_assessment',
  'required_services',
  'roadmap',
  'recommendations',
] as const;

export type BlueprintSectionKey = (typeof BLUEPRINT_SECTION_KEYS)[number];

export const BLUEPRINT_SECTION_TITLES: Record<BlueprintSectionKey, { ar: string; en: string }> = {
  executive_summary: { ar: 'الملخص التنفيذي', en: 'Executive summary' },
  problem_solution: { ar: 'المشكلة والحل', en: 'Problem and solution' },
  idea_analysis: { ar: 'تحليل الفكرة', en: 'Idea analysis' },
  market_research: { ar: 'بحث السوق', en: 'Market research' },
  target_audience: { ar: 'الجمهور المستهدف', en: 'Target audience' },
  competitor_analysis: { ar: 'تحليل المنافسين', en: 'Competitor analysis' },
  business_model: { ar: 'نموذج العمل', en: 'Business model' },
  operational_structure: { ar: 'الهيكل التشغيلي', en: 'Operational structure' },
  technical_architecture: { ar: 'البنية التقنية', en: 'Technical architecture' },
  financial_analysis: { ar: 'التحليل المالي', en: 'Financial analysis' },
  marketing_strategy: { ar: 'استراتيجية التسويق', en: 'Marketing strategy' },
  risk_assessment: { ar: 'تقييم المخاطر', en: 'Risk assessment' },
  required_services: { ar: 'الخدمات المطلوبة', en: 'Required services' },
  roadmap: { ar: 'خارطة الطريق', en: 'Roadmap' },
  recommendations: { ar: 'التوصيات', en: 'Recommendations' },
};

export function buildBlueprintPrompt(args: {
  project: AnalysisProject;
  runs: PreviousRun[];
  services: { key: string }[];
}): string {
  const { project, runs, services } = args;
  const ar = project.language === 'ar';
  const analysis = runs
    .map((run) => `### ${run.agent_name}\n${(run.output || '').slice(0, BLUEPRINT_OUTPUT_CHARS)}`)
    .join('\n\n');

  return `You are MADAR's report editor. Assemble the final Business Blueprint from the nine specialists' outputs below.
Rules:
- Use only what the specialists produced and the project brief. Do not add new statistics or sources.
- Write every human-readable value in ${ar ? 'Arabic (professional Modern Standard Arabic)' : 'English'}.
- Produce exactly fifteen sections, in this order and with these keys: ${BLUEPRINT_SECTION_KEYS.join(', ')}.
- Every section body is two to four short paragraphs of plain prose (no markdown headings), and bullets are optional concrete points.
- Be explicit about uncertainty. The limitations field must say what this analysis cannot know.
- recommended_services must use only these service keys: ${services.map((s) => s.key).join(', ') || '(none configured)'}.

## Project brief
${buildBrief(project, ar ? 'ar' : 'en')}

## Specialist outputs
${analysis}
`;
}

/**
 * The shape a model is expected to return, kept here so a test can assert the
 * normaliser and the schema agree rather than trusting that they do.
 */
export interface BlueprintModelOutput {
  title?: string;
  executive_summary?: string;
  confidence?: 'low' | 'medium' | 'high';
  limitations?: string;
  assumptions?: string[];
  sources?: { label: string; note: string }[];
  sections?: BlueprintSection[];
  financial_scenarios?: FinancialScenario[];
  roadmap?: RoadmapPhase[];
  recommended_services?: RecommendedService[];
}

export type AgentModelOutput = Partial<AgentOutput>;
