# CI notes

## The compose job's file-door step (2026-12-11)

Five consecutive runs failed at "The file door — upload, read back, and the
refusals", never at anything the door does. The facts from the last run
(48814641890), in order:

- the door container reports **Started** at 15:26:58;
- the bucket init reports the bucket ready at 15:27:11 (13 seconds later);
- the test begins at 15:27:11 and gives up at 15:30:12;
- at 15:30:12, the same second the test ends, the door logs `listening on 8090`.

So the service did not begin serving until the step waiting for it had finished.
The same container answers immediately on a local machine, and the door's own
logic is proven there: `tests/integration/files-api.mjs` is 8/8 against the real
database (upload, exact bytes back, another company 404, no session 401, 9.9 MB
accepted, 10.1 MB refused, a 20 MB row refused by the table).

What was tried, in order: a readiness poll on the service's own 401, a retry
around the first upload, a 30-second deadline on every storage call, a wait for
the bucket init, and finally a compose healthcheck with `up -d --wait`. None of
them changed the outcome, which is what makes this look like the runner rather
than the code.

Status: **open, parked.** Not a product defect as far as the evidence goes, and
not worth another cycle until something else forces a look. If it fails again on
a run where the service is confirmed serving, treat it as a real failure.

## The rule this port keeps running into (2026-12-11)

"Same business object, one shape" — not "same table name, one shape".

The ported `ns_biz_invoices` and the Suite's `ns_invoices` share a name and nothing
else: the ported one is a billing document (project, quotation, monthly amount,
paid date), the Suite's is a sales and purchase invoice (items, partner, VAT,
collected, branch). Replacing one with the other would delete the sales module.
So the ported one is `ns_billing_invoices` and stays separate, and the sales
invoice moves to columns later as its own migration with its own shape.

Tasks and notifications are the same object in both apps, so those two really do
replace the JSONB collections: the app now reads and writes them as columns
(`PORTED` in src/lib/backend.ts), and a task created on the screen lands in
`ns_biz_tasks` as a row with real columns.

The ported notifications table had no tenant column at all — it was per user —
so `org_id` was added before anything could be written to it.

## Where the file-door failures actually stand (updated 2026-12-11 evening)

One real defect was found and fixed on the way: Caddy's route was `handle /files/*`,
which does not match `/files` itself, so every upload POST fell through to the
static handler and came back 405 with an empty body. That is the "empty response"
every earlier run showed. The route is `/files*` now.

What is left is not the door. In run 48824261150 the door container was created,
started and reported **Running**, produced **no output at all** — not even the
line it prints when it starts listening — and was declared unhealthy after three
minutes of health checks. The same image answers in under a second locally.

Next time this is looked at, capture these two things inside the step (the step
now does it automatically on failure):

    docker compose logs --no-color --tail=200 files-api
    docker inspect --format '{{json .State}}' "$(docker compose ps -aq files-api)"

Until those two say something different, this is a runner/container fault, not a
product defect, and it is parked. The door's own logic is proven: 8/8 locally
against the real database with a stand-in bucket, and end to end in a browser
(upload from the attachments panel, row in ns_files, org-scoped key).

## Two functions, one name: PostgREST answers PGRST203 (2026-12-11)

A Postgres function that is replaced with a different argument list does not
replace the old one — `CREATE OR REPLACE FUNCTION` adds an overload. PostgREST
then cannot decide which one a call means and fails **every** call to that name
with `PGRST203` ("could not choose the best candidate function"), which on the
client side looks exactly like a broken endpoint, not like a schema mistake.

It happened here with `ns_trial_balance`: the first version took no arguments,
the period version took `(p_from, p_to)`, and both stayed in the database. Every
trial balance request returned nothing.

The rule: when a server function's signature changes, `DROP FUNCTION` the old
signature in the same migration, and after applying the schema
`NOTIFY pgrst, 'reload schema'`. The schema file now drops the zero-argument
version explicitly, and `ns_dashboard_figures` drops both the bare and the
`integer` form before creating.

## Statements and dashboard figures come from SQL (2026-12-11)

