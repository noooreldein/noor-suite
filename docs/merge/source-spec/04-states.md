# 4. State machines

Each machine lists its states, the allowed transitions, who may trigger them, and
what the transition writes. Anything not listed is refused (or simply impossible
through the app's screens); no transition is allowed to skip a state.

## 4.1 Project — `projects.status`

`draft` → `submitted` → `analyzing` → `completed`; `analyzing` → `needs_input`;
any → `archived`.

| transition | who | what it writes |
|---|---|---|
| create as draft | the account that creates it | `status = draft`, progress 0, code, currency, language |
| save draft → submitted | the project owner | `status = submitted`, `submitted_date`, a "submitted" activity |
| start analysis | the project owner | `status = analyzing`, `analysis_started_date` (only if empty), a "analysis started" activity; creates the nine agent runs if none exist; does nothing extra while a run is `running` |
| analysis finishes | the system (when the blueprint is generated) | `status = completed`, `progress = 100`, `completed_date` |
| archive | owner/admin | `status = archived` |

`project.stage` is independent of status: `idea` → `research` → `prototype` →
`operating`, edited by the owner. `progress` = `round(completed agents / 9 × 90)`
while analysing, 100 on completion.

## 4.2 Agent run — `agent_runs.status`

`pending` → `running` → `completed`; `running` → `failed`; `failed` → `running`
(retry). Also declared: `queued`, `requires_input`, `awaiting_review`.

| transition | who | what it writes |
|---|---|---|
| create | start analysis | one row per agent, ordered, each depending on the previous |
| pending → running | the project owner (run next / retry) | `started_date`, `attempts + 1` |
| running → completed | the system | `summary`, `output` (JSON), `completed_date`, project progress, an "agent completed" activity |
| running → failed | the system | `error`, `completed_date`, an "agent failed" activity; the run stops the pipeline until retried |

One pipeline per project: a second start while anything is `running` returns
`busy` and creates nothing.

## 4.3 Blueprint — `blueprints.status`

`draft` → `in_review` → `approved` | `rejected`. Generated with `in_review`.

| transition | who | what it writes |
|---|---|---|
| generate | the project owner (after the agents) | the report body, `status = in_review`, `version`, confidence, the project to `completed` |
| approve | staff | `status = approved`, `approved_date`, an activity, a notification to the customer |
| reject | staff | `status = rejected`, `review_note`, an activity, a notification |

## 4.4 Service request — `service_requests.status`

`submitted` → `in_review` → `quoted` → `approved`; `quoted` → `rejected`;
anything → `cancelled`.

| transition | who | what it writes |
|---|---|---|
| submit | the customer (from the services screen) | `submitted`, the requested keys and names, a "service request" activity, a notification to the team |
| quote | staff (`createQuotation`) | `quoted`, a quotation row, an activity, a notification to the customer |
| accept | the customer's quotation decision | `approved` |
| reject | the customer's quotation decision | the quotation goes `rejected`; the request keeps `quoted` unless cancelled |

## 4.5 Quotation — `quotations.status`

`draft` → `sent` → `accepted` | `rejected` | `changes_requested`; `changes_requested`
→ `sent` (on revision); `sent` → `expired` (declared, not automated).

| transition | who | what it writes |
|---|---|---|
| create | staff | `sent` with revision = previous count + 1 for that request, reference, items, totals, tax, history entry "sent" |
| accept | the quotation's owner or staff | `accepted`, `decided_date`, `decision_note`, history; the service request → `approved`; an invoice; a subscription when there is a monthly amount; a notification |
| reject | the quotation's owner or staff | `rejected`, same bookkeeping, no invoice |
| request changes | the quotation's owner or staff | `changes_requested` with the note, a notification to the team |
| revise | staff | `revision + 1`, new items and totals, back to `sent`, approval cleared, history "revised" |
| approve through a share link | anyone holding the link, by name | `accepted` (only from `sent` or `changes_requested`), `approved_name`, `approved_at`, `approved_revision`, a snapshot in `share_approvals`, an audit entry |

An invoice exists only after an accept; a revision after an accept does not delete
or alter that invoice.

## 4.6 Invoice — `invoices.status`

`unpaid` → `paid`; `unpaid` → `void`; `void` is terminal.

| transition | who | what it writes |
|---|---|---|
| issue | the system, on quotation accept | `unpaid`, reference = the quotation's, `subtotal`, `tax_rate`, `tax_amount`, `amount`, `monthly_amount`, `due_date` (14 days after issue), a note about the payment arrangement |
| mark paid | staff (payments screen) | `paid`, `paid_date` |
| void | staff | `void` |

Amounts, rate and reference never change after issue. The aging report ignores
`paid` and `void`.

## 4.7 Subscription — `subscriptions.status`

`active` → `paused` → `active`; `active` → `cancelled`. `payment_plan`: `full` or
`installment`, fixed at creation.

| transition | who | what it writes |
|---|---|---|
| create | the system, on quotation accept, when there is a monthly amount | `active`, `monthly_amount` (with tax), `renewal_date` one month out, `quotation_id`, `payment_plan` |
| reminder | the renewal pass | `last_reminder_date = today`, a notification |
| pause / resume / cancel | owner or admin | the status |

## 4.8 Task — `tasks.status`

`todo` ↔ `in_progress` ↔ `blocked` ↔ `done`; any of them is reachable from any
other in the board and the list.

| transition | who | what it writes |
|---|---|---|
| create | any member | `todo` by default, `source = manual` (or `workflow` when a workflow created it), the company |
| move / edit | the creator, or anyone holding the delete permission for delete | status, priority, assignee, due date |
| delete | the creator if they hold delete, staff always | the row is removed; the record API writes an audit entry |

## 4.9 Membership — `company_memberships.status`

`invited` → `active` → `removed`.

| transition | who | what it writes |
|---|---|---|
| invite | owner/admin/manage | `invited`, role, starting permissions for that role, the account is created, an audit entry |
| activate | the invited person, on their first visit | `active` |
| change role | owner/admin/manage | the new role; an owner role can only be handed over by the owner; the owner keeps the owner role; nobody changes their own role |
| change permissions | owner/admin/manage | the three switches; the owner row is refused; an admin's row only by the owner; nobody changes their own row |
| remove | owner/admin/manage | `removed`; removed rows disappear from team and permissions screens |

## 4.10 Approval request — `approval_requests.status`

`pending` → `approved` | `rejected` | `changes_requested`; `pending` → `expired`;
`approved` → `executed` | `failed`.

| transition | who | what it writes |
|---|---|---|
| create | a workflow, an agent, or staff | `pending` with a payload, its hash, a risk level and the source |
| decide | owner/admin of the company, or staff | the decision, the decider, the note, the decided date |
| execute / fail | the system after an approval | the execution result |

A decision on anything but `pending` is refused.

## 4.11 Workflow and run

`workflows.status`: `draft` → `published` → `active` ↔ `paused` → `archived`.

`workflow_runs.status`: `running` → `waiting_approval` → `running` → `completed`;
`running` → `failed`; anything → `cancelled`.

`workflow_steps.status`: `pending` → `running` → `completed` | `failed` |
`waiting_approval`; `pending` → `skipped`.

| transition | who | what it writes |
|---|---|---|
| run | owner/admin | a run with the workflow's version and trigger, one step per node |
| advance | owner/admin | the next step runs; a step that needs approval parks the run in `waiting_approval` |
| retry | owner/admin | a failed step is re-run, `attempt + 1` |
| cancel | owner/admin | the run and its remaining steps stop |

## 4.12 Notification and reminder records

A notification is `unread` → `read` (clicking it, or "mark all read"). There is no
delete.

An `invoice_reminders` row is written once per send and never changes: `sent`,
`queued` or `failed` describes that attempt only. A later send writes a new row.

An `attachments` row is created or removed; there is no edit.

A `share_links` row is `active` → `revoked`; a revoked link never becomes active
again (a new link is a new token).
