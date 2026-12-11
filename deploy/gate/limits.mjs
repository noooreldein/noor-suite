/**
 * Package limits, enforced at the one door every API call goes through.
 *
 * The app talks to PostgREST through the gate (`/rest/v1/...`), and PostgREST
 * is not published on any host port. So a browser cannot write around this
 * file: it either goes through the gate or it does not get written.
 *
 * What counts as spending a limit:
 *   seats    a new row in ns_members, or a new invite in ns_invites
 *   branches a new row in ns_branches
 *   invoices a new row in ns_invoices (per calendar month, UTC)
 *
 * An update to a row that already exists spends nothing, so editing the 600th
 * invoice of the month still works.
 */

export const LIMIT_TABLES = {
  ns_members: 'seats',
  ns_invites: 'seats',
  ns_branches: 'branches',
  ns_invoices: 'invoices',
};

export function planLimits(license) {
  const l = (license && license.plan && license.plan.limits) || {};
  return { seats: l.seats ?? null, branches: l.branches ?? null, invoices: l.invoices ?? null };
}

/** The ids a write request would add, grouped by the limit they spend. */
export function spendsOf(method, pathname, body) {
  const out = [];
  const add = (table, ids) => {
    const limit = LIMIT_TABLES[table];
    if (limit && ids.length) out.push({ table, limit, ids });
  };
  const idsFrom = (rows) => {
    if (!rows) return [];
    const list = Array.isArray(rows) ? rows : [rows];
    return list.map((r) => (r && r.id != null ? String(r.id) : null)).filter(Boolean);
  };

  if (method !== 'POST') return out; // upserts and inserts are POSTs in PostgREST

  const p = pathname.replace(/^\/rest\/v1\//, '');

  if (p === 'rpc/ns_apply_op') {
    const upserts = (body && body.p_op && body.p_op.upserts) || [];
    const byTable = new Map();
    for (const u of upserts) {
      if (!u || !LIMIT_TABLES[u.t]) continue;
      const list = byTable.get(u.t) || [];
      for (const id of idsFrom(u.e)) list.push(id);
      byTable.set(u.t, list);
    }
    for (const [table, ids] of byTable) add(table, ids);
    return out;
  }

  const table = p.split('?')[0];
  if (LIMIT_TABLES[table]) add(table, idsFrom(body));
  return out;
}

/** How many rows of that table the caller may still add. */
export function decide(limit, cap, used, incoming) {
  if (cap === null || cap === undefined) return { ok: true };
  if (used + incoming <= cap) return { ok: true, remaining: cap - used - incoming };
  return { ok: false, limit, cap, used, incoming };
}

const NOUN = { seats: 'مستخدم', branches: 'فرع', invoices: 'فاتورة في الشهر' };

export function refusalMessage(limit, cap, planName) {
  const noun = NOUN[limit] || limit;
  const plan = planName ? `(${planName}) ` : '';
  if (limit === 'invoices') {
    return `الباقة ${plan}بتسمح بـ ${cap} فاتورة في الشهر، ووصلت للحد. ارفع الباقة عشان تصدر فواتير أكتر.`;
  }
  return `الباقة ${plan}بتسمح بـ ${cap} ${noun} بس، ووصلت للحد. ارفع الباقة عشان تضيف ${noun} كمان.`;
}

/** Count rows the caller can see, through the same JWT, so RLS scopes the org. */
export async function countRows(base, headers, table, query = '') {
  const url = `${base}/${table}?select=id${query ? `&${query}` : ''}`;
  const res = await fetch(url, {
    method: 'HEAD',
    headers: { ...headers, prefer: 'count=exact', range: '0-0' },
  });
  if (!res.ok) return null;
  const cr = res.headers.get('content-range') || '';
  const total = Number(String(cr).split('/')[1]);
  return Number.isFinite(total) ? total : null;
}

/** How many of these ids are already there: those are updates, not new rows. */
export async function existingRows(base, headers, table, ids) {
  if (!ids.length) return 0;
  const list = ids.map((id) => `"${String(id).replace(/"/g, '')}"`).join(',');
  const res = await fetch(`${base}/${table}?select=id&id=in.(${encodeURIComponent(list)})`, { headers });
  if (!res.ok) return 0;
  try {
    const rows = await res.json();
    return Array.isArray(rows) ? rows.length : 0;
  } catch {
    return 0;
  }
}

/** The first instant of this calendar month, UTC, for the monthly invoice cap. */
export function monthStartUTC(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/**
 * Check one write against the plan. Returns null when it may go through, or the
 * refusal to answer with.
 */
export async function checkWrite({ base, headers, license, method, pathname, body, now = new Date() }) {
  const limits = planLimits(license);
  const spends = spendsOf(method, pathname, body);
  if (!spends.length) return null;

  for (const spend of spends) {
    const cap = limits[spend.limit];
    if (cap === null || cap === undefined) continue;

    const used = spend.limit === 'invoices'
      ? await countRows(base, headers, spend.table, `created_at=gte.${monthStartUTC(now)}`)
      : await countRows(base, headers, spend.table);
    if (used === null) continue; // cannot count, do not block a paying customer

    const already = await existingRows(base, headers, spend.table, spend.ids);
    const incoming = Math.max(0, spend.ids.length - already);
    const verdict = decide(spend.limit, cap, used, incoming);
    if (!verdict.ok) {
      return {
        status: 402,
        body: {
          ok: false,
          error: 'plan_limit',
          limit: spend.limit,
          cap,
          used,
          incoming,
          message_ar: refusalMessage(spend.limit, cap, license && license.plan && license.plan.name_ar),
        },
      };
    }
  }
  return null;
}