The browser keeps a window of the heavy collections (400 invoices, 400 journals
— `LOAD_LIMITS`). Everything a report adds up in the page is therefore a figure
about the window, not about the business. On a 120-month company that made the
income statement, the balance sheet and the four dashboard KPIs wrong by large
amounts while still looking plausible.

- `ns_trial_balance(p_from, p_to)` gives the per-account debit/credit sums; the
  income statement is built from the `(from..to)` call and the balance sheet from
  a second call with no `from`, because a balance sheet is a position at a date,
  not a period.
- `ns_dashboard_figures(p_months)` returns revenue, purchases, unpaid count,
  the overdue list and the last-N monthly sales totals over every invoice.

Proof on both demo companies (tests/e2e/figures-from-sql.mjs — it reads the
ledger with psql and checks the screen against it): net profit 39,685,895.26 vs
1,175,243.68 before on the 120-month company, 10,029,467.31 vs 1,402,892.31 on
the 30-month one; total assets 464,034,970.45 and 116,867,504.80; balance sheet
difference 0. Dashboard revenue on the big company: 220,640,435.28 vs
17,953,740.26 before.

Still windowed and next in the queue: `notifications` has no cap and comes back
3,679 rows on the big company (part of the 1,965 KB boot payload).

## The tenancy hole that comes with every table move (2026-12-11)

Moving a collection into a real table introduced a cross-company write that did
not exist before the change. The shape is worth memorising, because it comes
back every time a table moves:

    INSERT INTO new_table (...) VALUES (...)
    ON CONFLICT (id) DO UPDATE SET ...      -- id is global, the row is not

The app's ids are global (`inv_…`), the rows are per company. An upsert keyed on
the id finds the *other* company's row, and `ON CONFLICT DO UPDATE` rewrites it
because nothing in the statement mentions the tenant. The old JSONB path had an
ownership check before the write; the new path did not, so the guard was lost in
the move rather than added.

Rules for the next move:
- Every write that can hit an existing row must state its tenant: either a
  `WHERE org_id = <caller's company>` on the update, or a check before the
  insert that refuses when a row with that id belongs to another company.
- The test must prove the victim's row is untouched, not only that the attack
  was refused. A refusal that happens after the write still leaves the data
  wrong, and a test that only checks the error code passes either way.

`ns_invoice_save` now raises on a foreign id, and the integration suite asserts
the victim's row keeps its own values (`total`, `kind`, `secret`).

## The deploy step that makes a migration look like a broken app (2026-12-12)

Adding a function to the schema is not enough. PostgREST reloads its schema
cache when it receives `NOTIFY pgrst, 'reload schema'`, and it does so
asynchronously: a request that arrives before the reload finishes is answered
with `PGRST202` ("could not find the function in the schema cache"). The screen
shows nothing, the browser console shows a 404, and no server log says anything
is wrong.

It bit this work twice in one evening: the POS showed no products after the
catalogue function was added, and the first run of the stock concurrency test
failed for the same reason.

So the reload is part of the deploy, not a formality:
- `deploy/migrate.sh` sends the NOTIFY, then polls the PostgREST root until
  `ns_schema_version` appears in its schema cache, and only then prints "done".
  If it never appears in 30 seconds it exits non-zero and says to restart
  PostgREST, because a silent success there is a broken app later.
- `ns_schema_version()` carries a version string that the schema file bumps, so
  a deploy can also assert which schema it is actually serving.

## Known defects found during the port (not yet fixed)

### A second tab can show numbers that are out of date
Seen on 2026-12-12 while testing the HR read switch. In one browser process with
two tabs on the app, the second tab kept showing the pre-write employee count for
the full 30 seconds the test polled it, while the API and the ported table already
had the new row, and a fresh browser process showed the right number. The table-only
row test (a row inserted straight into ns_hr_employees with nothing in the JSONB,
which the screen shows) rules out the read path, so the stale figure lives in the
app shell: the store keeps the first snapshot it received and does not adopt a newer
one written by another tab, and there is no cross-tab notification to trigger a
re-read.
Why it matters: in an ERP a tab showing an old number is a wrong number in front of
a customer, and every user who works with two screens will hit it.
Where to fix: src/store/AppStore.tsx (ingest and commit) and the load in src/App.tsx.
The fix is a storage event listener that re-reads on a write from another tab, plus a
last-write timestamp per collection so an older snapshot can never win.

