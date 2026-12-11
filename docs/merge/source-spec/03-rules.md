# 3. Rules that are not visible on a screen

## 3.1 Numbering and references

| thing | rule |
|---|---|
| project code | `MDR-` + six characters taken from the creation timestamp in base 36, uppercased (`projects.new.jsx`). Not sequential, not unique-checked, shown as the project's eyebrow. |
| quotation reference | `QTN-` + the last six alphanumerics of the quotation id, uppercased (`quotationReference` in `src/lib/constants.js`). |
| invoice reference | **the quotation's reference**, copied on issue. Due date is 14 days after issue. An invoice is never renumbered, and two invoices from one quotation (a revision accepted twice is prevented by status) would share it by design. |
| service key | `slugKey(name_en || name_ar)` when the CSV does not give a key. |
| subscription | no reference; it carries `plan_name`, `project_name`, `quotation_id`. |

## 3.2 Tax

- One rate per company: `companys.tax_rate`, 0-100, default 0. Only an owner or
  admin (or staff) may change it, and the validator refuses anything outside
  0-100.
- The rate is copied onto the quotation **at creation** and onto the invoice **at
  issue**. Changing the company rate later never rewrites an existing quotation or
  invoice. This is why a rate change "shows up on the next quotation, not on old
  ones".
- Quotation: `subtotal` = sum of one-time line prices; `tax_amount` =
  `round2(subtotal × rate / 100)`; `total` = `round2(subtotal + tax_amount)`.
  Monthly lines are summed separately into `monthly_total` and carry no tax line
  on the quotation.
- Invoice: `subtotal`, `tax_rate`, `tax_amount` copied; `amount` = the quotation
  total (tax included).
- Subscription created on acceptance: `monthly_amount` = `round2(monthly_total +
  installment_monthly)`, and `tax_amount` = `round2(monthly_amount × rate / 100)`.
- A rate of 0 produces no tax line anywhere: the total is the subtotal and the
  screens omit the row rather than printing zero.

## 3.3 Rounding and money

- Every computed amount passes through `round2` (two decimals) before it is
  stored: tax, totals, monthly amounts, aging buckets, per-client totals.
- Postgres returns numeric columns as strings; the API converts them to numbers
  for every consumer. Any comparison or addition in the merged app must do the
  same, or 1000 + "500" becomes "1000500".
- Currency is per company (`companys.currency`, default EGP) and copied onto
  quotations, invoices and subscriptions. Money is never converted between
  currencies anywhere in the app.
- The aging report and the money summary group by company currency and assume one
  currency per company.

## 3.4 Approval gates and locks

- **Quotation decision** — the client (its `owner_id`) or staff. Accept sets
  `accepted` and issues the invoice; reject sets `rejected`; "request changes"
  sets `changes_requested` with the note. A decision writes the decision note, the
  decided date and an entry in the quotation's own `history`.
- **Quotation revision** (staff only) — raises `revision` by one, replaces the
  items and recomputes subtotal/tax/total/monthly, sets the status back to `sent`,
  clears `approved_name` / `approved_at` / `approved_revision`, and appends a
  "revised" history entry. The previously approved version is not touched: it
  lives in `share_approvals.snapshot`.
- **Blueprint review** (staff only) — approve sets `approved` and the approved
  date; reject sets `rejected` with the note. Either way the project's activity
  gets an entry and the customer is notified (unless they switched project
  reports off).
- **Approval requests** — a decision is only accepted on a `pending` request; the
  decision, the decider and the note are stored, and the request moves to
  `approved` / `rejected` / `changes_requested`.
- **What locks after issue**: an invoice's amounts, rate and reference never
  change after it is created; a quotation's approved revision never changes; the
  owner's own membership row can never lose its permissions.

## 3.5 Imports (CSV)

Both imports take a raw CSV string (max 200 000 characters), parse quoted fields,
commas and newlines inside a field correctly, and report errors by the file's row
number.

- **Items** (`importServices`): at most 500 rows. Required: a name (`name_ar` or
  `name_en`). `price` must be a number ≥ 0. `category` must be one of the
  catalogue's categories, `billing` one of `one_time` / `monthly`. A key is taken
  from the row or built from the name. Existing rows with the same key are
  updated, new ones created; the response counts created, updated and the errors.
- **Clients** (`importClients`): at most 200 rows. `email` must look like an
  email; a duplicate inside the file is an error; `role` must be admin, manager or
  employee (default employee). An email already in the company is skipped with a
  message. Each accepted row invites the account and creates an `invited`
  membership.
- A member without the manage permission cannot import. An empty file is refused
  before any row is processed.
- The platform's own catalogue rows are never in a company's import and never in
  its quotations: only the company's own rows are matched.

## 3.6 Search

- One function over the caller's company: projects, tasks, quotations, invoices,
  subscriptions and team members. Each group returns its matches and a count.
- Matching is case-insensitive and wildcards in the term are escaped, so a term
  containing `%` or `_` searches for those characters literally.
- A company never sees another company's results, and a term that matches nothing
  returns an empty result, not an error.

