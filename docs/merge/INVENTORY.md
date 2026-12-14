# The merge inventory

Every feature that exists in either app, whether it is in the merged app today,
and for anything missing the reason. Built on 14 Dec 2026 from the port
migrations (`docs/merge/port/001`–`068`), the router (`src/router/router.ts`), the
source (`src/`), the business app's specification (`docs/merge/source-spec/`,
commit `bc64900`) and its acceptance list (`06-acceptance.md`, 70 statements).

Three statuses, and nothing in between:

- **present** — a screen and a write path exist in the merged app.
- **waiting on work** — the pieces exist (a table, a function) but something a
  person uses is missing, and the missing piece is named.
- **closed by decision** — not built on purpose, with the decision and its reason.

**The short answer to «is the merge finished or merely quiet»:** every screen the
merged app routes exists and is wired, and 12 of the 20 tables that came over from
the business app are read by nothing in `src/` — a schema without a screen. Two
more are operator tier, unused by design rather than forgotten. §5 is
that list. The merge is quiet, not finished.

Where I checked a claim by reading the code or the schema, the evidence is the
path. Where I did not re-test a behaviour end to end in the merged app, the row
says **not re-tested** — the schema and the screen exist, the behaviour has not
been proven here.

## 1. The merged app's screens

All 23 are routed in `src/router/router.ts` and each has a module in `src/modules/`.

| Route | Module | From | Status |
|---|---|---|---|
| dashboard | dashboard | Suite | present |
| pos | pos | Suite | present |
| sales | sales | Suite + business app's invoice flow | present |
| etax | etax | Suite | present (live submission never enabled) |
| purchaseOrders | purchases | Suite | present |
| purchases | purchases | Suite | present |
| inventory | inventory | Suite | present |
| partners | partners | Suite | present |
| crm | crm | Suite | present |
| hr | hr | Suite | present |
| workshop | workshop | Suite | present |
| projects | projects | business app's tasks | present |
| quotations | quotations | business app | present |
| analysis | analysis | business app (nine agents, blueprint) | present |
| services | catalogue | business app | present |
| pipeline | pipeline | business app (client projects) | present |
| reminders | reminders | Suite + business app's collection reminders | present |
| accounting | accounting | Suite | present |
| reports | reports | Suite + business app's aging | present |
| bi | bi | Suite | present |
| calendar | calendar | Suite | present |
| settings | settings | Suite | present |
| team | team | Suite | present |

## 2. The business app, module by module

The right-hand column is the acceptance list's own numbering, so a reader can go
from a line here to the statement it came from.

### Projects and the analysis

| Feature | Status | Evidence / what is missing |
|---|---|---|
| Project brief, draft and submit | present | `src/modules/projects/`, `ns_analysis_runs` (`026_analysis.sql`) |
| Nine-agent analysis, one agent per call | present | `src/modules/analysis/engine/`, 17 engine tests |
| Progress `round(completed/9 × 90)`, 100 at blueprint | present | `engine/run.ts` |
| A failed agent stops the chain and can be retried | present | `engine/run.ts` `retryFrom` |
| Blueprint assembled from fifteen sections, reviewed | present | `engine/blueprint.ts`, `ns_blueprints` |
| Staff approve or reject a blueprint | **waiting on work** | the review decision exists in the engine; there is no staff tier to review it (see §4) |
| Project activity history | **waiting on work** | the reader and the invoice writer exist (see Activity below); a project has no writer yet, and `ns_project_activitys` is still unread — `ns_aud_activity` is the survivor |

### Quotations

| Feature | Status | Evidence / what is missing |
|---|---|---|
| Quotation with its own number series and status enum | present | `ns_quotations` (`001_tables.sql:300`), route `quotations` |
| Tax line from the company rate, none when the rate is 0 | present | `ns_quotations` totals, `src/lib/accounting.ts` |
| Accept / reject / request changes with a note | present | `quotations` module |
| Accepting issues an invoice with the same reference | **not re-tested** | both documents exist; the flow across them is not proven in the merged app |
| Accepting creates a subscription when there is a monthly amount | **waiting on work** | `ns_subscriptions` exists (`001_tables.sql:372`) and nothing in `src/` reads it: no route, no screen |
| Revising bumps the revision and clears the approval | **not re-tested** | `ns_quotations` carries the columns |

### Invoices, money and receivables

| Feature | Status | Evidence / what is missing |
|---|---|---|
| Invoice documents with lines, VAT and totals | present | `ns_invoice_docs`, `007_invoice_writes.sql`, `059_invoice_vat.sql` |
| Collection as a document, capped by what is owed | present | `055`–`058`, `064_sales_collection.sql` |
| Bank reconciliation of collections | present | `ReconcilePanel.tsx`, `058_payment_reconcile.sql` |
| Receivables aging in buckets, pinned to an as-of date | present | reports tab «أعمار الديون», `src/lib/receivables.ts` |
| Money summary (collected, outstanding, overdue) | present | reports + dashboard |
| E-invoice document generation (no submission) | present | `src/lib/etax/`, `etax` route |