### A new ported table is invisible until PostgREST reloads its cache
Seen on 2026-12-12 with ns_op_branches. The table was created and backfilled
(3 rows for the company), the app's loader queried it, PostgREST answered 400
because the table was not in its schema cache, the loader returned an empty list,
and the app quietly fell back to its single default branch. Nothing on screen
said anything was wrong: the branches panel simply showed one branch.
So: after every migration that creates a table or changes a function signature,
run `NOTIFY pgrst, 'reload schema'` and wait a few seconds before testing, and
treat an empty ported collection as "check the cache" before "check the code".

### A failed read looks exactly like an empty company (silent fallback)
Every loader in src/lib/backend.ts returns an empty list when its query fails:
`if (error || !data) return []`. That covers loadPartners, loadCatalog,
loadStockMoves, loadJournalsWindow, loadInvoicesWindow, loadPurchaseOrders,
loadEmployees, loadAdvances, loadLeaves, loadPayrollRuns, loadBranches and
loadShifts, and the generic collection read throws into a catch in App.tsx that
only toasts. So a permissions error, a stale PostgREST cache or a network blip
shows a company with no branches, no staff and no products, with nothing on
screen saying a read failed. Seen for real with ns_op_branches: one default
branch shown as though that were the truth.
Fix: each loader returns what it read plus a flag, the store keeps the previous
values for a collection whose read failed, and the shell shows one thin line
("تعذر تحميل الفروع") instead of a plausible empty list. Fix it in the loaders,
not per screen, so it is fixed once.

### The POS screen does not render for the demo company's login
Opening #/pos with demo_nile2@madar.demo shows the shell and nothing else: no
product grid, no shift panel, no lock message. moduleAllowed('pos') is gated on
the licence's plan.features through MODULE_FEATURE, so it is either a plan gate
that fails to say so, or a fault in the page. Not diagnosed yet: it is on the
list to settle after the port, and the answer decides whether it is a licensing
message that needs writing or a cashier screen that is broken.

### The trial balance clips its own numbers
Evidence: tests/e2e/shots/100-accounts-from-sql.png (2026-12-12). In the ميزان
المراجعة table every figure in مدين, دائن and الرصيد is cut off with an ellipsis:
1101 reads "...188,263.35", 1103 reads "...92,477.38-", 1104 reads
"...683,256.45". The balance sign is pushed to the right end of a clipped cell.
A trial balance where the number cannot be read is not a trial balance.
Fix: the numeric columns need a width that fits the largest figure with two
decimals, or the money format drops thousands separators at narrow widths, or the
row scrolls instead of clipping. Fix together with the money format below, since
both are the same table.

### Two money formats on one screen
Same screenshot: the المصروفات card prints 38,875,299.9 with one decimal while
الإيرادات, صافي الربح and إجمالي الأصول beside it print two. One money format for
the whole app, including the cards, and it should come from one formatter rather
than each screen calling toLocaleString with its own options.

### A fresh install could not be built (fixed 2026-12-12)
Found by applying the deploy files, in deploy order, to an empty database:
1. docs/supabase-schema.sql failed at its first function that reads a ported table
   (`relation "public.ns_invoice_docs" does not exist`). The hand-kept schema had
   drifted: functions added for the port were pasted into the base file while the
   tables they read live in docs/merge/port/.
2. docs/merge/port/001_tables.sql had a syntax error at the notifications table
   (missing comma after `"read" boolean DEFAULT false`), so every table after it in
   that file was silently never created.
3. 004 then failed on `column "org_id" of relation "ns_biz_notifications" does not
   exist`, which was 2 showing up one file later.
