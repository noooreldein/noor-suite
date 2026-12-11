# 2. Screens

Every screen in the app, with what it is for, what it shows, and what each action
does. Screen paths are the router paths. "Record API" means the browser reading
or writing through `/api/entities/:entity`, which applies the row rules as the
signed-in person.

## 2.1 Auth screens (no session)

| screen | fields | actions and effects |
|---|---|---|
| `/login` | email, password | sign in. Wrong credentials: one message, no hint which half. Unverified account: refused, offers the verify screen. TOTP account: sends you to `/mfa` with a challenge, no session yet. |
| `/register` | full name, email, password (min 8) | creates the account unverified and sends a 6-digit code; the code screen follows. In non-production the code is also returned in the response as `dev_code`. |
| verify (inside register) | 6-digit code | marks the email verified and issues a session. "Resend" issues a fresh code and invalidates the old one. |
| `/forgot-password` | email | always answers "sent", whether or not the account exists; a real account gets a 6-digit code. |
| `/reset-password` | code, new password | redeems the code once and sets the password; the old password stops working immediately. |
| `/mfa` | 6-digit TOTP code | verifies the challenge and issues the session. |

## 2.2 Customer workspace

### `/dashboard` — the home screen
Shows four project counters (active, completed, pending requests, total), the
money block (collected, outstanding with overdue count, monthly commitment,
renewing soon) from `moneySummary`, the project list, and recent activity.

- Without the money permission the money block is replaced by a plain sentence
  saying the account does not have it. It never shows zeros in place of real
  numbers.
- The money block reads invoices and active subscriptions of the company only.

### `/projects` — all projects
Filter chips by status (all, draft, submitted, analyzing, needs input, completed,
archived), a card per project with name, code, stage, progress bar, last activity,
and a link to the project. "New project" opens the brief form.

### `/projects/new` — the brief
Fields: project name, the idea, industry, organisation type, target audience,
geographic market, business objectives, current stage (idea / research /
prototype / operating), available budget (optional), existing website, existing
brand identity, existing social accounts, services of interest (multi-select from
the catalogue), additional requirements, documents (uploads).

Actions: **Save draft** (status `draft`) and **Submit for analysis** (status
`submitted`, writes the "submitted" activity). On create the app stamps a
`code` of the form `MDR-XXXXXX` (six characters from the timestamp, uppercase),
the company currency, the interface language, progress 0.

### `/projects/$projectId` — one project
Header with name, code, stage badge, progress, and the actions: share a read-only
link, back to all projects, AI workspace. Panels: project summary (industry,
market, stage, audience, budget, website, timeline), and **Activity history** as a
timeline grouped by day — an icon and colour per activity type, the actor under
each line, a relative time ("قبل 3 ساعة"). Unknown activity types fall back to a
neutral icon instead of rendering blank; an empty history says so.

### `/projects/$projectId/workspace` — the nine-agent analysis
Lists the agents in order with their status, output summary, attempts, and the
per-agent output when expanded. Actions: **Start analysis** (creates the nine
runs, sets the project to `analyzing`, writes the "analysis started" activity),
**Run next agent** (advances one agent), **Retry** on a failed agent. Progress on
the project is `round(completed / 9 * 90)`, so it reaches 90 during analysis and
100 only when the blueprint is produced.

Starting twice does nothing extra: while any run is `running` the call returns
`busy` and creates no second pipeline. That guard exists because a double click
would otherwise spend AI credits twice.

### `/projects/$projectId/blueprint` — the business blueprint
The generated report: title, sections, financial scenarios, roadmap, recommended
services, assumptions, limitations, sources, confidence. Staff see **Approve** and
**Send back for review** with a note; the customer sees the status and the note.
Approving writes the approved date and the activity; the customer is notified
(unless the company switched project reports off).

### `/projects/$projectId/workflow` — Workflow Studio
A node editor for the project's operating process: nodes (trigger, condition,
action) with a title, an action type, a note and an assignee, edges between them,
a category, and a name. Actions: save a draft, publish, run. Saving keeps the
diagram; running it creates a `WorkflowRun` and one `WorkflowStep` per node.

### `/tasks` — tasks and the board
Two views over the same rows: a list and a kanban board (todo / in progress /
blocked / done) with drag between columns. Fields: title, description, status,
priority, assignee name, due date, project. Actions: create, edit, delete, and
bulk actions on the board (select several, then move or delete). A task with no
due date is accepted. Bulk delete goes through `deleteTask` per row, so the delete
permission applies to each.

### `/automation` — workflows
Lists the company's workflows with status and version, templates to start from
(order processing, customer, inventory, support, reporting, other), and the runs
with their steps. Actions: create from template, edit, publish, run, advance a
run, retry a run, cancel a run, inspect a run's steps.

### `/approvals` — approval center
Lists approval requests (pending, approved, rejected, changes requested, expired,
executed, failed) with source, risk and payload. Actions: approve, reject, request
changes, with a note. A decision is recorded with who and when; a decision on an
approval that is not pending is refused. Staff decide on customer approvals;
owners/admins decide on their own company's.