### Collection reminders

| Feature | Status | Evidence / what is missing |
|---|---|---|
| The ready sentence with the amount, reference and days | present | `src/modules/reminders/` |
| A manual send records text, number, sender, status and an audit entry | **not re-tested** | the screen exists; the transport record is not proven here |
| The scheduled pass, with a repeat window | present | `deploy/reminders.sh` + `REMINDER_INTERVAL_SECONDS` |
| A paid invoice is never chased | **not re-tested** | the filter is in the screen |
| Renewal reminders once per subscription per day | **waiting on work** | needs subscriptions, which have no screen |

### Attachments and files

| Feature | Status | Evidence / what is missing |
|---|---|---|
| Attach a file to a record, list and delete it | present | `AttachmentsPanel.tsx`, `files-api/`, SeaweedFS |
| One door to the bucket: session, company, size cap | present | `deploy/files-api`, health check asserts the 401 |
| Readable by the company, refused to another and to anonymous | present | `files-api` + `ns_files` policies |
| Arabic file names survive the upload | **not re-tested** | accepted by the door; not proven through the UI |

### Share links

| Feature | Status | Evidence / what is missing |
|---|---|---|
| A public link per record, no session needed | present | `src/share.ts`, `share.html` |
| Client approves by typing a name; name, time, revision kept | present | `ns_share_approve` |
| A second approval does not overwrite the first | **not re-tested** | the RPC exists |
| After an edit the current version reads unapproved | **not re-tested** | revision columns exist |
| A revoked link stops working | **not re-tested** | the token row is checked by the RPC |

### Activity, notifications, search, imports

| Feature | Status | Evidence / what is missing |
|---|---|---|
| A record's own history, visible to whoever sees the record | **present for invoices** | `RecordHistory.tsx` reads one record's rows (`backend.activityForRecord`, filtered by `ref`); `069_record_history_writer.sql` writes a row when money is collected, and the collection gate proves it. Other records have no writer yet — the tab is honest and empty for them |
| A company-wide activity feed | **closed by decision** | see §4, deliberate non-goal |
| Notification switches per topic, off stored only | present | `ns_biz_notifications`, `041_notifications_insert.sql` |
| Workspace search across the company | present | `GlobalSearch` in the topbar (Ctrl K) |
| CSV import of items and clients, with bad rows reported | **waiting on work** | only the full JSON backup import exists (`SettingsPage.tsx:149`); the business app's CSV reader and writer were not ported |
| Platform catalogue stays out of a company's import | present | the catalogue is `ns_catalog_products`, separate from the company's own product rows |

### Company, team, settings, access

| Feature | Status | Evidence / what is missing |
|---|---|---|
| Company name, tax number, currency, tax rate | present | settings → «بيانات الشركة» |
| Company logo set, replace, remove | **waiting on work** | no logo field or uploader in the merged settings; files can be uploaded, so the storage half exists |
| Team, roles and permissions | present | route `team`, `024_role_reads.sql`, `src/lib/permissions.ts` |
| Invite a member | present | `team` module |
| Goals | **waiting on work** | `ns_business_goals` exists (`001_tables.sql:71`); no screen reads it |
| Tasks create / update / delete, no due date allowed | present | route `projects` |
| Password sign-in, reset, session revoke | present | Supabase Auth (`deploy/docker-compose.yml` `auth`) |
| TOTP second factor | **waiting on work** | not present; the business app had it, the merged app relies on the auth server |
| Email verification and mail transport | present | GoTrue mailer (`GOTRUE_MAILER_AUTOCONFIRM` off switches it on) |
| Platform staff acting across companies | **waiting on a decision** | no staff tier exists; the merged product has licensing (`src/lib/license.ts`) instead. Whether an operator needs to act inside a customer's company is a product decision, not a port task |

### Business-app modules with no screen in the merged app

| Feature | Status | Why it is missing |
|---|---|---|
| Automation / workflows | **waiting on work** | `ns_workflows`, `ns_workflow_steps` and `ns_workflow_runs` exist from the port; nothing runs them and no screen edits them |
| Approval centre | **waiting on work** | `ns_approval_requests` exists; purchase-order and payroll approvals live inside their own screens, and nothing reads the shared table |
| Integrations | **waiting on work** | `ns_integrations` exists; there is no connector, no screen, and the business app's SSRF rule has no equivalent here |
| Subscriptions (recurring plans) | **waiting on work** | table only (§2 Quotations) |

## 3. The Suite's own modules