The fix: docs/supabase-schema.sql is now a schema-only pg_dump of a database with
every migration applied (regenerate command is in its header), the comma is fixed,
and migrate.sh applies the port migrations after it. The whole chain now applies to
an empty database with ON_ERROR_STOP=1 and leaves 75 ns_ tables.
Why it went unnoticed: every proof for a day ran against a database built by hand,
one migration at a time. The compose workflow (.github/workflows/compose.yml) is
the check that would have caught it, and it runs on every change to the schema.

### Cold start from an empty volume: what passes now, and what is left (2026-12-12)
Run 48935701338 on merge/stage-1, Compose Smoke Test:
- green: build, ./start.sh, migrate (full schema + all 21 port migrations),
  auth and REST healthy behind Caddy, and one transaction posted through the API
  and asserted in the database.
- red: the file door. files-api logs "listening on 8090, cap 10485760 bytes,
  bucket noor-files" and the bucket init says "bucket noor-files ready", but the
  service never turns healthy: its healthcheck expects /files/health to answer
  401 unauthorized and it does not. The dump -> wipe -> restore step is skipped
  because of it. Fix the door's health route or the healthcheck, then re-run.
- not yet proven by that workflow: the app's screens with their rows on a fresh
  install. The workflow posts a transaction but never opens the UI. Add a step
  that logs in and checks the HR, payroll, branches and accounts screens, the way
  the local e2e tests do.
Two migrate.sh bugs were found and fixed on the way: it never applied the port
migrations (a fresh install had none of the ported tables), and its PostgREST
wait could never succeed because PostgREST is started with a JWT secret and
answers 401 to an unauthenticated request, so the wait now accepts any answer
and nudges the reload once the server is up.

### Known limitation: two devices, one company (roadmap, not a defect)
Two tabs in one browser now share their writes: each write raises a signal in
localStorage and the other tabs re-read the company until the change is visible
(deadline three seconds, stopping as soon as the payload changes), and a tab that
comes back into view re-reads too. Two *devices* have no such signal — localStorage
is per browser — so they get fresh data when the window regains focus, not while it
sits in the foreground. Two people working on two machines is normal in an ERP, so
the proper answer is a push channel (websocket or server-sent events on the company
channel), and it belongs on the roadmap with this sentence beside it rather than on
the defect list.

### A screen's permission and its table's policy are decided together
The app's module permissions (src/lib/permissions.ts) and the database's row
policies drifted apart: the HR module was hidden from cashiers in the UI while
ns_hr_employees and ns_hr_payroll_runs granted read to everyone in the company, so
a cashier's browser could not open the screen but their token could read every
salary. Fixed in 024/025, and tests/e2e/role-matrix.mjs now asks the API as each
role and fails if a role reaches past its job.
Rule for the next person adding a screen: decide the module's roles and the table's
read policy in the same change, and add the role to the matrix. Granting a ported
table's read to "everyone in the company" is the default that caused this; it is
only right for data every role genuinely needs (products, branches, partners).

### The schema dump and the pg_dump that produced it
`docs/supabase-schema.sql` is a dump, and a dump is only updatable by the tool that
wrote it. The committed file had been produced by pg_dump 18: it carries 872
`pg_attver=` attributes that pg_dump 14 does not emit. Regenerating it with 14
rewrote 1,748 lines that say exactly the same thing, which is churn nobody can review.

The rule from here:
- Regenerate with the same major version as the committed file. `pg_dump --version`
  first; if it is a different major, stop and find the right one rather than
  committing a rewrite.
- When the tool genuinely cannot be had, the dump-only commit proves its own
  innocence: normalise both files the way `tests/sql/schema-drift.sh` normalises them
  (drop `\restrict`, strip ` SET (pg_attver=…)`, drop `--` separators, the SET and
  pg_catalog preamble and blank lines, trim trailing spaces), diff those, and put that
  diff in the commit message. It should be empty, or contain only the schema change
  you expect. `0ad28f3` is the worked example: 4,688 normalised lines each, empty diff.
- Never hand-edit the file. Its header says GENERATED and the drift test will not
  catch a hand edit that happens to be valid SQL.