### `/integrations` — integrations
Cards per provider (Shopify, WooCommerce, Google Sheets, WhatsApp, email, custom
API) with status (disconnected / connected / error). Fields: provider, base URL,
auth type (api key, OAuth2, basic, webhook), credentials, webhook path. Actions:
save, test connection, disconnect, delete. Testing a URL that resolves to a
private, loopback, link-local or reserved address is refused (SSRF guard), and the
refusal is what `tests/ssrf.test.mjs` pins.

### `/company` — the company
Left: the business profile (what the company does, target market, business model,
products, channels, processes, website, employees, notes). Right: company data
(name, legal name, industry, size, country, currency, tax rate, website, logo),
automatic collection reminders (on/off, start after N days late, repeat every M
days), notification switches per topic, the team list with invite and role
change, and goals (title, category, target, current, unit, deadline, priority,
status).

Effects worth naming: saving the company writes an audit entry; the tax rate is
0-100 and only an owner or admin may change it; inviting a person creates their
account and an `invited` membership; the logo upload goes through the file route
and is shown in the workspace header instead of the Madar mark.

### `/reports` — blueprints
Every blueprint of the company with its review status, confidence and date, and a
link to the project.

### `/services` — the catalogue
The platform's service catalogue grouped by category, with billing (one-time or
monthly), price, and the project the client wants them for. Actions: choose
services for a project and **Request these services**, which creates a
`ServiceRequest` (`submitted`) and notifies the team.

### `/quotations` — quotations
One card per quotation: reference, project, status, date, the line items with
billing and price (and the installment alternative when set), the timeline, the
notes, the revision number, the totals with the tax line, and the invoice/attachment
sections. Actions per quotation: **Accept**, **Request changes** (with a note),
**Decline**, **Share a read-only link**, **Attach a file**, and — for staff — the
ability to revise it.

When a quotation has been approved through a share link the card shows
"اعتمده <name> · <time> · النسخة N", and says when the current revision is newer
than the approved one.

### `/invoice/$invoiceId` — the printable invoice
The document itself: company logo and name, invoice reference, issue and due
dates, status, billed-to, the line items, subtotal, tax line when the rate is
above zero, total, note, and the footer. The print button opens the browser's
dialog; the print stylesheet hides the app chrome. Below the document, outside the
printed page, the attachments panel.

### `/subscriptions` — ongoing plans
Active plans with monthly amount, next renewal, status, and the invoices behind
them. Opening the screen calls `checkRenewals` for a 7-day window.

### `/receivables` — aging
Four bucket cards (0-30, 31-60, 61-90, 90+), the grand total with client and
invoice counts, then one row per client with their total, how much of it is
actually late, and their split across the buckets. Opening a client lists its
invoices with due date, days late and bucket. Each invoice row carries a
**WhatsApp reminder** button that opens the exact text, the client's number, and
a send button, plus the last reminder (when, by whom, status).

### `/notifications` — updates
The person's notifications, newest first, with a dot for unread, the title,
message, and time. Actions: mark one read (clicking it), mark all read. Empty
state when there is nothing.

### `/search` — workspace search
One box; results grouped by projects, tasks, quotations, invoices, subscriptions
and team, inside the company only. Every group shows a count and up to a few rows
with a link.

### `/activity` — activity log
The company's recorded changes, newest first, grouped by day, with the action said
in Arabic or English ("أنشأ مهمة", "عدّل الشركة"), who did it, which record, and
how long ago. Filters: search, action, record, person, source (app / automation /
AI agent / system), and a date range. "Load older changes" pages. Only owners and
admins read it.

### `/permissions` — roles and permissions
One row per member: name and email, role select, and the three switches (money,
delete, manage). The owner and admins are locked and say so. A switch change saves
immediately and is recorded in the activity log. An account without the manage
permission sees a plain refusal instead of the table.

### `/settings` — your account
Profile (full name, email read-only, save), password (current, new, repeat, with
the rule that other devices are signed out), language (Arabic / English, applied
instantly and remembered), and the session block with sign out.

## 2.3 Staff screens (`/admin/*`)

| screen | what it does |
|---|---|
| `/admin` | overview counters: projects, customers, pending requests, quotations, revenue |
| `/admin/projects` | every project across companies, with stage, progress, customer and a link |
| `/admin/customers` | every company with its owner, size, status and totals |
| `/admin/pricing` | service requests waiting for a quotation, and the quotation builder: pick services, set prices and billing, an installment option, a timeline and notes; sending creates the quotation and marks the request `quoted` |
| `/admin/quotations` | every quotation, with revise and re-send |
| `/admin/services` | the catalogue: create, edit, activate/deactivate, price |
| `/admin/subscriptions` | every active plan across companies |
| `/admin/payments` | invoices with status and paid date, marking paid |
| `/admin/reports` | blueprints waiting for review and the review actions |
| `/admin/team` | platform accounts |
| `/admin/monitoring` | agent runs across projects with status, attempts and errors |
| `/admin/settings` | platform settings (key/value) |

## 2.4 Public screen

`/share/$token` — the read-only page for someone without an account. Arabic,
printable, no app chrome and no session. A project shows its name, idea, stage,
progress, the last updates and its invoices with status. A quotation shows the
company header, the line items, totals with tax, timeline, notes, revision, and
either the approval block (name, time, approved revision, plus the approved
version when the current one is newer) or the approval form: a name field and one
button. An inactive token shows "هذا الرابط غير فعّال" and nothing else.
