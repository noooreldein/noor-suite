/**
 * The analysis engine's screen: run the nine specialists on one client project,
 * read their findings, then read and decide on the blueprint.
 *
 * The page owns persistence; the engine owns the logic. Everything the engine
 * returns is written back through the store's normal collection API, so an
 * analysis run in visitor mode and one run in the cloud take the same path and
 * sync the same way as any other record.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store/AppStore';
import { useOrg } from '../../org/Org';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { uid } from '../../lib/id';
import * as backend from '../../lib/backend';
import { AGENTS, agentById } from './engine/agents';
import { initialRuns, retryFrom, parseStoredOutput, stateOf } from './engine/run';
import { applyReview, canReviewBlueprint, type ReviewDecision } from './engine/blueprint';
import {
  allowedServiceKeys,
  linesFromRecommendation,
  quoteReference,
  quoteTotals,
  resolveRecommended,
  type ServiceRow,
} from '../catalogue/catalogue';
import { runAnalysis } from './engine/orchestrator';
import { createProvider, providerKind } from './providers';
import type { AnalysisProject, AnalysisRun, Blueprint } from './engine/types';

const STATUS_AR: Record<string, string> = {
  pending: 'بالانتظار', queued: 'في الطابور', running: 'قيد التشغيل', completed: 'مكتمل', failed: 'فشل',
};
const TONE: Record<string, any> = { pending: 'gray', queued: 'gray', running: 'blue', completed: 'green', failed: 'red' };
const BP_STATUS_AR: Record<string, string> = {
  draft: 'مسودة', in_review: 'قيد المراجعة', approved: 'معتمد', rejected: 'مرفوض', changes_requested: 'تعديلات مطلوبة',
};

function asAnalysisProject(project: any): AnalysisProject {
  return {
    id: project.id,
    name: project.name,
    idea: project.idea,
    industry: project.industry,
    audience: project.audience,
    market: project.market,
    objectives: project.objectives,
    stage: project.stage,
    organization_type: project.organization_type,
    budget: project.budget == null ? null : Number(project.budget),
    currency: project.currency,
    website: project.website,
    brand_status: project.brand_status,
    social_links: project.social_links,
    services_requested: project.services_requested,
    notes: project.notes,
    language: project.language ?? 'ar',
  };
}

export function AnalysisPage() {
  const { data, add, update, patchMany, append, toast } = useStore();
  const { org } = useOrg();
  const projects: any[] = (data as any).projects ?? [];
  const allRuns: AnalysisRun[] = (data as any).analysisRuns ?? [];
  const allBlueprints: Blueprint[] = (data as any).blueprints ?? [];
  const catalogue: ServiceRow[] = (data as any).services ?? [];

  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const stopRef = useRef(false);
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(projects[0].id);
  }, [projects, projectId]);

  // The session token, for the runner. It is the caller's Supabase token, never
  // a provider key: the key lives in the ai-api service and the browser has no
  // way to read it.
  useEffect(() => {
    backend.getSession()
      .then((res: any) => { tokenRef.current = res?.data?.session?.access_token ?? null; })
      .catch(() => { tokenRef.current = null; });
  }, []);

  const project = projects.find((p) => p.id === projectId) ?? projects[0];
  const runs = useMemo(
    () => allRuns.filter((r) => r.project_id === project?.id).sort((a, b) => a.order - b.order),
    [allRuns, project?.id],
  );
  const blueprint = useMemo(
    () => allBlueprints.filter((b) => b.project_id === project?.id).sort((a, b) => (b.version || 1) - (a.version || 1))[0],
    [allBlueprints, project?.id],
  );

  const kind = providerKind((data.settings as any)?.aiProvider);
  const provider = useMemo(
    () => createProvider({ kind, getToken: () => tokenRef.current, orgId: org?.id ?? null }),
    [kind, org?.id],
  );

  const state = stateOf(runs);
  const canReview = canReviewBlueprint((org?.role ?? null) as any);

  const logEvent = (event: any) => {
    add('activity' as any, {
      kind: `analysis.${event.type}`,
      ref: project?.id ?? null,
      by: org?.role ?? 'owner',
      at: new Date().toISOString(),
      text: event.message,
      meta: event.meta ?? null,
    });
  };

  async function start(from: AnalysisRun[] = runs) {
    if (!project || busy) return;
    let current = from;
    if (!current.length) {
      current = initialRuns(project.id, (agentId) => uid(`run_${agentId.slice(0, 4)}`));
      current.forEach((run) => add('analysisRuns' as any, run));
      logEvent({ type: 'analysis_started', message: 'بدأ تحليل المشروع بواسطة الوكلاء المتخصصين' });
    }
    update('projects' as any, project.id, { status: 'analyzing' });
    stopRef.current = false;
    setBusy(true);
    try {
      const result = await runAnalysis({
        project: asAnalysisProject(project),
        runs: current,
        provider,
        allowedServiceKeys: allowedServiceKeys(catalogue),
        onRuns: (next) => patchMany('analysisRuns' as any, next),
        onProject: (patch) => update('projects' as any, project.id, patch),
        onEvent: logEvent,
        onBlueprint: (bp) => { add('blueprints' as any, bp); },
        // ns_blueprints keys on a uuid in the merged schema; the runs key on text
        makeId: (prefix) => (prefix === 'bp' ? crypto.randomUUID() : uid(prefix)),
        shouldStop: () => stopRef.current,
      });
      if (result.error) toast(result.error, 'err');
      else if (result.blueprint) toast('اكتمل التحليل ومخطط الأعمال جاهز للمراجعة');
      else toast('تم إيقاف التحليل');
    } catch (error: any) {
      toast(error?.message ? String(error.message).slice(0, 200) : 'تعذّر تشغيل التحليل', 'err');
    } finally {
      setBusy(false);
    }
  }

  function retry(agentId: string) {
    const next = retryFrom(runs, agentId);
    patchMany('analysisRuns' as any, next);
    void start(next);
  }

  function decide(decision: ReviewDecision) {
    if (!blueprint) return;
    const reviewer = org?.role ? `فريق ${data.settings?.companyName || 'الشركة'}` : 'صاحب المساحة';
    const reviewed = applyReview(blueprint, decision, reviewer, note);
    update('blueprints' as any, blueprint.id, {
      status: reviewed.status,
      reviewed_by: reviewed.reviewed_by,
      reviewed_at: reviewed.reviewed_at,
      review_note: reviewed.review_note,
    });
    logEvent({
      type: 'blueprint_reviewed',
      message: `قرار على مخطط الأعمال: ${BP_STATUS_AR[reviewed.status]}`,
      meta: { note },
    });
    setNote('');
    toast('تم تسجيل القرار');
  }

  async function buildQuotation() {
    if (!blueprint || !project) return;
    const keys = blueprint.recommended_services.map((r) => r.service_key);
    const lines = linesFromRecommendation(catalogue, keys);
    if (!lines.length) {
      toast('لا توجد توصية قابلة للتسعير — أضف الخدمات إلى الكتالوج أولًا', 'err');
      return;
    }
    const vat = Number((data.settings as any)?.vatRate ?? 14);
    const totals = quoteTotals(lines, vat);
    const customer = project.name;
    // In the cloud the Suite's own quotation function writes the row, so the
    // numbering and the tax line stay in one place. Without a server (visitor
    // mode) the row is local, like every other record on this device.
    if (backend.getMode() === 'cloud' && org?.id) {
      const row = await backend.createQuotation({ orgId: org.id, customer, items: lines, vat });
      if (row) {
        append('quotations' as any, row);
        logEvent({ type: 'blueprint_reviewed', message: `تم بناء عرض سعر من توصيات المخطط (${lines.length} خدمة)` });
        toast('تم إنشاء عرض السعر من التوصيات');
        return;
      }
      toast('تعذر إنشاء عرض السعر على الخادم — حاول مرة أخرى', 'err');
      return;
    }
    const id = uid('qtn');
    add('quotations' as any, {
      id,
      owner_name: customer,
      reference: quoteReference(id),
      project_id: project.id,
      project_name: project.name,
      items: lines,
      subtotal: totals.subtotal,
      tax_rate: totals.taxRate,
      tax_amount: totals.taxAmount,
      total: totals.total,
      currency: (data.settings as any)?.currency || 'ج.م',
      status: 'draft',
      revision: 1,
      history: [],
    });
    logEvent({ type: 'blueprint_reviewed', message: `تم بناء عرض سعر من توصيات المخطط (${lines.length} خدمة)` });
    toast('تم بناء عرض سعر من توصيات المخطط');
  }

  return (
    <>
      <div className="toolbar">
        <select className="input" value={project?.id ?? ''} onChange={(e) => setProjectId(e.target.value)} style={{ minWidth: 200, maxWidth: 320 }}>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          {!projects.length && <option value="">لا مشاريع بعد</option>}
        </select>
        <Badge tone={kind === 'remote' ? 'green' : 'gray'}>
          {kind === 'remote' ? 'مزوّد نموذج مُهيّأ على الخادم' : 'بلا مزوّد — نتائج تجريبية'}
        </Badge>
        <div className="grow" />
        {busy ? (
          <Button variant="outline" onClick={() => { stopRef.current = true; }}>إيقاف بعد الوكيل الحالي</Button>
        ) : (
          <Button onClick={() => start()} disabled={!project || state === 'running'}>
            {runs.length ? 'متابعة التحليل' : 'ابدأ التحليل'}
          </Button>
        )}
      </div>

      {kind === 'local' && (
        <div className="card" style={{ padding: 12, marginBottom: 12, fontSize: 12.5, color: 'var(--soft)' }}>
          التشغيل الآن بلا مزوّد نموذج: النتائج تأتي من قالب مطابق للمخطط، لا من تحليل حقيقي. لتفعيل التحليل
          الحقيقي يُضبط <code>AI_PROVIDER</code> على خدمة <code>ai-api</code> في هذا التنصيب، ثم يُحوَّل
          الإعداد إلى «مزوّد على الخادم». لا يوجد مفتاح في المتصفح في الحالتين.
        </div>
      )}

      <div className="card">
        <table className="table">
          <thead>
            <tr><th>#</th><th>الوكيل</th><th>الحالة</th><th>المحاولات</th><th>الخلاصة</th><th></th></tr>
          </thead>
          <tbody>
            {AGENTS.map((agent) => {
              const run = runs.find((r) => r.agent_id === agent.id);
              const output = run ? parseStoredOutput(run) : null;
              return (
                <tr key={agent.id}>
                  <td className="mono">{agent.order}</td>
                  <td>
                    <b>{agent.name.ar}</b>
                    <div style={{ fontSize: 11.5, color: 'var(--soft)' }}>{agent.role.ar}</div>
                  </td>
                  <td><Badge tone={run ? TONE[run.status] ?? 'gray' : 'gray'}>{run ? STATUS_AR[run.status] ?? run.status : 'لم يبدأ'}</Badge></td>
                  <td className="mono">{run?.attempts ?? 0}</td>
                  <td style={{ maxWidth: 420 }}>
                    {run?.status === 'failed' && <span style={{ color: 'var(--danger, #b91c1c)', fontSize: 12 }}>{run.error}</span>}
                    {output?.summary || (run?.summary ? run.summary : '—')}
                  </td>
                  <td>
                    {run?.status === 'failed' && !busy && (
                      <Button size="sm" variant="outline" onClick={() => retry(agent.id)}>إعادة من هنا</Button>
                    )}
                  </td>
                </tr>
              );
            })}
            {!runs.length && <tr><td colSpan={6} className="empty">لم يبدأ تحليل هذا المشروع بعد</td></tr>}
          </tbody>
        </table>
      </div>

      {blueprint && (
        <div className="card" style={{ marginTop: 14, padding: 16 }}>
          <div className="toolbar" style={{ marginBottom: 8 }}>
            <div>
              <h3 style={{ margin: 0 }}>{blueprint.title}</h3>
              <div style={{ fontSize: 12, color: 'var(--soft)' }}>
                النسخة {blueprint.version} · الثقة {blueprint.confidence} ·
              </div>
            </div>
            <div className="grow" />
            <Badge tone={blueprint.status === 'approved' ? 'green' : blueprint.status === 'rejected' ? 'red' : 'blue'}>
              {BP_STATUS_AR[blueprint.status] ?? blueprint.status}
            </Badge>
          </div>

          {blueprint.executive_summary && <p style={{ fontSize: 13.5, lineHeight: 1.9 }}>{blueprint.executive_summary}</p>}

          {blueprint.sections.map((section) => (
            <details key={section.key} style={{ borderTop: '1px solid var(--line, #e5e7eb)', padding: '8px 0' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13.5 }}>{section.title}</summary>
              <div style={{ fontSize: 13, lineHeight: 1.9, marginTop: 6 }}>{section.body}</div>
              {!!section.bullets.length && (
                <ul style={{ fontSize: 12.5, lineHeight: 1.9 }}>
                  {section.bullets.map((b, i) => <li key={i}>{b}</li>)}
                </ul>
              )}
            </details>
          ))}

          {!!blueprint.recommended_services.length && (
            <div style={{ marginTop: 10 }}>
              <b style={{ fontSize: 13 }}>الخدمات المقترحة</b>
              <ul style={{ fontSize: 12.5 }}>
                {resolveRecommended(catalogue, blueprint.recommended_services.map((s) => s.service_key)).map((service) => {
                  const rec = blueprint.recommended_services.find((r) => r.service_key === service.key);
                  return (
                    <li key={service.key}>
                      {service.name_ar} — {service.key}
                      {service.unit ? ` (${service.unit})` : ''}
                      {rec?.reason ? ` — ${rec.reason}` : ''}
                    </li>
                  );
                })}
              </ul>
              <Button onClick={buildQuotation}>بناء عرض سعر من التوصيات</Button>
            </div>
          )}

          {blueprint.limitations && (
            <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--soft)' }}>
              <b>حدود هذا التحليل:</b> {blueprint.limitations}
            </div>
          )}

          {canReview ? (
            <div style={{ marginTop: 14, borderTop: '1px solid var(--line, #e5e7eb)', paddingTop: 10 }}>
              <div style={{ fontSize: 12.5, marginBottom: 6 }}>
                {blueprint.reviewed_by
                  ? `قرار ${blueprint.reviewed_by} — ${blueprint.review_note || 'بلا ملاحظة'}`
                  : 'هذا المخطط بانتظار قرارك.'}
              </div>
              <input
                className="input"
                placeholder="ملاحظة على القرار (اختياري)"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                style={{ width: '100%', marginBottom: 8 }}
              />
              <Button onClick={() => decide('approve')}>اعتماد</Button>{' '}
              <Button variant="outline" onClick={() => decide('changes')}>طلب تعديلات</Button>{' '}
              <Button variant="danger" onClick={() => decide('reject')}>رفض</Button>
            </div>
          ) : (
            <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--soft)' }}>
              الاعتماد أو الرفض للمالك أو المدير.
            </div>
          )}
        </div>
      )}
    </>
  );
}
