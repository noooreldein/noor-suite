# 6. Acceptance list for the port

One testable statement per line, grouped by module, each with the test that proves
it in this app today. The merged app is done when every line is true there. Where
a line has no test, it says so — those are the lines to check by hand.

## Access and tenancy

| # | statement | proof |
|---|---|---|
| A1 | A password is stored as a salted scrypt hash and verifies only with the right password | `auth.test.mjs` |
| A2 | A TOTP code verifies inside its window and fails outside it | `auth.test.mjs` |
| A3 | A session can be read back and revoked; a revoked or unknown token resolves to nobody | `auth.test.mjs` |
| A4 | An email code works once and expires | `auth.test.mjs` |
| A5 | An unverified account cannot sign in until it verifies | `auth.test.mjs` |
| A6 | Password reset works end to end: request, redeem, sign in with the new password | `auth.test.mjs` |
| A7 | Changing the password from inside the account needs the current one, refuses a short or identical one, kills every other session and keeps the current one | `auth.test.mjs` |
| A8 | Every server function refuses a call with no session | `authorization.test.mjs` |
| A9 | A member of another company cannot act on, or read, another company's rows through any function or the record API | `authorization.test.mjs` |
| A10 | A member cannot reach another company's row by passing its company id | `authorization.test.mjs` |
| A11 | Nothing in the other company changes after those attempts | `authorization.test.mjs` |
| A12 | A company admin is not platform staff and cannot hand out the owner role | `authorization.test.mjs` |
| A13 | Staff act across companies; a customer still sees only their own | `authorization.test.mjs` |
| A14 | The record API returns nothing of another company | `authorization.test.mjs` |
| A15 | Anonymous requests to the API are refused, and Postgres itself returns nothing without a caller identity | `rls.test.mjs` |
| A16 | A forged `created_by_id` on insert is rejected by the row rules | `rls.test.mjs` |
| A17 | An employee starts with money, delete and manage all off | `permissions.test.mjs` |
| A18 | Money off refuses the money view; on lets it through with the same numbers the owner sees | `permissions.test.mjs` |
| A19 | Delete off refuses deleting even one's own task; on lets it remove that task and not another person's | `permissions.test.mjs` |
| A20 | Manage off refuses inviting; on lets an employee invite, and the change is in the activity log | `permissions.test.mjs` |
| A21 | Nobody can edit their own membership (no self-granted money, no self-promotion) | `permissions.test.mjs` |
| A22 | The owner's row can never lose its permissions | `permissions.test.mjs` |

## Projects and the analysis

| # | statement | proof |
|---|---|---|
| P1 | A project can be saved as a draft or submitted; submitting writes the activity | `functions.test.mjs` |
| P2 | Starting the analysis creates the nine runs, sets the project to analysing, and does not create a second pipeline while one is running | `functions.test.mjs` |
| P3 | The nine-agent run completes and produces a blueprint | `functions.test.mjs` |
| P4 | Progress is `round(completed/9 × 90)` during the run and 100 at completion | `functions.test.mjs` (project status/progress assertions) |
| P5 | A failed agent stops the pipeline and can be retried | `functions.test.mjs` |
| P6 | Staff approve or reject a blueprint, and the customer is notified unless they switched reports off | `functions.test.mjs`, `notifications.test.mjs` |

## Quotations

| # | statement | proof |
|---|---|---|
| Q1 | A quotation is created only by staff, from a service request, with a reference `QTN-` + six characters | `functions.test.mjs`, `tax.test.mjs` |
| Q2 | A 14% company rate becomes a real tax line: subtotal, tax amount, total | `tax.test.mjs` |
| Q3 | A company with no rate gets no tax line and the total is the subtotal | `tax.test.mjs` |
| Q4 | Only the quotation's owner or staff can decide; accept, reject and request-changes each set their status and record the note | `functions.test.mjs`, `authorization.test.mjs` |
| Q5 | Accepting issues an invoice carrying the same reference and tax line, marks the request approved, and creates a subscription when there is a monthly amount | `tax.test.mjs`, `functions.test.mjs` |
| Q6 | Revising bumps the revision, recomputes totals, returns the status to sent and clears the approval on the record | `share.test.mjs` |
| Q7 | The quotation's own history records each decision and revision with who and when | `functions.test.mjs` |

## Invoices and receivables

| # | statement | proof |
|---|---|---|
| R1 | An invoice is issued only from an accepted quotation, with a due date 14 days after issue | `functions.test.mjs`, `tax.test.mjs` |
| R2 | Unpaid invoices land in the right bucket (0-30, 31-60, 61-90, 90+) by days late | `receivables.test.mjs` |
| R3 | Paid and zero invoices are excluded; an invoice not yet due sits in 0-30 with zero days late | `receivables.test.mjs` |
| R4 | Each client carries a total, its overdue part and its own bucket split, ordered by total | `receivables.test.mjs` |
| R5 | Invoices inside a client are ordered by lateness, newest first | `receivables.test.mjs` |
| R6 | The report can be pinned to an as-of date and is computed from due dates | `receivables.test.mjs` |
| R7 | Another company sees only its own debts, and an employee needs the money permission | `receivables.test.mjs` |
| R8 | The money summary adds up collected, outstanding, overdue, recurring and renewing, and a window is a parameter | `money.test.mjs` |
| R9 | Another company's money is never in the totals | `money.test.mjs` |

