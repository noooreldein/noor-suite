# Dead-end audit

**What this is.** Every control on every screen of the built app was pressed once, and the
screen was watched to see whether anything happened. A control that changes nothing, and is
not disabled with a reason, is a dead end: the person presses it, the product says nothing,
and they press it again.

**How it was run.** `scripts/audit-dead-ends.mjs` drives the built app in a real browser at
1440×900, one route at a time. On each route it collects every visible `button`, `[role=button]`
and `a` inside the page (the sidebar and top bar are excluded — they are the same on every
screen), de-duplicated by label, and for each one:

1. attaches a `MutationObserver` to the whole document,
2. hooks `window.open`, `window.print`, `URL.createObjectURL` and a `download` anchor click,
3. clicks the control, waits 400 ms, and counts what happened.

A control is **dead** when the observer counted zero mutations and none of the hooks fired.
Controls that are `disabled` are reported separately, and a disabled control with no `title`
is reported as a defect too: a button you may not press has to say why.

## What it found

23 routes, 132 distinct controls. Seven dead, in five groups:

| Where | Control | What was wrong |
|---|---|---|
| CRM, Projects | `‹` / `›` on a card | moved a card between stages and did nothing at the first/last stage; the two arrows had no accessible name at all (a screen reader said "less than") |
| Quotations | the whole page | the create button was hidden for everyone in local mode, because `role === 'owner' \|\| role === 'manager'` read a null role as "not staff", while `NAV_ROLES` says null means unrestricted. The page told the company's own owner «الإنشاء للموظفين فقط» |
| Quotations | empty state | «لا عروض أسعار بعد» with no way to start, and no mention of the role limit |
| BI | «اسأل» | `if (!s) return` — an empty question produced no answer and no message |
| Team | «انضمام» | `if (!joinCode.trim()) return` — an empty invite code did nothing |
| POS, Reports | print buttons | not dead; `window.open` was blocked for a synthetic click, so they were re-checked with the hook in place and they do print |

## What was changed

- Stage arrows are `disabled` at the ends of the board and carry `title` + `aria-label`
  («انقل للمرحلة السابقة»).
- `staff` in quotations treats a null role as local mode, which is what every other screen
  already assumed, and both the toolbar and the empty state name the role that can create.
- «اسأل» with an empty box answers with the instruction, in the same place answers appear.
- «انضمام» with an empty code says so.
- The floating circle that opened the sidebar on a phone is gone: it was a 44px filled disc
  fixed over the page, with no glyph and no accessible name, and it covered a row of whatever
  list was under it. The drawer is now opened from a button in the header, in its own row.

## What this audit cannot tell you

- **15 controls were never pressed.** They disappear after an earlier click on the same
  screen (a row that a previous press removed, a menu that a previous press closed). They are
  recorded as `gone`, not as working.
- **A 400 ms window is a screen check, not a proof.** A control that writes to the server and
  repaints later can read as dead; the Projects arrows did exactly that once and were verified
  by hand afterwards. Every `DEAD` result in this list was pressed a second time by hand and
  the effect was read back from the page, not from the observer.
- **It does not check that the effect is the right one.** A button that opens the wrong modal
  still counts as acting. That is what the tests and the captures are for.

Run it yourself: `node scripts/audit-dead-ends.mjs` against a served build.
