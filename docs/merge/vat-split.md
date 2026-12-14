# VAT is not split in the ledger — what it blocks and what it takes

**Where it shows.** The accounting page's VAT strip reads «الرصيد صفر» (`src/lib/vat.ts:95`,
`vatPositionSentence`) and says why in the line beside it: «القيود لسه بتسجّل الإجمالي بدون
فصل الضريبة». Invoice totals are posted whole, so revenue on the statement is the gross a
customer paid, not the net of tax, and the output-VAT account never moves. In the demo
month that is why revenue reads 184,810 rather than 162,114 at 14%.

**Why it is not a demo blemish.** The ETA e-invoice carries the tax breakdown per line:
each line's quantity, unit price, net, rate and tax, and the document totals net + tax.
A ledger that knows only the gross cannot produce those figures, so this blocks the open
item to issue real Egyptian e-invoices with the registration and e-seal — it is not a
reporting nicety that can be deferred past that work.

**What it takes, in the order it has to happen.**

1. Every document writer posts the split instead of the total: sale → `SALES` net credit +
   `OUTPUT_VAT` credit + cash/receivable gross debit; purchase → `INVENTORY` or expense net
   debit + `INPUT_VAT` debit + payable gross credit. `saleLines`/`purchaseLines` in
   `src/lib/accounting.ts` already build the gross-only shape, so they are the single place
   the change lands, and `returnVatLines` is the model of what the split looks like.
2. `fromGross` (`src/lib/vat.ts`) already computes net and tax from a gross at a rate, and
   `ns_invoice_save` stores `subtotal`, `vat` and `total` per document — the data is there;
   the postings are what ignore it.
3. The reports and the dashboard read the ledger, so they follow automatically — but the
   invoice list's «الإجمالي» and the statement's revenue then differ by design, and every
   screen that says «إيرادات» has to say which one it means.
4. A migration, not a code change, for existing rows: the historical journals carry gross
   totals and there is no per-row tax to recover them from, so the backfill has to decide
   from the document's own `vat` column and the company's rate at the time — and where that
   is unknown it must refuse rather than guess, the way 071 does.

**Not started.** Recorded here so the next person meets it before the e-invoice work rather
than during it.
