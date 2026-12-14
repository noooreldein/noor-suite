# The design direction

**A ledger desk, not a dashboard.** This is the screen a shopkeeper keeps open between
customers: dense, quiet, and readable at arm's length in a bright room. Every surface earns
its space by carrying a figure someone acts on, and colour appears only when something needs
attention. Nothing on the page is there to look like software.

## The palette, by role

Colour here is a role, never a mood. There are exactly four families and one accent.

| Role | Token | Where it is allowed |
| --- | --- | --- |
| Paper | `--bg` | the page behind the cards |
| Sheet | `--card` | a card, a table, a dialog: anything a figure sits on |
| Ink | `--ink` | the figure itself, and the label that names it |
| Muted ink | `--soft` | a secondary line: a date under a name, a unit under a column |
| Rule | `--line`, `--line-strong` | a border that separates, and the one that separates a total |
| Accent | `--primary` | the one action on the screen and the current place in the nav |
| Settled | `--ok` | a state that needs nothing from anyone |
| Attention | `--warn` | something to chase: due today, low stock |
| Failure | `--bad` | past due, a write that was refused |

The accent is petrol (`#0d5a6b`): the colour of a ledger's ink and its cloth binding, and
deliberately not one of the three state hues. It was indigo, which is the default a generated
product wears; the replacement is not cream-and-terracotta either, because that is the same
default one trend later. **One accent per screen.** If a second thing on a screen needs to be
noticed, it is a state colour, and if it is not a state it does not need colour.

**Colour marks a problem and nothing else.** Paid is plain ink. A count is plain ink. A
conversion rate is plain ink. Amber when something needs chasing, red only for a past due and
a real failure.

## Type

One family, bundled: IBM Plex Sans Arabic with its Latin cuts, served from `public/fonts`.
No `system-ui` in the stack — a fallback that silently takes over is how a product ends up
set in a different face on every machine.

| Step | Token | Use |
| --- | --- | --- |
| 13px | `--t-xs` | labels, table headers, secondary lines (the floor) |
| 14px | `--t-sm` | body |
| 15px | `--t-ar` | body in Arabic: one pixel above the Latin step at the same role |
| 15px | `--t-md` | a row's own name, a dialog title |
| 18px | `--t-lg` | a section heading |
| 22px | `--t-xl` | a page title |
| 32px / 44px | `--t-2xl`, `--t-3xl` | the one number a screen is about |

Arabic runs at line-height 1.7, Latin at 1.6. Every figure the product computes is Western
digits with `font-variant-numeric: tabular-nums`, so a column of money is scanned rather than
re-read; Arabic-Indic digits appear only where a person typed them. No letter-spacing on
Arabic: it breaks the joins.

## Space, radius, shadow

Spacing is a 4px grid: 4, 8, 12, 16, 24, 32. Radii are four steps with one meaning each —
`--r-1` small parts, `--r-2` buttons and rows, `--r-3` containers, `--r-pill` only where the
shape itself means "tag". One border width. Two shadows: `--shadow-float` for something that
floats above the page, `--shadow-pin` for the column pinned at a table's edge.

## Motion

Two durations (`--dur-1` 150ms, `--dur-2` 200ms) and one curve (`--ease`), defined once.
Motion answers an action — a press, a hover, a dialog opening, a row arriving. Nothing
animates on load, nothing animates on scroll, and `prefers-reduced-motion` turns all of it off.

## The table is the object

The list is where this product is used, so the table is designed rather than defaulted: one
row height (36px), a header that stays put, figures right-aligned in tabular numerals, a
footer total computed from the filtered rows, columns you can hide and that stay hidden, and
a row that answers the keyboard. A card grid pretending to be a list is not this product.

## The rule that keeps it

`scripts/design-gate.mjs` fails the build on: a colour literal outside the token block, a
radius or shadow outside the closed sets, a font size off the scale, a second shadow, a
gradient that is not the loading shimmer, tracking on Arabic, a symbol or emoji used as an
icon, and a transition outside the two durations. The gate is the review: a change that
breaks the direction fails CI, and a change that needs a new token has to say so in the diff.
