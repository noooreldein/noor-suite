# The cloud proof

`cloud-proof.mjs` runs the paths the app actually takes, against a real stack,
and prints one PASS/FAIL line per claim. It is what turned "wired but never
exercised" into evidence.

## What it proves

1. Two real sessions from GoTrue, each owning a company.
2. A company writes its catalogue and a project through PostgREST as itself.
3. The same service key twice in one company is refused (the unique index).
4. ai-api refuses a call with no session (401) and a call from another company
   for this one (403), and answers the right caller through the configured
   provider (200).
5. `/ai/health` says whether a provider is configured without leaking the key.
6. A quotation through the Suite's own `ns_quotation_create`.
7. An employee and a leave written as JSONB collection rows, the shape the app's
   store writes, and a leave naming an employee outside the company refused.
8. Every one of those rows is invisible to the second company, and a cross-company
   write is refused.
9. Files and attachments through the real door and the real bucket: a PDF
   uploaded by company A comes back byte for byte, company B gets 404 on the same
   id, an upload with no session is 401, an upload into another company is 403,
   and one over the cap is 413 (SeaweedFS S3 gateway, deploy/files-api).
10. The JSONB reference ties (028, 029): a stock move, an invoice and a lead that
   name a row of another company, or a row that does not exist, are refused, and
   the error names the guard — `ns_stock_moves_ref_guard: ns_stock_moves.productId
   names ns_products <id> which is not a row of this company`. A valid reference
   is accepted, and a product plus its stock move written in one transaction are
   both accepted, because those triggers are deferred to COMMIT.

## Running it without docker

This sandbox has no docker daemon, so the stack was run natively: PostgreSQL 14,
PostgREST 12.2.3, GoTrue v2.199.0, the ai-api service from `deploy/ai-api`, and
`gateway.mjs` in place of Caddy (it serves `dist/` and forwards `/auth/v1`,
`/rest/v1` and `/ai` to the same upstreams the Caddyfile names).

```
# 1. database: bootstrap roles, let GoTrue create the auth schema, then the dump and every port migration
createdb cloudtest
psql -d cloudtest -v authenticator_password=... -v auth_admin_password=... -f deploy/db/00-bootstrap.sql
#   start GoTrue (it migrates the auth schema on boot), then:
psql -d cloudtest -f deploy/db/10-supabase-compat.sql
psql -d cloudtest -f docs/supabase-schema.sql
for f in docs/merge/port/*.sql; do psql -v ON_ERROR_STOP=1 -d cloudtest -f "$f"; done

# 2. the services
postgrest            # PGRST_DB_URI=postgres://authenticator:...@127.0.0.1:5432/cloudtest, PGRST_JWT_SECRET=<secret>
node deploy/ai-api/server.mjs   # AI_PROVIDER=openai-compatible, AI_BASE_URL=..., AI_API_KEY=...
# files: the S3 gateway and the door (bucket noor-files, created once)
weed server -dir=/tmp/seaweed -s3 -s3.port=8333 -s3.config=/tmp/s3.json -ip=127.0.0.1
echo "s3.bucket.create -name noor-files" | weed shell -master=127.0.0.1:9333
node deploy/files-api/server.mjs   # S3_ENDPOINT, BUCKET, FILES_ACCESS_KEY/SECRET, JWT_SECRET, POSTGREST_URL
node deploy/proof/gateway.mjs   # serves dist/, forwards /auth/v1 /rest/v1 /ai /files; stand-in model on :8092

# 3. the proof
GATEWAY_URL=http://127.0.0.1:8085 node deploy/proof/cloud-proof.mjs
```

## What is still only proven in visitor mode

Kept here so it moves off the list rather than out of memory.

1. ~~The blueprint row does not save in cloud mode.~~ Fixed in 034. The 42883
   was not in the write itself: the project guard from the merge review compares
   `p.id::text = NEW.project_id`, which is right for ns_analysis_runs (project_id
   text) and a hard error for ns_blueprints (project_id uuid). Every blueprint
   write failed while the analysis ran and the screen showed a blueprint that had
   never been saved. The guard now compares both sides as text. `cloud-ui.mjs` is
   11 of 11 and the new step reloads the page and looks for the blueprint again,
   so the row is proven to be in Postgres and not only on screen. Aligning the
   runs column to uuid was tried and reverted: PostgREST sends a PATCHed
   project_id as text and a uuid column rejects it with 42804, so the run would
   save and then fail every status write.
