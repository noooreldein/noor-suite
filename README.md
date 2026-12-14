# Madar Suite — مدار سويت

An Arabic ERP for small businesses: point of sale, stock across branches, invoices and
collections, double-entry accounting, HR and payroll, projects, and the reports a shopkeeper
actually opens. Multi-company, with roles, on PostgreSQL with row-level security.

![The home screen: what needs attention today](docs/screenshot-home.png)

**Live demo:** https://noooreldein.github.io/noor-suite/ — the public build is a demo on
purpose. It runs entirely in the browser with seeded data and a banner saying so; there is no
server behind it and nothing you type leaves your machine. A live install is the same build
with a backend configured.

## Run it

```sh
npm ci
npm test          # 281 unit tests
npm run build     # typecheck, then the production bundle
npm run dev       # the app on http://localhost:5173
```

The demo data is generated at first load: ninety days of trading for a fictional office-supply
company in Mansoura — fifteen counterparties, sixty invoices across paid, open, part-paid and
cancelled, and two items below their reorder point.

## A real database

The schema is one dump plus numbered migrations, and the gates check that they still describe
the same thing.

```sh
# build a database from the repository, then run every SQL gate
sh scripts/regen-schema.sh
for f in tests/sql/*.sh; do sh "$f"; done
```

The gates are the interesting part. Each one asserts something about the database and reads
the result back rather than trusting a screen: a collection lands with its journal entry or
neither does, a closed period refuses a posting, a cancelled payroll keeps its history row, a
write with no company is refused by the membership check, every table the app reads is granted
to the signed-in role. `tests/sql/_checks.sh` holds the pass/fail harness so a gate cannot
exit early and read as a pass.

## What is proven, and what is not

Proven by tests and gates in this repository: the accounting cycle (every entry balances, cash
never goes negative, the balance sheet agrees), the invoice and stock write paths, the row
policies, the schema drift between dump and migrations, and the design system's closed sets.

Not done, and named rather than hidden: the ledger posts invoice totals without splitting VAT,
which blocks issuing Egyptian e-invoices (see `docs/merge/vat-split.md`); live e-invoice
submission is deliberately disabled; and the Pages demo has no backend, so signing in there
does nothing.

## Layout

- `src/modules/` — one folder per module; `src/components/ui/` the shared pieces
- `src/lib/` — the money formatter, the accounting engine, the backend client
- `docs/merge/port/` — numbered migrations; `docs/supabase-schema.sql` — the dump
- `tests/sql/` — the database gates; `tests/deploy/` — the publish gate
- `DESIGN.md` — the design direction and the rules the design gate enforces

## A note on this repository's history

The commit history before the merge is not a readable record. This repository and the app it
was merged from were both worked in a single working tree, so the merge landed as one large
commit rather than as the sequence of small ones it was. Rewriting it into that sequence would
mean a force-push, which would break every clone and every reference anyone else holds, so it
was not done. What actually happened is recorded in `CHANGELOG.md` and in the messages of the
commits made after the merge; before that point, the history is a shape, not a story.

MIT.
