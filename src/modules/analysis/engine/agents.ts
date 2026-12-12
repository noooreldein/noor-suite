/**
 * The nine specialists.
 *
 * Ported from the business app's `server/fns/agents.js`. What changed: the icons
 * moved out (the engine has no React in it; the page maps an id to an icon), and
 * the display strings are typed rather than free-form. The ids, the order and the
 * names are unchanged, because they are the contract the stored runs use.
 */

export interface AgentDefinition {
  id: AgentId;
  order: number;
  name: { en: string; ar: string };
  role: { en: string; ar: string };
  description: { en: string; ar: string };
}

export const AGENT_IDS = [
  'business_analyst',
  'market_research',
  'financial_analyst',
  'business_architect',
  'workflow_engineer',
  'technical_architect',
  'marketing_strategist',
  'risk_analyst',
  'qa_agent',
] as const;

export type AgentId = (typeof AGENT_IDS)[number];

export const AGENTS: AgentDefinition[] = [
  {
    id: 'business_analyst',
    order: 1,
    name: { en: 'Business Analyst', ar: 'محلل الأعمال' },
    role: { en: 'Idea & scope', ar: 'الفكرة والنطاق' },
    description: {
      en: 'Understands the idea, the problem it solves, functional requirements, missing information and project scope.',
      ar: 'يفهم الفكرة والمشكلة التي تحلها، والمتطلبات الوظيفية، والمعلومات الناقصة، ونطاق المشروع.',
    },
  },
  {
    id: 'market_research',
    order: 2,
    name: { en: 'Market Research', ar: 'باحث السوق' },
    role: { en: 'Market & competitors', ar: 'السوق والمنافسون' },
    description: {
      en: 'Researches the market, audiences, competitors and trends, separating verified facts from assumptions.',
      ar: 'يبحث السوق والجمهور والمنافسين والاتجاهات، ويفصل الحقائق الموثقة عن الافتراضات.',
    },
  },
  {
    id: 'financial_analyst',
    order: 3,
    name: { en: 'Financial Analyst', ar: 'المحلل المالي' },
    role: { en: 'Costs & scenarios', ar: 'التكاليف والسيناريوهات' },
    description: {
      en: 'Builds cost categories, financial assumptions, revenue scenarios and break-even logic without promising outcomes.',
      ar: 'يبني فئات التكاليف والافتراضات المالية وسيناريوهات الإيراد ونقطة التعادل دون وعود بنتائج.',
    },
  },
  {
    id: 'business_architect',
    order: 4,
    name: { en: 'Business Architect', ar: 'مهندس الأعمال' },
    role: { en: 'Model & operations', ar: 'النموذج والعمليات' },
    description: {
      en: 'Designs the business model, operational requirements, responsibilities and the customer journey.',
      ar: 'يصمم نموذج العمل والمتطلبات التشغيلية والمسؤوليات ورحلة العميل.',
    },
  },
  {
    id: 'workflow_engineer',
    order: 5,
    name: { en: 'Workflow Engineer', ar: 'مهندس سير العمل' },
    role: { en: 'Processes & automation', ar: 'العمليات والأتمتة' },
    description: {
      en: 'Designs operational workflows, automation opportunities, triggers, decisions and dependencies.',
      ar: 'يصمم تدفقات العمل وفرص الأتمتة والمحفزات والقرارات والتبعيات.',
    },
  },
  {
    id: 'technical_architect',
    order: 6,
    name: { en: 'Technical Architect', ar: 'المهندس التقني' },
    role: { en: 'Systems & stack', ar: 'الأنظمة والتقنية' },
    description: {
      en: 'Defines technical requirements, recommended technologies, integrations, data needs and scalability.',
      ar: 'يحدد المتطلبات التقنية والتقنيات المقترحة والتكاملات واحتياجات البيانات وقابلية التوسع.',
    },
  },
  {
    id: 'marketing_strategist',
    order: 7,
    name: { en: 'Marketing Strategist', ar: 'استراتيجي التسويق' },
    role: { en: 'Positioning & growth', ar: 'التموضع والنمو' },
    description: {
      en: 'Shapes positioning, messaging, channel recommendations and the marketing roadmap.',
      ar: 'يصوغ التموضع والرسائل والتوصيات بالقنوات وخارطة طريق التسويق.',
    },
  },
  {
    id: 'risk_analyst',
    order: 8,
    name: { en: 'Risk Analyst', ar: 'محلل المخاطر' },
    role: { en: 'Risks & mitigation', ar: 'المخاطر والتخفيف' },
    description: {
      en: 'Identifies operational, financial, technical and market risks with mitigation recommendations.',
      ar: 'يحدد المخاطر التشغيلية والمالية والتقنية والسوقية مع توصيات التخفيف.',
    },
  },
  {
    id: 'qa_agent',
    order: 9,
    name: { en: 'Quality Assurance', ar: 'ضمان الجودة' },
    role: { en: 'Consistency review', ar: 'مراجعة الاتساق' },
    description: {
      en: 'Reviews every output for contradictions, missing sections and unsupported conclusions.',
      ar: 'يراجع كل المخرجات بحثاً عن التناقضات والأقسام الناقصة والاستنتاجات غير المدعومة.',
    },
  },
];

export const AGENT_COUNT = AGENTS.length;

export function agentById(id: string): AgentDefinition | undefined {
  return AGENTS.find((agent) => agent.id === id);
}

export function agentName(id: string, lang: 'ar' | 'en' = 'ar'): string {
  const agent = agentById(id);
  return agent ? agent.name[lang] : id;
}