2. **Two columns name an id of another table in a different type.** Found by
   comparing every `*_id` column in the merged schema with the id it names.
   ns_analysis_runs.project_id (text) vs ns_projects.id (uuid) is the one above,
   absorbed by the guard. ns_invoice_reminders.invoice_id was uuid against
   ns_invoices.id text, which would have failed the first reminder the scheduler
   writes; 035 makes it text and adds ns_invoice_reminders_invoice_in_org, which
   names itself in the error. Every other reference column agrees.
   Correcting an earlier note here: ns_invoice_reminders is not the scheduler's
   table. Nothing in src/ writes it; the scheduler writes ns_reminders, which is
   typed. ns_invoice_reminders is closed to app users (`WITH CHECK false`) and
   appears unused — worth deleting or wiring, but it is not a live path.
3. ~~The licence gate and the module lock.~~ Proven by `gate-proof.mjs`, 8 of 8,
   against the real `deploy/gate/server.mjs` serving the real build. An
   unlicensed copy answers a page request with the activation screen and its own
   JS with 402 `license_required`; a code typed into that form activates the
   install; the app then opens with the signed package injected; a module outside
   the package shows the lock and names the package, an included one opens; and
   revoking the subscription at the licence service locks the copy again on the
   next page request, with nobody touching the server. Standing in for the real
   thing: a local licence service that signs with a test key, whose public half
   the gate is given. The signature path is the real one, the key is not.
   Run it with the gate on :8095, `DIST_DIR` built with
   `VITE_SUPABASE_URL=http://127.0.0.1:8095` so the app, `/auth/v1` and
   `/rest/v1` share one origin the way `docker-compose.gate.yml` arranges.
   Not covered: the Cloudflare licence service itself, `provision.sh` on a real
   host, and the TLS path through Caddy.
4. ~~The reminders scheduler.~~ Proven by `reminders-proof.mjs`, 4 of 4, which
   runs `deploy/reminders.sh` itself: it finds the function, one overdue sale
   invoice produces exactly one reminder and one notification, a second run the
   same day produces nothing, and the notification appears in the app's bell in
   Arabic with the customer's amount. It found a defect in the guard work while
   doing it: 029 attached the JSONB reference guard to ns_reminders, which is a
   typed table with no `data` column, so every reminder insert failed with
   "record \"new\" has no field \"data\"". 036 makes the guard read the document
   through to_jsonb(NEW) so a typed table skips it, drops the wrong trigger, and
   ties ns_reminders.invoice_id to ns_invoice_docs properly. A guard that cannot
   read the document must not be the thing that fails.
   Not covered: the container's restart behaviour, and an interval long enough to
   show the schedule rather than one tick.
4b. **The invoice, to paper.** `invoice-proof.mjs` drives the real screens — a
   product, a customer, an invoice — presses the app's own print button, renders
   the document Chromium would hand a printer, and reads it back. Seven of nine
   steps pass: the paper carries the company, the invoice number the database
   allocated, the customer, the line, the quantity, the unit price, the subtotal,
   the tax at 14% and the total, and the page looks like a document a customer
   would accept (`/downloads/invoice/invoice.pdf`).
   The two failing steps are one defect: the row behind the paper holds subtotal
   0, vat 0 and total 1,000, while the paper prints 1,000 + 140 = 1,140. The
   print computes the tax itself; the write sends only `total`, which is the line
   sum without tax. Every report, aging row, reminder and tax export reads the
   row, so the books see 1,000 and the customer's paper says 1,140. The app's own
   quotation function already uses the other convention (16,500 + 14% = 18,810),
   which is the argument for making the invoice match it — but the change moves
   totals into journals, stock and reminders, so it is not being made blind.
   Also seen, not fixed: a new invoice defaults to "مدفوعة", so a credit sale is
   recorded as paid unless the user changes it, and the printed tax label reads
   "ضريبة (%14)" rather than "ضريبة (14%)".

5. **A real model behind ai-api.** The provider here is a stand-in answering fixed
   JSON, so the runner's checks and the contract are proven and the writing is not.
6. **Two-device sync.** Partly proven by `two-device-proof.mjs`: two browser
   contexts as two devices — a row written on the laptop is on the phone, a row
   written on the phone reaches the laptop through the app's own focus handler
   with no reload, and both survive a reload. Four of five steps. The fifth is
   open: after the phone signs out, the laptop's next write did not land, and
   switching sign-out to scope `local` did not change it, so the cause is not
   session revocation — probably the catalogue write in the UI. Not claimed:
   per-device sessions are independent. Also worth knowing before selling:
   there is no live push, so a device that stays focused sees the other's writes
   only when it is focused, reloaded or revisited.
7. **The e-invoice module**, which needs an ETA environment.

The model behind ai-api in this run is a stand-in that answers fixed JSON, so the
proof covers the runner's session check, its company check, the provider contract
and the data paths — not a model's judgement. Point `AI_BASE_URL` at a real
OpenAI-compatible endpoint to cover that too.
