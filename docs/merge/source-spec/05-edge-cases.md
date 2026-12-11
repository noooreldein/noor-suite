# 5. Edge cases that already broke once

Each row is a defect that reached the app, the rule that came out of it, and the
test that keeps it fixed. The merged app is not done until these behave the same
way.

| # | what went wrong | the rule now | pinned by |
|---|---|---|---|
| 1 | The workspace loaded its logo and agent artwork from Base44's CDN, so the app broke when Base44 was removed. | Every asset ships with the app; nothing is fetched from Base44 at runtime. | `tests/branding.test.mjs` |
| 2 | Uploading a file sent `{}` instead of the bytes (JSON turned the File object into an empty object), so every upload was a zero-byte file. | The browser reads the file, sends base64, and the server writes the bytes; the response gives back a `/api/files/<id>` URL and the file name. | `tests/files.test.mjs` (an upload returns a file url and the row carries the uploader's company) |
| 3 | The container bound to loopback, so nothing outside could reach it. | The server binds `HOST` (default loopback, `0.0.0.0` in the container). | deployment check, not a unit test |
| 4 | Invoices had no `company_id`, and the tenant filter silently matched everything when a filter key is not a column, so a search could return another company's invoices. | Every business table carries `company_id`; a filter is only trusted after the column is confirmed to exist. | `tests/search.test.mjs` (one company never sees another company's results), `tests/authorization.test.mjs` |
| 5 | A task saved without a due date failed. | A due date is optional everywhere; the board and the list handle a task without one. | `tests/functions.test.mjs` (a task with no due date is accepted) |
| 6 | A member could pass another company's id to a function and reach its rows. | Every function resolves the caller's company and compares `company_id` before touching a row; another company's row answers 403 or 404. | `tests/authorization.test.mjs` (a member cannot reach another organization's row through their own tenant id) |
| 7 | A new screen 404'd because the generated route tree was stale. | The build regenerates the route tree first (`scripts/gen-routes.mjs`); a new route file is never trusted until it is in the tree. | build step |
| 8 | Arabic file names were stripped to `pdf._-_-_` by the upload sanitiser. | The sanitiser keeps letters and digits in any script; the screen shows the name the person chose. | not pinned by a test yet — the port must keep the behaviour |
| 9 | The money block showed four zeros to someone without the money permission, which reads as "you earned nothing". | A refusal is shown as a sentence, never as zeros. | server side pinned by `tests/permissions.test.mjs`; the screen copy is not |
| 10 | A manager given the manage permission could edit their own membership and grant themselves money, or promote themselves to owner. | Nobody may change their own row; an admin's switches only the owner may change. | `tests/permissions.test.mjs` (a delegated manager cannot edit their own row) |
| 11 | Switching a notification topic off still stamped the renewal as reminded, so switching it back on lost that day's reminder. | A skipped reminder writes nothing; the stamp only happens on a real send. | `tests/notifications.test.mjs` |
| 12 | A second approval through a share link overwrote the first client's name. | The first approval wins; a later one returns `already: true` and changes nothing. | `tests/share.test.mjs` |
| 13 | Revising an approved quotation left the record reading "approved" with the new numbers. | A revision clears the approval on the record, and the approved version stays retrievable from its snapshot. | `tests/share.test.mjs` |
| 14 | The reminder pass chased invoices that were already paid. | Paid invoices are never reminded, manually or automatically. | `tests/reminders.test.mjs` |
| 15 | Changes made from the app's own screens never reached the audit log, so the log looked empty. | The record API records its own create, update, delete and bulk writes; a company-less row and the log itself are excluded. | `tests/audit.test.mjs` |
| 16 | Testing an integration pointed at a private address could reach inside the network. | A URL whose host resolves to a private, loopback, link-local or reserved address is refused, including on redirect-free re-resolution. | `tests/ssrf.test.mjs` |
| 17 | A search term containing `%` matched everything. | Wildcards in a search term are escaped; `%` and `_` are searched literally. | `tests/schema.test.mjs` (`$ilike` matches case-insensitively and escapes wildcards) |
| 18 | A client could forge `created_by_id` on insert to claim someone else's row. | The insert policy compares the stamped owner with the session; a forged value is rejected by Postgres. | `tests/rls.test.mjs` |
| 19 | Amounts compared as strings ("18000" > "9000" is false) because Postgres returns numerics as text. | Every numeric is converted before comparison or arithmetic; the API returns numbers. | `tests/tax.test.mjs`, `tests/money.test.mjs` |
| 20 | A quotation decision could be made by anyone who knew the id. | Only the quotation's owner or staff may decide. | `tests/functions.test.mjs`, `tests/authorization.test.mjs` |
| 21 | An empty import file was "successful" and reported zero rows. | An empty file is refused before any row is processed; errors are reported by the file's row number. | `tests/import.test.mjs` |
| 22 | The tax line appeared as `0` on companies with no rate. | A zero rate produces no tax line at all. | `tests/tax.test.mjs` |
| 23 | Asking for a share link twice minted two tokens for the same record. | One link per record; a second request returns the same token. | `tests/share.test.mjs` |
| 24 | A password change left other devices signed in with the old password. | Changing the password revokes every other session and keeps the one that made the change. | `tests/auth.test.mjs` |
| 25 | A member could open the roles screen and read every salary-like permission of the team. | The roles screen needs the manage permission; the refusal is a server check. | `tests/permissions.test.mjs` |
| 26 | Attaching an arbitrary external URL to a quotation put an unknown file behind the company's name. | Only this app's own upload URLs are accepted. | `tests/attachments.test.mjs` |
| 27 | An uploaded attachment could be removed by anyone in the company. | The uploader, or a member holding the delete permission. | `tests/attachments.test.mjs` |
| 28 | Bulk delete on the board bypassed the per-row permission. | Bulk delete calls the single delete for each row, so the delete permission applies row by row. | covered by `tests/permissions.test.mjs` through `deleteTask` |
