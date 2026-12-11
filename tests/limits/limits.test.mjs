/**
 * The package limits are decided here, so they are tested here: what a write
 * spends, when it is refused, and that an edit of a row that already exists is
 * never refused at the cap.
 *
 *   node --test tests/limits/
 *
 * No database, no Docker: fetch is stubbed with the two answers PostgREST gives
 * us (a count, and which ids already exist).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planLimits, spendsOf, decide, checkWrite, refusalMessage, monthStartUTC,
} from '../../deploy/gate/limits.mjs';

const license = (limits, name = 'نمو') => ({ plan: { name_ar: name, limits } });

function stubFetch({ count = 0, counts = {}, existing = [] } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method });
    if (init.method === 'HEAD') {
      const table = String(url).split('/').pop().split('?')[0];
      const n = counts[table] ?? count;
      return { ok: true, get: () => `*/${n}`, headers: { get: () => `*/${n}` } };
    }
    return { ok: true, json: async () => existing.map((id) => ({ id })) };
  };
  return calls;
}

test('what a write spends', () => {
  assert.deepEqual(spendsOf('GET', '/rest/v1/ns_invoices', null), []);
  assert.deepEqual(
    spendsOf('POST', '/rest/v1/rpc/ns_apply_op', { p_op: { upserts: [{ t: 'ns_invoices', e: { id: 'inv1' } }] } }),
    [{ table: 'ns_invoices', limit: 'invoices', ids: ['inv1'] }],
  );
  assert.deepEqual(
    spendsOf('POST', '/rest/v1/rpc/ns_apply_op', { p_op: { upserts: [{ t: 'ns_ledger', e: { id: 'x' } }] } }),
    [],
  );
  assert.deepEqual(
    spendsOf('POST', '/rest/v1/ns_members', { id: 'm1' }),
    [{ table: 'ns_members', limit: 'seats', ids: ['m1'] }],
  );
  assert.deepEqual(
    spendsOf('POST', '/rest/v1/ns_branches', [{ id: 'b1' }, { id: 'b2' }]),
    [{ table: 'ns_branches', limit: 'branches', ids: ['b1', 'b2'] }],
  );
});

test('the cap decision', () => {
  assert.equal(decide('seats', null, 99, 1).ok, true, 'no cap means no limit');
  assert.equal(decide('seats', 5, 4, 1).ok, true, 'the fifth seat is allowed');
  assert.equal(decide('seats', 5, 5, 1).ok, false, 'the sixth is refused');
  assert.equal(decide('invoices', 600, 599, 1).ok, true);
  assert.equal(decide('invoices', 600, 600, 1).ok, false);
});

test('the refusal is a sentence a customer can act on', () => {
  assert.match(refusalMessage('invoices', 600, 'نمو'), /600/);
  assert.match(refusalMessage('invoices', 600, 'نمو'), /فاتورة/);
  assert.match(refusalMessage('seats', 5, 'أساسي'), /5/);
  assert.match(refusalMessage('branches', 1, 'أساسي'), /فرع/);
});

test('a sixth member on a five-seat plan is refused', async () => {
  stubFetch({ counts: { ns_members: 5, ns_invites: 0 }, existing: [] });
  const out = await checkWrite({
    base: 'http://rest:3000', headers: {}, license: license({ seats: 5, branches: 1, invoices: 150 }),
    method: 'POST', pathname: '/rest/v1/ns_members', body: { id: 'm6' },
  });
  assert.equal(out.status, 402);
  assert.equal(out.body.limit, 'seats');
  assert.equal(out.body.cap, 5);
  assert.equal(out.body.used, 5);
});

test('four invites and one member fill a five-seat plan, the next invite is refused', async () => {
  stubFetch({ counts: { ns_members: 1, ns_invites: 4 }, existing: [] });
  const out = await checkWrite({
    base: 'http://rest:3000', headers: {}, license: license({ seats: 5, branches: 1, invoices: 150 }),
    method: 'POST', pathname: '/rest/v1/ns_invites', body: { id: 'inv5' },
  });
  assert.equal(out.status, 402);
  assert.equal(out.body.limit, 'seats');
  assert.equal(out.body.used, 5, 'members and pending invites both hold a seat');
});

test('a second branch on a one-branch plan is refused', async () => {
  stubFetch({ count: 1, existing: [] });
  const out = await checkWrite({
    base: 'http://rest:3000', headers: {}, license: license({ seats: 5, branches: 1, invoices: 150 }),
    method: 'POST', pathname: '/rest/v1/rpc/ns_apply_op',
    body: { p_op: { upserts: [{ t: 'ns_branches', e: { id: 'b2' } }] } },
  });
  assert.equal(out.status, 402);
  assert.equal(out.body.limit, 'branches');
});

test('the invoice that goes over the month is refused, the last one under is not', async () => {
  stubFetch({ count: 150, existing: [] });
  const over = await checkWrite({
    base: 'http://rest:3000', headers: {}, license: license({ seats: 5, branches: 1, invoices: 150 }),
    method: 'POST', pathname: '/rest/v1/rpc/ns_apply_op',
    body: { p_op: { upserts: [{ t: 'ns_invoices', e: { id: 'inv151' } }] } },
  });
  assert.equal(over.status, 402);
  assert.match(over.body.message_ar, /150/);

  stubFetch({ count: 149, existing: [] });
  const under = await checkWrite({
    base: 'http://rest:3000', headers: {}, license: license({ seats: 5, branches: 1, invoices: 150 }),
    method: 'POST', pathname: '/rest/v1/rpc/ns_apply_op',
    body: { p_op: { upserts: [{ t: 'ns_invoices', e: { id: 'inv150' } }] } },
  });
  assert.equal(under, null);
});

test('editing the last invoice of the month still works', async () => {
  // the row already exists, so this write adds nothing
  stubFetch({ count: 150, existing: ['inv150'] });
  const out = await checkWrite({
    base: 'http://rest:3000', headers: {}, license: license({ seats: 5, branches: 1, invoices: 150 }),
    method: 'POST', pathname: '/rest/v1/rpc/ns_apply_op',
    body: { p_op: { upserts: [{ t: 'ns_invoices', e: { id: 'inv150', total: 99 } }] } },
  });
  assert.equal(out, null);
});

test('a plan with no caps never blocks', async () => {
  stubFetch({ count: 10_000, existing: [] });
  const out = await checkWrite({
    base: 'http://rest:3000', headers: {}, license: license({ seats: null, branches: null, invoices: null }),
    method: 'POST', pathname: '/rest/v1/ns_members', body: { id: 'm' },
  });
  assert.equal(out, null);
});

test('the invoice month starts at the first of the month, UTC', () => {
  assert.equal(monthStartUTC(new Date('2026-12-11T13:00:00Z')), '2026-12-01T00:00:00.000Z');
});

test('the limits come from the license, not from the request', () => {
  assert.deepEqual(planLimits(license({ seats: 15, branches: 3, invoices: 600 })), { seats: 15, branches: 3, invoices: 600 });
  assert.deepEqual(planLimits(null), { seats: null, branches: null, invoices: null });
});
