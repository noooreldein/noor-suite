# The analysis engine, ported

Branch: `feat/analysis-engine`, cut from `merge/stage-1` (98f6fe8).
Nothing outside this port is touched; nothing in `docs/merge/port/` is edited.

The business app's engine is the reason it exists: nine specialists answer one
project brief in order, a quality agent reviews the other eight, and the whole
thing is assembled into a fifteen-section Business Blueprint that a person then
approves or sends back. This branch brings that engine into the Suite, wired to
the Suite's own project row and its own tables.

## What is here

| Path | What it is |
| --- | --- |
| `src/modules/analysis/engine/agents.ts` | The nine agents: id, order, names, roles, descriptions. |
| `src/modules/analysis/engine/prompts.ts` | The instructions, the two JSON contracts, the fifteen section keys and titles, and the prompt builders. |
| `src/modules/analysis/engine/run.ts` | The state machine over the runs: start, next, complete, fail, retry-from, progress, and the normaliser for whatever a model returns. Pure. |
| `src/modules/analysis/engine/blueprint.ts` | Blueprint assembly (fifteen sections, in order) and the review decision. |
| `src/modules/analysis/engine/orchestrator.ts` | The chain runner: `runOneStep` (one agent per call, so the page can show progress) and `runAnalysis` (the whole chain, then the blueprint). |
| `src/modules/analysis/providers/index.ts` | The one model interface, and the two adapters: `local` (a schema-shaped stub) and `remote` (this deployment's `ai-api`). |
| `src/modules/analysis/AnalysisPage.tsx` | The screen: pick a project, run, watch the nine, read the blueprint, decide. |
| `src/modules/analysis/engine/engine.test.ts` | 17 tests over the chain, the blueprint, the provider boundary and the prompts. |
| `deploy/ai-api/server.mjs` | The only process that holds a provider key. Verifies the caller's session, resolves the company, makes one completion. No dependencies. |
| `docs/merge/engine/001_analysis.sql` | `ns_analysis_runs` and `ns_blueprints`, with row level security. |

Wiring, all additive: `src/lib/db.ts` (two collections), `src/types/core.ts`
(collection union, `settings.aiProvider`), `src/lib/backend.ts` (two table maps),
`src/router/router.ts`, `src/App.tsx`, `src/components/layout/Sidebar.tsx`,
`src/lib/permissions.ts` (`analysis` = owner, manager), `deploy/docker-compose.yml`
(one service, one volume, one upstream), `deploy/Caddyfile` (`/ai/*`),
`deploy/migrate.sh` (applies `/noor/engine/*.sql`).

## The chain, exactly

1. `initialRuns` writes nine `pending` rows, each depending on the one before it.
2. `nextRunnable` takes the lowest-ordered `pending` row. One pipeline per
   project at a time: `canStart` refuses while anything is `running`, which is
   the double-click guard the app had.
3. The agent sees the brief plus every completed output before it (2,200 chars
   each) and answers one JSON object: summary, findings (with a confidence and an
   honest basis), assumptions, missing information, recommendations.
4. `markCompleted` stores the normalised output; progress is 10% per agent, so a
   project reads 90% before the blueprint and 100% only when a blueprint exists.
5. A failure marks the run `failed`, stops the chain, and leaves the project at
   `needs_input`. `retryFrom(agentId)` puts that agent and everything after it
   back to `pending` and keeps the earlier work.
6. `generateBlueprint` refuses unless all nine are `completed`, then asks for the
   report and assembles it.

## What changed rather than copied

These are deliberate, and each one is a place a reviewer should look:

1. **The state machine is pure.** In the app, `startAnalysis` / `runNextAgent` /
   `retryAgent` each read the rows, called the model and wrote the rows back. Here
   the engine takes runs and returns runs; the page owns persistence. That is what
   makes the chain testable without a database or a provider (17 tests, no mocks
   except `fetch`).
2. **The blueprint's sections are rebuilt, not trusted.** The model is asked for
   fifteen sections in order. Whatever it returns, the fifteen are emitted in the
   declared order: a key it invents is dropped, a key it skips is filled with an
   explicit "لم يغطِّ هذا القسم" line. In the app a missing section simply
   disappeared from the report the client reads.
3. **`recommended_services` is filtered against the catalogue.** A hallucinated
   service key can no longer reach a quotation.
4. **The review is the company's, not the platform's.** The app required
   `user.role === 'admin'` because Madar's own staff reviewed client reports. The
   Suite has no platform operator, so `canReviewBlueprint` allows the org's owner
   or manager. **This is the one product decision in the port that the merge agent
   should confirm**: if the Suite keeps a platform-operator role, the check moves
   there and nothing else changes.
5. **Icons moved out of the engine.** `agents.js` imported nine lucide icons; the
   engine has no React in it, so the page maps ids to icons.
6. **No approval table.** The app wrote `approval_requests` for a staff decision.
   Here the decision is three columns on `ns_blueprints` (`reviewed_by`,
   `reviewed_at`, `review_note`), because there is no separate approver to route
   to.
7. **The activity trail reuses `ns_activity`.** The app had `project_activitys`.
   Writing analysis events into the Suite's existing log means a reader sees them
   beside every other change instead of in a second timeline.
8. **One store primitive was added:** `patchMany(col, rows)` in `AppStore.tsx`.
   `update()` computes its merge from the render snapshot, so nine rows written
   from one async loop lost every patch after the first (found by running it, not
   by reading it). `patchMany` applies the burst in one functional update and then
   sends each row to the cloud the way `update` does.

## The provider boundary

One interface, one config value, no key in the browser:

```
settings.aiProvider = 'local' | 'remote'      // the one value
```

- `local` — a deterministic, schema-shaped stub. No model, no spend, and the
  screen says so in a banner. This is why the Suite runs with no provider at all
  and why the tests exercise the whole chain.
- `remote` — posts `{system, user, schema}` to `/ai/complete` on this
  deployment's `ai-api` service, which holds the key in its environment and talks
  to whatever model is configured there:

```
AI_PROVIDER=openai-compatible     # or 'none' (default): the app runs the stub
AI_BASE_URL=https://...           # any /chat/completions endpoint
AI_MODEL=...
AI_API_KEY=...                    # never leaves the service
```

Swapping a hosted API for a local model is a change to those four environment
values and nothing else. The runner verifies the caller's Supabase JWT, resolves
the company from `ns_members`, refuses a non-member, caps the prompt size and the
output tokens, and returns the provider's error without the key.

## What could not be ported

1. **`db.integrations.Core.InvokeLLM` and the platform's provider accounts.** The
   app called the platform's own AI integration. There is no equivalent in the
   Suite, so the runner replaces it; whoever operates the deployment now owns the
   provider account and its bill. Nothing in the engine knows which provider it
   is talking to.
2. **The platform-staff review.** As above: the role does not exist in the Suite.
   The port substitutes owner/manager and says so. If a real operator role is
   wanted, that is a small change here plus a role in `ns_members`.
3. **`approval_requests` as a general inbox.** Only the blueprint's decision was
   needed for this engine; the app's approval centre also gated workflows and bulk
   messages, which are not part of this port.
4. **The app's per-project service requests and quotations.** `allowedServiceKeys`
   is threaded through the engine and the page passes an empty list, so the
   blueprint recommends nothing until the Suite has a service catalogue to
   recommend from. The blueprint's `required_services` section still renders.

## How to check it

```
npm run build          # tsc + vite, clean
npx vitest run         # 136 tests, 17 of them this port
```

To exercise it by hand: start the app, enter visitor mode, create a client project
under «مشاريع العملاء», then open «تحليل المشاريع», pick the project and press
«ابدأ التحليل». With `AI_PROVIDER=none` you get the stub's placeholders and the
banner that says so; the chain, the state machine, the blueprint and the review
are the real ones either way.

## To merge

The branch is one commit on top of `merge/stage-1`. It adds files and makes small
additive edits to nine existing ones (listed above). The database side is one new
file in `docs/merge/engine/` and a three-line change to `deploy/migrate.sh` so it
applies; no existing migration is edited, so a database that already has the port
gets these two tables on the next migrate.