## 3.7 Renewal reminders

- Runs for active subscriptions whose renewal date is inside the window (default
  7 days, 1-60 allowed).
- One reminder per subscription per day: the subscription carries
  `last_reminder_date`, and a second call on the same day sends nothing.
- A reminder is a notification with type `subscription`, and it honours the
  company's notification switch for renewals.

## 3.8 Aging (receivables)

- Includes invoices of the company that are not `paid` and have an amount above
  zero. Paid and zero invoices never appear.
- Days late = whole days between the due date and the as-of date, floored at 0. An
  invoice not yet due sits in the 0-30 bucket with 0 days late.
- Buckets: 0-30, 31-60, 61-90, 90+. Each carries a total and a count.
- Each invoice carries its own days late and bucket; a client carries a total,
  how much of it is actually late, and its own split across the buckets. Clients
  are ordered by total, biggest first; invoices inside a client by lateness,
  newest first.
- The report can be pinned to any as-of date; the answer is computed from the
  due dates, not from "now".
- Behind the money permission. A company only ever sees its own debts.

## 3.9 Collection reminders

- Text: `«عليك {amount} {currency}، فاتورة رقم {reference} متأخرة {days} يوم.»`
  with the client's name in front when there is one, amounts grouped with
  thousands separators (`18,000 EGP`). The screen shows exactly the string that
  will be sent.
- Manual send: from the receivables screen, one invoice, one number, one click.
  Refused for a paid invoice. Refused without the money permission.
- The number: the one the person types, else the client account's phone, else the
  last number a reminder went to. With no usable number the send is refused
  ("Add the client's number first") rather than guessed.
- Scheduled pass: only when the company's `reminder_settings.whatsapp_auto` is
  true. It considers unpaid invoices at least `after_days` late (default 3) and
  skips any invoice reminded within `repeat_days` (default 7). The send is marked
  automatic with the sender `تلقائي`.
- Every send writes three records: the business record (`invoice_reminders`: text,
  number, status, days late, sender, automatic), the transport record
  (`whatsapp_messages`: number, body, status, provider id, error), and an audit
  entry `reminder.sent`.
- Delivery: `WHATSAPP_TRANSPORT=outbox` (default) records `queued` and sends
  nothing; `cloud` posts to the WhatsApp Cloud API with `WHATSAPP_TOKEN` and
  `WHATSAPP_PHONE_ID`. A refused provider answer is stored as `failed` with the
  reason, never thrown away.

## 3.10 Attachments

- A file attaches to a quotation or an invoice. The link row carries the record,
  the file URL, the name, the mime type, the size and who added it.
- Only an `/api/files/` URL from this app's upload route is accepted; an outside
  link is refused (400).
- The screen caps a file at 6 MB and accepts PDF and images.
- The file name keeps letters in any script; only characters a path cannot carry
  are replaced, and the screen shows the name the person chose.
- Listing and attaching check that the record belongs to the caller's company.
  Removing is allowed to whoever uploaded it, or to anyone holding the delete
  permission.
- Adding and removing both write audit entries.

## 3.11 Share links and approval versioning

- One link per record; asking again returns the same token. Revoking kills it.
- Only the owner, an admin, or someone holding the manage permission can mint or
  revoke one.
- The public payload is picked by hand: no internal identifiers, no other
  records.
- Approval records the name (2-120 characters, trimmed), the time, the revision,
  and a snapshot of the whole quotation row. The first approval wins; a second
  returns `already: true` and changes nothing.
- An approval also moves a `sent` or `changes_requested` quotation to `accepted`,
  writes `quotation.approved`, and lands in the activity log with the name typed.
- A later revision clears the approval on the record but never on the snapshot,
  so the page can show "the approved version" beside the newer one.

## 3.12 Notifications

- A notification belongs to one person (`owner_id`) and carries a title, a
  message, a type, a link and a read flag.
- Types map to the company switches: `report` (project reports and blueprints),
  `quotation`, `service`, `subscription`, `system` (automation). Only the
  switched-off topics are stored, so an untouched company keeps receiving
  everything and a topic added later starts on.
- Staff notices (notify the platform team) are not governed by a customer's
  switches.
- A switched-off renewal does not stamp `last_reminder_date`, so switching the
  topic back on sends the reminder that day instead of losing it.

## 3.13 Activity log (audit)

- Recorded: every server function that changes a company record writes its own
  entry, and the record API records its own create, update, delete and bulk
  writes, with the company the row belongs to, the person, the record id and the
  field names that moved.
- Not recorded: rows with no company (personal rows), and the log itself, the
  notification flags and the project activity feed (they would be noise or
  recursion).
- A failed audit write never fails the change it describes.
- Readable by owners and admins of the company only; filterable by action
  (prefix), record, person, source, a date range and free text over action,
  record, detail, person and record id.

## 3.14 CSV export

Quotations, invoices and subscriptions can be downloaded as CSV. The writer
quotes what needs quoting and keeps Arabic readable (UTF-8 with a BOM so Excel
does not mangle it). Columns are the record's own fields, in a fixed order.
