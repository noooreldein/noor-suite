# Known issues — decisions waiting, not defects forgotten

Each entry names what is wrong, why it was not fixed when it was found, and what "fixed"
would mean. An issue leaves this file when it is fixed or when it is decided the current
behaviour is right; a default that survives because nobody looked at it is exactly what
this file exists to prevent.

## 1. The six-month chart reads its months left to right, in an Arabic page

**What is wrong.** `lastMonths(6)` returns oldest first and `BarChart` sets `direction: 'ltr'`
on both the plot and the label grid, so يوليو sits at the left edge and ديسمبر at the right.
An Arabic financial chart should read its months right to left: the reader's eye starts on
the right, and the newest month is the one they opened the screen for.

**Why it is this way.** Not a decision. The SVG's coordinate space is left-to-right, so the
labels were given the same direction as the bars to keep every label under the bar it
belongs to. "Oldest on the left" fell out of the geometry and nobody looked at it from the
reading direction.

**Why it was not fixed.** Mirroring means flipping the plot and the axis together: flipping
only the label grid would put every label under the wrong bar, which is worse than the
current state. Doing it properly is a change to the chart component (mirrored x for bars,
grid lines, and the label order) plus a check that the value labels above the bars still
sit over their own bar. That is an afternoon, and it was found on a night with a deadline.

**What fixed means.** Bars and labels mirrored together, `direction: rtl` throughout the
chart, and a test that the first label in DOM order sits at the rightmost x — the kind of
assertion that would have caught this in the first place.

## 2. The nav labels are 14px, and كتالوج was read as كتابج at that size

**What is wrong.** On the sidebar, «كتالوج الخدمات» was read off a screenshot as
«كتابج الخدمات». The DOM says كتالوج — the string is right — so this is a legibility
problem, not a typo: Arabic needs more size than Latin before dots and teeth stay distinct,
and the nav is the most-seen element in the product.

**Why it is this way.** `.side-link` uses `var(--t-sm)`, which is 14px. The claim that the
nav was 13px was wrong when it was made; the token is 14.

**Why it was not fixed.** Raising every nav row changes the sidebar's whole rhythm and its
width at 390, and the confusable-pair sweep at 14px (ك/لا, ب/لـ, ن/ت, ي with two dots against
ب with one) has not been done by eye yet. Doing half of it — a size bump without the sweep —
would move the problem rather than fix it.

**What fixed means.** The sweep done at the rendered size, a decision between 15px
(`--t-md`) and tighter tracking, and the sidebar re-measured at 1440 and 390 for overflow.

## 3. A quotation can be approved and nothing follows

**What is wrong.** `approved` is a badge tone on the quotations page and nothing reads it. A
quotation can be approved and the sales order it implies never exists, so a forty-line
quotation is retyped by hand into an invoice — which is where a transposition error gets
into a ledger.

**Why it was not fixed.** The app has no `draft` invoice status, and adding one leaks:
receivables, the overdue list, the dashboard's outstanding card and the accounting page's
"missing posting" warning all treat any document that is not paid or cancelled as real.
A draft invoice added today would put a phantom debt on three money screens to make one
badge feel alive.

**What fixed means.** `draft` as a real invoice status, excluded from receivables, overdue,
the outstanding card and the accounting gap check; approval creates the invoice with the
quoted lines; the invoice and the quotation link to each other both ways, because a one-way
link is how a document gets orphaned.

## 4. Long tables cost hundreds of Tab presses to reach the last row

**What is wrong.** Measured by `scripts/keyboard-audit.mjs` at bab8f9a, walking each route with
real Tab presses: every control on every route is reachable, in page order, with a focus ring
painted, and Enter on a link goes where the link says. The cost is the distance. Tab stops per
route: sales 477, etax 246, inventory 94, partners 78, purchases 61, crm 46, projects 45,
services 43, purchaseOrders 38, accounting 38, dashboard 37, pipeline 34, reports 32, reminders
31, bi 29, calendar 29, team 29, analysis 29, workshop 28, quotations 40, settings 39, hr 40,
pos 51.

The ⋯ row menu on row 200 of the sales table is about four hundred presses away from the top of
the page. Reachable, in the strict sense the audit measures; not discoverable, in the sense that
matters to someone working through a ledger.

**Why it was not fixed.** The tab count is a symptom. A list of 218 invoices is one unpaged
scroll, and no focus model makes a 218-row scroll pleasant. The fix is pagination or
virtualisation plus roving focus inside the table (arrow keys move between rows, Tab enters and
leaves the grid once), which is a product decision about how the till and the ledger are worked
through - not a CSS change.

**What fixed means.** A table renders one page of rows; Tab enters the grid once and arrow keys
move within it; the keyboard audit's tab-stop count for the long routes drops to the size of a
page plus the surrounding controls, and every row's actions stay reachable from the keyboard.
