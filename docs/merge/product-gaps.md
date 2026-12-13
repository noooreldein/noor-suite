# Product gaps found during the merge

Things that work but no customer can see, or that the merged app never finished.
Each one is a product decision, not a port task. A gap closed by a decision is
different from a gap nobody got to, and this file says which one it is.

## The activity log is written and never shown — DECIDED, record-level history

`ns_aud_activity` has rows and every screen that writes an audit entry still
writes one (a cancelled payroll run, for example). No screen in the app renders
the log.

**Decision (owner, 14 Dec 2026):** build the record-level history, not a
company-wide feed.

The question a business actually asks is «who touched this invoice», and that is
answered where the invoice is. A company-wide feed is a different product: it
hands every manager a running list of everything everyone did, it needs a
permission model of its own that nobody has designed, and in something sold to
other companies it is the feature that gets you asked who can see whom. If it is
ever wanted it arrives as its own screen with its own permission, not as a
default that came free with an audit table.

**Audience rule for the tab:** a record's history is visible to whoever can see
the record, and no wider. That means the query filters by the record's own id and
inherits the record's scope; it does not read the log by company.

**Deliberate non-goal:** a company-wide activity feed. Reason as above. It is not
a backlog item and should not be picked up without a new decision.

**What is built (14 Dec):** `backend.activityForRecord(ref)` reads one record's rows
newest first, `RecordHistory.tsx` renders them from a «سجل» action on the invoice
row, and `069_record_history_writer.sql` writes a row when money is collected —
proven by `tests/sql/collection.sh`, which requires the row and requires a retried
collection not to write a second one. The tab's audience rule is the query's: it
filters by the record's own id and inherits the record's scope.

**What is still missing:** writers for the other records. A quotation, a purchase
order, a payroll run and a project have no history rows because nothing writes
them yet; the tab is honest and empty for those rather than inventing entries.
