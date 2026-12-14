# The model runner

The only process that holds a provider key. The browser posts one completion to
`/ai/complete` on this service; this service checks the caller's session, checks
that the caller belongs to the company the work is for, and then calls the model
with the key from its own environment. Nothing in the app bundle, in
localStorage, or in a request the browser makes to a third party ever carries a
key — that is the whole reason this process exists.

One value decides the provider: `AI_PROVIDER`.

| `AI_PROVIDER` | What happens |
| --- | --- |
| `none` (default) | Every call is refused with `503 code: no_provider`, and the app runs its local stub and says so on the screen. |
| `openai-compatible` | Any `/chat/completions` endpoint: a hosted API or a local model. `AI_BASE_URL`, `AI_MODEL` and `AI_API_KEY` are the only things that change. |

## Two routes that cost nothing

Both are the same `openai-compatible` adapter; only the environment differs.

**A local model (no account, no key, no spend).** Run Ollama on the same machine
as the stack, pull a model that fits the hardware, and point the runner at it:

```
AI_PROVIDER=openai-compatible
AI_BASE_URL=http://host.docker.internal:11434/v1
AI_MODEL=qwen2.5:7b-instruct
AI_API_KEY=
```

`AI_API_KEY` stays empty: a local server ignores it. This is the route to take
when the work is confidential or when nothing may be spent. A 7B model is enough
for the nine-agent chain — the agents answer a JSON contract, not prose — but it
is slower than a hosted model and weaker on the blueprint's long sections.

**A free tier of a hosted OpenAI-compatible API.** Create the key in the
provider's own console, put it in `deploy/.env` on the server only:

```
AI_PROVIDER=openai-compatible
AI_BASE_URL=https://<provider>/v1
AI_MODEL=<a model the free tier covers>
AI_API_KEY=<the key>
```

Free tiers change their model lists and limits without notice, so this file does
not name one: read the provider's current terms before promising a customer
anything. `deploy/.env` is git-ignored and is never committed; a key pasted into
a chat, an issue or a commit is a key that has to be revoked.

## The cap we hold

`AI_DAILY_CALL_BUDGET` (default `100`) is a count of model calls per company per
day, taken **before** the call. The count lives in the database
(`ns_ai_usage`, written only by `ns_ai_budget_take`), so restarting the runner
does not reset it, and two runners cannot both spend the last call. When the day
is spent the runner answers `429 budget_exhausted` and never reaches the provider.

`0` means no cap, which is only sane for a local model. If the budget cannot be
read at all, the call is refused — an unreachable count is not a licence to spend.

## The contract

`POST /ai/complete`, `Authorization: Bearer <supabase access token>`, body
`{org_id, system, user, schema?}`.

| Answer | Meaning |
| --- | --- |
| `200 {ok, json, raw, provider, model, stub:false}` | one completion; `json` is the parsed answer, `raw` the model's own text |
| `401 unauthorized` | no session, or a token that does not verify against `JWT_SECRET` |
| `403 not_a_member` | a valid session, but not a member of `org_id` |
| `503 no_provider` | this deployment has no provider configured; the app falls back to its stub |
| `429 budget_exhausted` | the company has used its day's calls; `{limit, used}` says how many |
| `503 budget_unavailable` | the count could not be read, so nothing was spent |
| `413 prompt too large` | over `AI_MAX_INPUT_CHARS` (default 60 000) |
| `502` | the provider failed or timed out; the message is truncated and never contains the key |

`GET /ai/health` answers `{ok, provider, model, configured}` and never echoes the
key.

## Proving it without spending anything

```
node tests/ai/runner.mjs
```

Starts a fake provider and a fake PostgREST, then requires: no session is 401 and
never reaches the provider; a non-member is 403; no provider is 503 with
`no_provider`; a member gets one parsed completion marked `stub: false`; the key
reaches the provider in its own header and never appears in the request body.
No key, no network, no spend. It also spends a one-call budget and requires the
next call to be refused with `budget_exhausted` **before** the provider is
reached — the count in the fake PostgREST goes up once per call, so the assertion
is about ordering, not just the status code.

`tests/sql/ai-budget.sh` proves the database side: the third call of a two-call day
is refused, another company has its own budget, the count is a row so a fresh
session still sees it, a cap of `0` means no cap, and a caller outside the company
cannot spend its budget.