These came from the base app and are present with their write paths and gates:
POS with shifts and a server-side close (`009_shift_close.sql`), sales and purchase
invoices, e-invoice documents, purchase orders with partial receipt and returns
(`060`–`063`), inventory with stock as rows per product per branch (`011`, `014`),
partners, CRM leads, HR (employees, payroll runs, attendance, advances, leaves —
`016`, `017`, `030`), work orders with delivery (`047`), quotations, services
catalogue, client projects pipeline, reminders, accounting (chart of accounts,
journals with a balance guard `033`, trial balance, income statement, balance
sheet, VAT, period close `054`), reports, BI, calendar, team and permissions,
settings, and the desktop shell (`src-tauri`).

## 4. Gaps, and what kind each one is

### Closed by decision

- **A company-wide activity feed.** Decided 14 Dec: the history goes on the record,
  and a feed hands every manager a running list of everything everyone did, needs a
  permission model nobody has designed, and invites «who can see whom» in a product
  sold to other companies. Not a backlog item. See `product-gaps.md`.

### Waiting on work, in the order I would take them

1. Record-level history for records other than the invoice: the tab and the reader
   exist, and only collections write a row so far.
2. Subscriptions screen — an accepted quotation already creates the row.
3. Automation: nothing runs the ported `ns_automations` rows.
4. Approval centre, if the two in-screen approvals are not enough.
5. Company logo.
6. CSV import for items and clients.
7. TOTP second factor.
8. Integrations, with the SSRF rule the business app had.

### Waiting on a decision

- **Platform staff.** The business app had an operator tier that could act inside a
  company. The merged product has licensing instead. Whether an operator needs to
  act inside a customer's company changes the permission model, so it is a decision
  before it is work.

## 5. Tables that were ported and that nothing reads

The sharpest measure of whether the merge is finished or merely quiet: 20 tables
came over from the business app, and **12 of them have no reference anywhere in
`src/`**; two more are operator tier and unused by design. The schema is there, the policies are there, the rows are there if they
were migrated, and no screen or loader asks for them.

| Table | What it was for | Referenced in `src/` |
|---|---|---|
| `ns_workflows`, `ns_workflow_steps`, `ns_workflow_runs` | automation: a workflow, its steps, its runs | none |
| `ns_approval_requests` | the cross-module approval queue | none |
| `ns_integrations` | connected services | none |
| `ns_subscriptions` | recurring plans created when a quotation is accepted | none |
| `ns_business_goals` | goals with target, current and unit | none |
| `ns_service_requests` | the client's request that a quotation answers | none |
| `ns_invoice_reminders` | the record of a collection reminder sent | none |
| `ns_project_activitys` | a project's own history | none |
| `ns_billing_invoices` | **operator tier** — the licensing platform's billing (see §6) | none by design |
| `ns_platform_settings` | **operator tier** — settings of the product that sells Madar | none by design |
| `ns_business_profiles` | the customer's business profile | none |
| `ns_catalog_products` | the platform's own product catalogue | none |

Read and used: `ns_projects`, `ns_biz_tasks`, `ns_services`, `ns_biz_notifications`,
`ns_aud_activity` (loaded by `backend.ts:830` and rendered by nothing — see the
decision), and every table the Suite itself owns.

Two of those rows are not gaps. `ns_billing_invoices` and `ns_platform_settings`
belong to the operator tier — the product that sells Madar — so they are unused by
the tenant app **by design**, which is a different sentence from forgotten. See §6.

`ns_audit_logs` is gone: decided 14 Dec, `ns_aud_activity` is the survivor because
every screen writes it and the app already loads it, and `068_one_audit_log.sql`
backfills the old table into it and drops it. It refuses to drop a table it could
not fully carry, so the merge cannot lose the record of what happened in the old
app; `tests/sql/audit-log.sh` proves the row, its actor, its action, its record and
its detail survive, and that a second run copies nothing twice.

## 6. The operator tier is a boundary, not a backlog row

Decided 14 Dec: the licensing platform is real and part of the plan, so
`ns_billing_invoices` and `ns_platform_settings` are kept and declared operator
tier. They belong to the product that sells Madar, not to the app a company signs
into, and **no query in the tenant app may touch them**. If the licensing platform
is not built yet, they are unused by design.

That is also the answer to the staff question in §4: the operator acts through the
licensing product, not by becoming a member of a customer's company. The two tiers
share a database and nothing else, and any future screen that needs to cross the
boundary needs its own decision rather than a policy tweak.

## 7. What this inventory does and does not claim

It claims: every route in the merged app exists and has a module; every port
migration is listed in `docs/merge/port/`; the tables named above exist; the
screens named above exist.

It does not claim: that a flow spanning two modules works end to end. The rows
marked **not re-tested** are the ones where both ends exist and I did not prove the
middle. Those are the first thing to check before anyone calls the merge finished —
the inventory can tell you what is present, not what is correct.
