/** Team & roles — members, invite codes, org switching (multi-tenant). */
import { useEffect, useState } from 'react';
import { useOrg } from '../../org/Org';
import { useStore } from '../../store/AppStore';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Table } from '../../components/ui/Table';
import { Modal } from '../../components/ui/Modal';
import * as backend from '../../lib/backend';
import type { Role } from '../../lib/permissions';
import { ROLE_LABEL, ALL_ROLES, MANAGER_UP, NAV_ROLES, canAccess } from '../../lib/permissions';
import { routes } from '../../router/router';
import { fmtDate } from '../../lib/dates';
import { seatLimit, canAdd } from '../../lib/license';
import { LimitBanner } from '../../components/system/LicenseLock';

export function TeamPage() {
  const { data, toast } = useStore();
  const { org, orgs, members, invites, refresh, switchOrg, setMembers, setInvites } = useOrg();
  const [inviteRole, setInviteRole] = useState<Role>('cashier');
  const [newCode, setNewCode] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState('');

  const isOwner = org?.role === 'owner';
  const isManagerUp = !org || MANAGER_UP.includes(org.role as Role);

  useEffect(() => { if (data.settings) void 0; }, [data.settings]);

  const seatCap = seatLimit();
  const seatsUsed = members.length + invites.filter((i: any) => !i.used).length;
  const atSeatLimit = seatCap !== null && seatsUsed >= seatCap;

  const createInvite = async () => {
    const gate = canAdd('seats', seatsUsed);
    if (!gate.ok) return toast(gate.message!, 'err');
    const code = await backend.createInvite(inviteRole);
    if (!code) return toast('تعذر إنشاء الدعوة', 'err');
    setNewCode(code);
    setInvites(await backend.listInvites());
  };

  const joinByCode = async () => {
    // an empty code used to return without a word; the person pressed «انضمام» and the screen
    // did not move, so they pressed it again
    if (!joinCode.trim()) return toast('اكتب كود الدعوة الأول — بيوصلك من مالك مساحة العمل', 'err');
    const seatGate = canAdd('seats', members.length);
    if (!seatGate.ok) return toast(seatGate.message!, 'err');
    const orgId = await backend.joinOrg(joinCode);
    if (!orgId) return toast('الكود غير صالح أو منتهي الصلاحية', 'err');
    localStorage.setItem('ns_active_org', orgId);
    toast('تم انضمامك لمساحة العمل — جاري التحميل');
    setTimeout(() => location.reload(), 600);
  };

  const changeRole = async (m: any, role: Role) => {
    if (!isOwner) return toast('تغيير الأدوار متاح للمالك فقط', 'err');
    if (await backend.setMemberRole(m.id, role)) {
      setMembers(members.map(x => x.id === m.id ? { ...x, role } : x));
      toast(`تم تحديث دور العضو إلى ${ROLE_LABEL[role]} `);
    } else toast('تعذر تحديث الدور', 'err');
  };

  const kick = async (m: any) => {
    if (!isOwner) return;
    if (await backend.removeMember(m.id)) {
      setMembers(members.filter(x => x.id !== m.id));
      toast('تم إزالة العضو من مساحة العمل');
    } else toast('تعذر إزالة العضو', 'err');
  };

  if (!org) {
    return (
      <>
      {/* A local workspace has no accounts, so it has no members - but it does have a team and
          it does have roles, and «who can do what» is the first thing a clinic owner asks. This
          is the same matrix the sidebar uses, read against the employees the workspace holds. */}
      <div className="kpis">
        <div className="kpi"><div className="k-label">أفراد الفريق</div><div className="k-num">{data.employees.length}</div></div>
        <div className="kpi"><div className="k-label">الأدوار المعرّفة</div><div className="k-num">{ALL_ROLES.length}</div></div>
        <div className="kpi"><div className="k-label">أقسام محكومة بدور</div>
          <div className="k-num">{Object.values(NAV_ROLES).filter(r => r !== null).length}</div></div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h3>الفريق</h3></div>
        <div className="card-body" style={{ padding: 0 }}>
          <Table widths={['', '160px', '140px', '130px']} cols={['الاسم', 'الوظيفة', 'القسم', 'الهاتف']} rows={data.employees}
            render={(e: any) => [
              <b key="n">{e.name}</b>,
              <span key="r">{e.role}</span>,
              <span key="d" className="muted">{e.department}</span>,
              <span key="p" className="mono">{e.phone}</span>,
            ]} />
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h3>الأدوار والصلاحيات</h3></div>
        <div className="card-body" style={{ padding: 0 }}>
          {/* The list of sections is the one cell that cannot be a single line: twenty section
              names in a fixed table pushed the table 471px past its own box, and in RTL the edge
              it overflowed is the inline-start edge, which is not scrollable - the columns were
              not merely cut, they were unreachable. So the count is the cell and the list is
              behind a disclosure that wraps. */}
          <Table widths={['120px', '80px', '']} cols={['الدور', 'أقسام', 'الأقسام اللي بيوصلها']} rows={ALL_ROLES}
            render={(role: Role) => {
              const open = Object.keys(NAV_ROLES).filter(p => canAccess(role, p));
              return [
                <Badge key="r" tone={role === 'owner' ? 'primary' : 'gray'}>{ROLE_LABEL[role]}</Badge>,
                <span key="c" className="mono">{open.length}</span>,
                <details key="l">
                  <summary className="muted" style={{ fontSize: 'var(--t-xs)', cursor: 'pointer' }}>اعرض الأقسام</summary>
                  <div className="muted" style={{ fontSize: 'var(--t-xs)', marginTop: 4, whiteSpace: 'normal', lineHeight: 1.7 }}>
                    {open.map(p => routes.find(r => r.path === p)?.title ?? p).join(' · ')}
                  </div>
                </details>,
              ];
            }} />
        </div>
        <div className="card-body" style={{ paddingTop: 0 }}>
          <p className="muted" style={{ fontSize: 'var(--t-xs)', margin: 0 }}>
            نفس المصفوفة اللي بتحكم القائمة الجانبية، وفي النسخة السحابية بيفرضها RLS على مستوى الصف مش الواجهة بس.
            النسخة المحلية مفيهاش حسابات، فالأدوار هنا مرجع للفريق مش قفل على حد.
          </p>
        </div>
      </div>

      <div className="card"><div className="card-body">
        <h3>الشركة والفريق في السحابة</h3>
        <p style={{ color: 'var(--soft)', fontSize: 'var(--t-sm)' }}>تتوفر مساحة العمل والدعوات في الحساب السحابي (دخول / حساب جديد) — وستُرفع بياناتك المحلية تلقائياً عند أول تسجيل دخول.
        </p>
        {data.settings?.companyName && (
          <p style={{ marginTop: 10 }}>عندك كود دعوة من شركة؟
            <div className="row" style={{ marginTop: 8 }}>
              <input style={{ width: 200 }} value={joinCode} placeholder="كود الدعوة" onChange={e => setJoinCode(e.target.value.toUpperCase())} />
              <Button onClick={joinByCode}>انضمام</Button>
            </div>
          </p>
        )}
      </div></div>
      </>
    );
  }

  return (
    <>
      <div className="kpis">
        <div className="kpi">
          <div className="k-label">مساحة العمل</div>
          <div className="k-num" style={{ fontSize: 'var(--t-lg)' }}>{org.name}</div>
          <div className="k-sub">دورك: <Badge tone="primary">{ROLE_LABEL[org.role as Role]}</Badge></div>
        </div>
        <div className="kpi">
          <div className="k-label">أعضاء الفريق</div>
          <div className="k-num">{members.length}</div>
        </div>
        <div className="kpi">
          <div className="k-label">دعوات نشطة</div>
          <div className="k-num">{invites.filter(i => !i.used).length}</div>
        </div>
      </div>

      {orgs.length > 1 && (
        <div className="card" style={{ marginBottom: 16 }}><div className="card-body">
          <b>تبديل مساحة العمل</b>
          <div className="row" style={{ marginTop: 8 }}>
            {orgs.map(o => (
              <button key={o.id} className={`chip ${o.id === org.id ? 'on' : ''}`} onClick={() => switchOrg(o.id)}>
                {o.name} — {ROLE_LABEL[o.role as Role]}
              </button>
            ))}
          </div>
        </div></div>
      )}

      {atSeatLimit && (
        <LimitBanner>وصلت لحد المستخدمين في باقتك ({seatCap}) — المستخدمون {seatsUsed} من {seatCap}.</LimitBanner>
      )}
      <div className="card">
        <div className="card-head"><h3>أعضاء الفريق</h3>
          {isOwner && <Button size="sm" variant="outline" onClick={() => { setRenaming(org.name); setName(org.name); }}>تغيير اسم الشركة</Button>}
        </div>
        <div className="card-body" style={{ padding: 0 }}>
          <Table widths={['', '150px', '140px']} cols={['العضو', 'الدور', '']} rows={members}
            render={m => {
              const isSelf = m.user_id === (members.length ? null : null) || m.role === 'owner' && org.role === 'owner';
              return [
                <span key="u">
                  <b>{m.user_id.slice(0, 8)}</b>
                  {m.role === org.role && m.user_id === (org as any).ownerId ? <span /> : null}
                  <span className="muted" style={{ fontSize: 'var(--t-xs)' }}> {m.role === 'owner' ? 'مالك مساحة العمل' : ''}</span>
                </span>,
                <select key="r" value={m.role} disabled={!isOwner}
                  onChange={e => changeRole(m, e.target.value as Role)}
                  style={{ width: 130 }}>
                  {ALL_ROLES.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                </select>,
                <span key="a" className="row" style={{ gap: 6 }}>
                  {m.role !== 'owner' && isOwner && <Button size="sm" variant="danger-quiet" onClick={() => kick(m)}>إزالة</Button>}
                </span>,
              ];
            }}
            empty="لا أعضاء بعد" />
        </div>
      </div>

      {isManagerUp && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-head"><h3>دعوات الانضمام</h3>
            <div className="row">
              <select style={{ width: 140 }} value={inviteRole} onChange={e => setInviteRole(e.target.value as Role)}>
                {ALL_ROLES.filter(r => r !== 'owner').map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              <Button size="sm" onClick={createInvite}>+ دعوة جديدة</Button>
            </div>
          </div>
          <div className="card-body" style={{ padding: 0 }}>
            <Table widths={['', '120px', '110px', '120px', '110px']} cols={['الكود', 'الدور', 'الحالة', 'ينتهي', '']} rows={invites}
              render={i => [
                <b key="c" className="mono">{i.code}</b>,
                <Badge key="r" tone="primary">{ROLE_LABEL[i.role as Role]}</Badge>,
                i.used ? <Badge key="s" tone="gray">مستخدم</Badge> : <Badge key="s" tone="green">نشط</Badge>,
                <span key="e" className="mono" style={{ fontSize: 'var(--t-xs)' }}>{fmtDate(String(i.expires_at).slice(0, 10))}</span>,
                !i.used && isManagerUp ? <Button key="x" size="sm" variant="danger-quiet" onClick={async () => { await backend.deleteInvite(i.id); setInvites(await backend.listInvites()); }}>حذف</Button> : <span key="x" />,
              ]}
              empty="لا توجد دعوات — أنشئ كود دعوة وأرسله إلى الموظف" />
          </div>
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}><div className="card-body">
        <b>انضمام لمساحة عمل تانية</b>
        <p style={{ color: 'var(--soft)', fontSize: 'var(--t-xs)' }}>لو استلمت كود دعوة من شركة، اكتبه هنا:</p>
        <div className="row">
          <input style={{ width: 200 }} value={joinCode} placeholder="كود الدعوة" onChange={e => setJoinCode(e.target.value.toUpperCase())} />
          <Button onClick={joinByCode}>انضمام</Button>
        </div>
      </div></div>

      {newCode && (
        <Modal title="تم إنشاء الدعوة" onClose={() => setNewCode(null)} width={440}>
          <p style={{ fontSize: 'var(--t-sm)', color: 'var(--soft)' }}>ابعت الكود ده للموظف — بعد ما يعمل حساب (أو من حسابه الحالي) يفتح صفحة «الفريق» ويكتبه في «انضمام».</p>
          <div className="kpi" style={{ textAlign: 'center', padding: 20 }}>
            <b className="mono" style={{ fontSize: 'var(--t-xl)', letterSpacing: 4 }}>{newCode}</b>
          </div>
          <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
            <Button variant="outline" onClick={() => { navigator.clipboard?.writeText(newCode); toast('تم نسخ الكود'); }}>نسخ</Button>
            <Button variant="outline" onClick={async () => {
              const url = `https://wa.me/?text=${encodeURIComponent(`انضم لفريقنا على مدار سويت — كود الدعوة: ${newCode}`)}`;
              window.open(url, '_blank');
            }}>مشاركة واتساب</Button>
          </div>
        </Modal>
      )}

      {renaming && (
        <Modal title="اسم الشركة" onClose={() => setRenaming(null)} width={420}>
          <input value={name} onChange={e => setName(e.target.value)} />
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
            <Button variant="outline" onClick={() => setRenaming(null)}>إلغاء</Button>
            <Button onClick={async () => {
              if (!name.trim()) return;
              if (await backend.renameOrg(name.trim())) {
                toast('تم تحديث اسم الشركة');
                await refresh();
                setRenaming(null);
              } else toast('تعذر التحديث', 'err');
            }}>حفظ</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