## Collection reminders

| # | statement | proof |
|---|---|---|
| C1 | The text is exactly `عليك {amount} {currency}، فاتورة رقم {reference} متأخرة {days} يوم.` with grouped amounts | `reminders.test.mjs` |
| C2 | The screen's preview shows the exact string and the number it would use | `reminders.test.mjs` |
| C3 | A manual send records text, number, sender, status and an audit entry, and writes the transport record | `reminders.test.mjs` |
| C4 | A paid invoice is never chased; another company cannot send for it | `reminders.test.mjs` |
| C5 | The scheduled pass does nothing until the owner switches it on | `reminders.test.mjs` |
| C6 | Inside the repeat window a second send is skipped; outside it the pass sends on its own, marked automatic | `reminders.test.mjs` |
| C7 | An employee without the money permission cannot remind | `reminders.test.mjs` |
| C8 | With no provider configured the message is recorded as queued and nothing is lost | `reminders.test.mjs` |
| C9 | Renewal reminders fire once per subscription per day inside the window and honour the switch | `renewals.test.mjs`, `notifications.test.mjs` |

## Attachments

| # | statement | proof |
|---|---|---|
| F1 | A PDF attaches to a quotation and comes back with its uploader and an audit entry | `attachments.test.mjs` |
| F2 | A photo attaches to an invoice, and the two records keep their own lists | `attachments.test.mjs` |
| F3 | Another company can neither list nor attach | `attachments.test.mjs` |
| F4 | A URL that is not one of this app's uploads is refused | `attachments.test.mjs` |
| F5 | The uploader or a delete-permission holder removes it; someone without neither cannot | `attachments.test.mjs` |
| F6 | An uploaded file is readable by the uploader and their colleagues, refused to another company and to anonymous callers, and readable by staff by design | `files.test.mjs` |
| F7 | Arabic file names survive the upload and are shown as typed | no test yet |

## Share links

| # | statement | proof |
|---|---|---|
| S1 | The owner mints a link and it reads with no session; asking twice returns the same link | `share.test.mjs` |
| S2 | The public payload carries no internal identifiers | `share.test.mjs` |
| S3 | Another company cannot mint a link for these records | `share.test.mjs` |
| S4 | A client approves by typing a name; name, time and revision are kept, and the audit entry is written | `share.test.mjs` |
| S5 | A second approval does not overwrite the first | `share.test.mjs` |
| S6 | A name shorter than two characters is refused | `share.test.mjs` |
| S7 | After an edit the current version reads unapproved and the approved version is still retrievable with its own totals | `share.test.mjs` |
| S8 | A revoked link stops working | `share.test.mjs` |
| S9 | A project link shows progress, the timeline and invoice status | `share.test.mjs` |

## Activity, notifications, imports, search

| # | statement | proof |
|---|---|---|
| L1 | Create, update and delete through the app leave three entries with who, what and when | `audit.test.mjs` |
| L2 | The log reads newest first and filters by action, record, person, search and date window, and pages | `audit.test.mjs` |
| L3 | Another company's log is not readable, and an employee is refused | `audit.test.mjs` |
| L4 | A company-less row is not recorded | `audit.test.mjs` |
| N1 | A missing notification switch means on; only off switches are stored | `notifications.test.mjs` |
| N2 | A switched-off topic writes nothing and a switched-back-on topic lets it through | `notifications.test.mjs` |
| N3 | A member cannot move the switches | `notifications.test.mjs` |
| I1 | The CSV reader handles quotes, commas and newlines inside a field; the writer quotes correctly and keeps Arabic readable | `import.test.mjs` |
| I2 | Items import creates then updates rows and reports bad rows by number | `import.test.mjs` |
| I3 | Clients import invites each person once and reports duplicates and bad emails | `import.test.mjs` |
| I4 | A member cannot import, and an empty file is refused | `import.test.mjs` |
| I5 | The platform catalogue stays out of a company's import and out of its quotes | `import.test.mjs` |
| X1 | Search finds things across the workspace inside the company, and one company never sees another's results | `search.test.mjs` |

## Company, team and settings

| # | statement | proof |
|---|---|---|
| G1 | A company's logo can be set, replaced and removed, and another company never sees it | `branding.test.mjs` |
| G2 | Only an owner or admin changes the tax rate, and it stays within 0-100 | `tax.test.mjs` |
| G3 | Inviting a member creates an account and an invited membership that activates on first visit | `functions.test.mjs`, `authorization.test.mjs` |
| G4 | Goals are stored, listed and removed | `functions.test.mjs` |
| G5 | Tasks can be created, listed, updated and deleted; a task with no due date is accepted | `functions.test.mjs` |

## Infrastructure

| # | statement | proof |
|---|---|---|
| T1 | With SMTP configured a verification email is actually delivered | `mail.test.mjs` |
| T2 | With no transport the mail row stays queued and the request still succeeds | `mail.test.mjs` |
| T3 | A refused connection is recorded as failed, not thrown | `mail.test.mjs` |
| T4 | A private, loopback, link-local or reserved address is refused for integrations | `ssrf.test.mjs` |
| T5 | The generated schema is reproducible from the entity definitions, every entity has a table, and every action has a policy | `schema.test.mjs` |
| T6 | Enum values from the definitions are enforced by the database | `schema.test.mjs` |
