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
9. The JSONB reference ties (028, 029): a stock move, an invoice and a lead that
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
node deploy/proof/gateway.mjs   # also starts the stand-in model on :8092

# 3. the proof
GATEWAY_URL=http://127.0.0.1:8085 node deploy/proof/cloud-proof.mjs
```

## What is still only proven in visitor mode

Kept here so it moves off the list rather than out of memory.

1. **Files and attachments.** They go through the files-api door into the
   SeaweedFS bucket; that was not stood up, so a cloud upload is untested.
   NEXT.
2. **The screens in cloud mode.** The data plane is real; the UI was driven in
   visitor mode. Sign a browser session in through GoTrue and click through the
   screens. AFTER FILES.
3. **The licence gate and the module lock.** `deploy/gate` and the licence service
   were not run; in visitor mode there is no gate at all.
4. **The reminders scheduler.** `deploy/reminders.sh` calling `ns_run_reminders`
   was not run.
5. **A real model behind ai-api.** The provider here is a stand-in answering fixed
   JSON, so the runner's checks and the contract are proven and the writing is not.
6. **Two-device sync.** One device, one session.
7. **The e-invoice module**, which needs an ETA environment.

The model behind ai-api in this run is a stand-in that answers fixed JSON, so the
proof covers the runner's session check, its company check, the provider contract
and the data paths — not a model's judgement. Point `AI_BASE_URL` at a real
OpenAI-compatible endpoint to cover that too.
