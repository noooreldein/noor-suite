# Handoff — what is left and how to pick it up

Written 14 Dec, 3:30 AM at the end of one run; restored and updated at 4:00 AM by the next,
because it had never been committed. Everything here was true when it was written; nothing
here is a plan somebody described to me. If you are starting fresh, read this first, then
`docs/audit/dead-ends.md` and `docs/merge/vat-split.md`.

**How this file came back.** The run that wrote it chained `gate && cat > docs/HANDOFF.md` in
one shell command; the gate failed, the `&&` short-circuited, and the file was never written.
Commit 9724227 claims to carry it and touches three other files. The text was recovered from
that run's own transcript, and is reproduced here with what has changed since.

## Where the repository is

`main`, at the commit that carries this file. 291 vitest, 28 SQL gates, design gate,
workflow-filter gate and the token hash green locally. The Schema Drift workflow is red at
this moment on two gates the sweep newly runs there; see open item 1.

## 1. Backfill migration for historical gross journals — DONE (076)

Before this week every journal entry posted a document's gross total: revenue included the
VAT, inventory included the input VAT, and the two VAT accounts never moved. New documents
post the split (`lib/vat.ts`); old journals are still gross.

`docs/merge/port/076_vat_backfill.sql` posts one correcting entry per document, beside the
original and never editing it. The four rules it obeys, and how:

- **the document's own columns first**: where `subtotal + vat = total`, that split is used and
  nothing is recomputed; a document that says `vat = 0, subtotal = total` says it carried no
  VAT, and is left alone;
- **refuse rather than guess**: where the columns do not settle it, the only record of the
  rate at the document's date is the document's own `etax` rate; where that is absent or its
  lines disagree, the whole migration raises and changes nothing, naming the documents. There
  is no rate history in this database (the settings hold one current rate, not a series), so
  applying today's rate would be inventing a tax figure;
- **correcting entries never edit the original**: a new entry dated with the one it corrects,
  so it lands in the period that was wrong. A closed period is a refusal, not a place to post;
- **idempotent**: the correcting id is `vatfix_<entry id>`, derived, so a second run adds
  nothing.

`tests/sql/vat-backfill.sh` proves all of it in 17 checks, including the wholesale refusal.

**Not covered, stated so nobody assumes otherwise:** payroll, shift-close, opening, closing
and manual entries have no VAT columns; work orders and purchase orders keep no net/VAT
columns of their own. Their history needs its own decision.

## 2. `regen-schema.sh` stability — DONE

`pg_dump 14` writes one `ALTER TABLE ... ALTER COLUMN x SET (pg_attver=N)` line per column.
The marker lines are stripped in `scripts/regen-schema.sh`. Verified: two consecutive regens
are byte-identical, `grep -c pg_attver` is 0, and `tests/sql/schema-drift.sh` still reports
that the dump and the migrations describe the same schema.

## 3. Motion system — MOSTLY DONE

From the reference the user picked, measured rather than guessed, now tokens in the shared
block (`--m-*`) plus `src/lib/motion.ts` for the JavaScript that drives a counter:

- Section and card entrance: opacity 0 to 1 over 0.24s, `translateY` 20px to 0 over 0.35s,
  hard ease-out, stagger `min(0.04s, 0.4s / itemCount)` in DOM order; the container leads the
  first card by 20ms; fires on **screen entry**, not first paint.
- Count-up: **expo.out over 0.94s** (0.66s when a screen needs it snappier). Every integer
  counter on a screen rides the same tween.
- Sparklines: draw left to right over **0.65s**, near linear.
- Nav pill: leading edge **0.36s power3.out**, trailing edge **0.55s power3.inOut**; vertical
  only, no bounce, no overshoot. **NOT IMPLEMENTED**: the tokens exist and the active row
  still uses a plain background. It needs one element clipped to the active row
  (`clip-path: inset(t r b l round 11px)`) and a per-edge timing a single CSS transition
  cannot express.
- No hover lift and no pointer scale anywhere. The one light surface rule is unchanged.
- Do not change the accent hue. Petrol is one token (`--primary`) plus its derived pair.

`src/components/ui/Reveal.tsx` is the one wrapper: it waits for `when` (content) as well as
for screen entry, which is the failure worth remembering, an entrance that fires at mount
runs against an empty screen and is finished before the data arrives.
`tests/e2e/motion-probe.mjs` measures it frame by frame; it needs `npm i -D puppeteer-core`
and a Chrome binary.

## 4. Security list re-check — DONE, with one thing named

In the shape of the two restaurant lessons:

- **A gate nothing runs is not a gate.** Ten of the twenty-seven gates in `tests/sql` were run
  by no workflow: `vat`, `null-org`, `audit-log`, `record-history`, `collection`, `ai-budget`,
  `dashboard-profit`, `partial-receipt`, `po-lock`, `purchase-return`. `tests/sql/all.sh` now
  runs every gate in the directory and the workflow is one step calling it. Running them found
  two that fail on the CI runner and pass locally; see open item 1.
- **The test session is the owner and an owner bypasses row policies.** No gate tested a row
  policy at all; the five that set JWT claims test definer functions.
  `tests/sql/rls-policies.sh` tests them as `authenticated`, asserts the vacuous version too,
  and goes red when a policy is dropped. Second half of that lesson: with the policy dropped,
  every "sees nothing" assertion still passes, because row security with no policy returns no
  rows, so the positive assertion is the one that catches it.
- Where a function is plain SQL rather than `SECURITY DEFINER`, its row policy already closes
  it; do not add a redundant membership check inside it.

## Open items, in the order I would take them

1. **`ai-budget.sh` and `dashboard-profit.sh` fail on the CI runner and pass locally.** They
   are two of the gates the sweep newly runs there: 26 passed, 2 failed. Not a timezone
   difference (checked locally with `TZ=UTC`). The runner is psql/pg_dump 18.7 against a
   postgres:16 service; local is 14. The sweep now prints a failing gate's own last six lines,
   so the next run carries the database's sentence rather than only the failed labels.
2. **The dashboard's body under the queue.** At 1440x900 «أعمل إيه دلوقتي» is the whole page
   and everything below it is white, so the strongest idea in the product sits alone in an
   empty room. The next design job is the KPIs, the trend, the open tasks and the stock alerts
   in one frame under the queue: no new features, the screens exist, the dashboard showing them
   together. Recorded 14 Dec by the user's instruction; not to be started before item 1.
3. **The nav pill** (item 3 above).
4. **The compose gate is red at step 13** («The first owner is refused once the install has
   users») on run 49192139513 for commit 9724227; steps 1 to 12 pass, including the role matrix
   and the dump/wipe/restore. Read that step's log before trusting either state. The
   first-owner *creation* path still has no CI test; it needs its own stack with no users.
5. **Identity in the places nobody screenshots.** The desktop build still says "Noor Suite" in
   `productName` and the window title while every other surface says «مدار سويت», and its CSP
   pins one Supabase project ref (`zcsowvdfdteuiyaybnqm`) that may be an old project. There are
   also no og:/twitter: preview tags, so a shared link shows no card. The four metadata colours
   that disagreed with the accent are fixed.
