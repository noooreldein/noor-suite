# MADAR (business app) — functional specification

This is the source of record for the business app as it stands at commit `bc64900`
(35 tables, 50 server functions, 118 tests in 22 files). It describes what the
product does, not how the code is arranged, so the port into Madar Suite can be
checked line by line.

The merged app is done when every statement here is true there.

## How to read it

| file | covers |
|---|---|
| [01-access.md](01-access.md) | who exists, how they sign in, what a role and a permission allow, how companies are separated, what the public link can see |
| [02-screens.md](02-screens.md) | every screen: purpose, fields, actions, and what each action changes |
| [03-rules.md](03-rules.md) | the rules that are not visible in a screen: numbering, tax, rounding, gates, locks, imports, reminders, aging, approvals, audit |
| [04-states.md](04-states.md) | every state machine and its allowed transitions, with who may trigger each |
| [05-edge-cases.md](05-edge-cases.md) | the cases that already broke once, the rule that came out of them, and the test that pins it |
| [06-acceptance.md](06-acceptance.md) | the acceptance list: one testable statement per line, with the test that proves it today |

Conventions: amounts are EGP unless the company currency says otherwise; dates are
shown in the viewer's locale (Arabic by default); "staff" means a Madar platform
admin (`app_users.role = 'admin'`), never a company admin.

## The modules

Sales and collection (the reason this app exists):

1. **Projects** — brief, nine-agent analysis, blueprint, activity history.
2. **Quotations** — built by staff from a service request, decided by the client,
   revisable, approvable through a public link.
3. **Invoices** — issued when a quotation is accepted, printable, exportable.
4. **Receivables aging** — who owes what, how late, in buckets.
5. **Collection reminders** — the ready WhatsApp sentence, manual or scheduled.
6. **Attachments** — a PDF or photo on a quotation or an invoice.
7. **Share links** — read-only public page per project and per quotation.

Supporting modules: tasks, automation (workflows), approvals, integrations,
subscriptions, services catalogue, reports, search, activity log, notifications,
company profile, team and permissions, account settings.

## What is not in this app

- No installments, cheque cycle, bank matching, staged invoicing, project
  templates or project profitability: they were queued and paused before the
  merge decision. Do not look for them.
- No real AI provider configured by default: `server/ai.mjs` answers with a
  schema-shaped stub unless `AI_BASE_URL` and friends point at a compatible
  endpoint.
- No scheduler process: the two scheduled passes (invoice reminders, renewal
  reminders) run when a screen calls them. The Suite must supply the cron.

## Where the tests live

`tests/*.test.mjs`, one file per area, run with `npm test` against a real
Postgres. Each acceptance line in 06 names the file it comes from.
