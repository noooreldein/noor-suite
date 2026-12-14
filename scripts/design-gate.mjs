#!/usr/bin/env node
/**
 * The shape of the design system, checked mechanically.
 *
 *   node scripts/design-gate.mjs
 *
 * Every check here is one of the faults this pass actually found, so the gate can fail
 * on the thing that went wrong rather than on a count. It is deliberately not a linter:
 * it knows the closed sets and nothing else.
 *
 * Two findings worth knowing before you change a chart or a size:
 *
 *  - `var()` does not resolve in an SVG presentation attribute. `fill={color}` with a
 *    token renders nothing and looks like a layout bug; it has to be
 *    `style={{ fill: color }}`. That mistake was made once in this repo already.
 *  - A figure that moves from a 10px attribute to `--t-xs` moving its box is the correct
 *    kind of diff: text grew, nothing was re-laid-out. It was the only box that moved in
 *    178 on the commit that did it.
 *
 * Exit 1 on a violation, 2 when the gate cannot run.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const SRC = join(ROOT, 'src');
const TOKENS = 'src/styles/theme.css';

/* Separate documents: they are written into a new window or a standalone page and cannot
   read theme.css, so they carry literal values on purpose. */
const SEPARATE_DOCUMENTS = ['src/lib/print.ts', 'src/lib/etax/print.ts', 'src/share.ts'];

/* The one animated gradient, and it is loading state. */
const GRADIENT_ALLOWED = [{ file: 'src/components/ui/Skeleton.tsx', why: 'the loading shimmer' }];

/* Functional white: a QR code on a tinted background stops scanning. */
const HEX_ALLOWED = [{ file: 'src/lib/etax/qr.ts', why: 'the white behind a QR code' }];

const RADIUS = /^(var\(--r-(1|2|3|pill)\)|50%|0)$/;
const SHADOW = /^(var\(--shadow-(float|pin)\)|none)$/;
// --t-ar is the Arabic step: the same role one pixel larger, so it is part of the scale.
const FONT = /^var\(--t-(ar|xs|sm|md|lg|xl|2xl|3xl)\)$/;
const HEX = /#[0-9a-fA-F]{3,8}\b/;
/* A raw CSS colour name is a colour literal like any other, and the gate read hex only, so
   `color: 'green'` walked through. The list is the CSS keywords people actually reach for;
   transparent, currentColor, inherit, none and unset say "no colour here" rather than picking
   one, so they are not in it. */
const NAMED_COLOURS = new Set([
  'black', 'silver', 'gray', 'grey', 'white', 'maroon', 'red', 'purple', 'fuchsia', 'green',
  'lime', 'olive', 'yellow', 'navy', 'blue', 'teal', 'aqua', 'cyan', 'magenta', 'orange',
  'gold', 'pink', 'brown', 'beige', 'coral', 'crimson', 'indigo', 'ivory', 'khaki', 'lavender',
  'orchid', 'plum', 'salmon', 'sienna', 'snow', 'tan', 'thistle', 'tomato', 'turquoise',
  'violet', 'wheat', 'azure', 'bisque', 'chartreuse', 'chocolate', 'darkblue', 'darkgreen',
  'darkred', 'darkgray', 'darkgrey', 'deepskyblue', 'dodgerblue', 'forestgreen', 'gainsboro',
  'goldenrod', 'lightblue', 'lightgreen', 'lightgray', 'lightgrey', 'limegreen', 'midnightblue',
  'royalblue', 'seagreen', 'skyblue', 'slategray', 'slategrey', 'steelblue', 'whitesmoke',
  'yellowgreen', 'aliceblue', 'firebrick', 'hotpink', 'indianred', 'lawngreen', 'olivedrab',
]);
/* Where a colour goes: a CSS property, a JS style key, or either side of a ternary that picks
   one. The ternary is the shape that got through - cond ? 'var(--bad)' : 'green' - because the
   token on one side looked like the system working. */
const COLOUR_SLOT = /(?:^|[^A-Za-z-])(color|background|backgroundColor|borderColor|borderTopColor|borderBottomColor|fill|stroke|outlineColor|caretColor|textDecorationColor)\s*[:=]\s*['"]?([A-Za-z]+)/g;
const COLOUR_BRANCH = /\?\s*['"]?([A-Za-z]+)['"]?\s*:\s*['"]?([A-Za-z]+)['"]?/g;
const named = (w) => NAMED_COLOURS.has(String(w).toLowerCase());
/* Symbols and emoji used as icons: they render as a different picture on every platform
   and read as decoration rather than as part of the product. One icon set is the rule, and
   until one is wired in, a word is better than a glyph. */
const EMOJI = /[\u{1F000}-\u{1FAFF}\u2600-\u27BF\u2B06\u2B07\uFE0F]/u;

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(css|tsx?|mjs)$/.test(name)) files.push(p);
  }
};
walk(SRC);

const problems = [];
const fail = (file, line, what, value) => problems.push(`${relative(ROOT, file)}:${line}  ${what}  ${value}`);

for (const file of files) {
  const rel = relative(ROOT, file);
  if (SEPARATE_DOCUMENTS.includes(rel)) continue;
  // A hex inside a template literal is a print document being built, not a component
  // colour: those documents cannot read theme.css. Stripped before scanning, and qr.ts
  // is the one named exception, because the white behind a QR code is functional.
  // A test is not styling: print-type.test.ts parses font sizes out of a print document,
  // so its regexes looked like off-step sizes.
  if (/\.test\.tsx?$/.test(rel)) continue;
  // A hex inside a template literal is a print document being built, not a component
  // colour: those documents cannot read theme.css. Stripped before scanning, and qr.ts
  // is the one named exception, because the white behind a QR code is functional.
  //
  // The strip is line-based on purpose. A non-greedy /`[^`]*`/ ends at the first inner
  // backtick, so a print document built with nested template literals — SalesPage's
  // invoice — was half-scanned and reported as component colour. An HTML style="..."
  // attribute only ever appears inside one of those documents; components use
  // style={{ }}.
  const source = readFileSync(file, 'utf8')
    .replace(/`[\s\S]*?`/g, '``')
    // A comment cannot paint anything. The hex scan used to read comments as code, so a
    // stylesheet comment explaining that the page's ink is #111827 failed the gate - a red tick
    // on prose. Comments are blanked to spaces, newlines kept, so line numbers still line up.
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    // A mask gradient is an alpha channel, not a colour: an opaque value inside mask-image is
    // functional. The old line filter forgave it by blanking the WHOLE line, which exempted every
    // other colour on that line too. The allowance is for the property now: the mask's own hex is
    // neutralised and everything else on the line is still read.
    .map((l) => (l.includes('style="') ? '' : l))
    .map((l) => l.replace(/((?:-webkit-)?mask(?:-image)?\s*:)[^;}]*/g, '$1 MASK'))
    .join('\n');
  const lines = source.split('\n');
  lines.forEach((text, i) => {
    const line = i + 1;
    if (rel !== TOKENS && !HEX_ALLOWED.some((h) => h.file === rel)) {
      const hex = text.match(HEX);
      if (hex && !text.trim().startsWith('//') && !text.trim().startsWith('*')) fail(file, line, 'hex literal outside the token block', hex[0]);
    }
    // a named colour where a colour goes, or on either side of a ternary that picks one
    if (rel !== TOKENS) {
      for (const m of text.matchAll(COLOUR_SLOT)) {
        if (named(m[2])) fail(file, line, 'named colour where a token goes', `${m[1]}: ${m[2]}`);
      }
      // a ternary only matters when what it chooses between is a colour. `tone={x ? 'green' :
      // 'red'}` is a Badge's own closed set of tones, not a colour, and flagging it would teach
      // everyone to ignore this gate.
      const picksAColour = /(?:^|[^A-Za-z-])(color|background|backgroundColor|borderColor|fill|stroke|outlineColor)\s*:/.test(text);
      if (picksAColour) {
        for (const m of text.matchAll(COLOUR_BRANCH)) {
          if (named(m[1]) || named(m[2])) fail(file, line, 'a ternary choosing a named colour', `${m[1]} : ${m[2]}`);
        }
      }
    }
    for (const m of text.matchAll(/border-radius:\s*([^;'"}]+)/g)) {
      const v = m[1].trim();
      if (!RADIUS.test(v)) fail(file, line, 'radius outside the closed set', v);
    }
    for (const m of text.matchAll(/borderRadius:\s*['"]?([^,'"}]+)/g)) {
      const v = m[1].trim();
      if (!RADIUS.test(v)) fail(file, line, 'radius outside the closed set', v);
    }
    for (const m of text.matchAll(/box-shadow:\s*([^;'"}]+)/g)) {
      const v = m[1].trim();
      if (!SHADOW.test(v)) fail(file, line, 'a second shadow', v);
    }
    for (const m of text.matchAll(/font-size:\s*([^;'"}]+)/g)) {
      const v = m[1].trim();
      if (!FONT.test(v)) fail(file, line, 'font-size outside the steps', v);
    }
    for (const m of text.matchAll(/fontSize:\s*['"]?([^,'"}]+)/g)) {
      const v = m[1].trim();
      if (!FONT.test(v) && v !== '0') fail(file, line, 'font-size outside the steps', v);
    }
    // sizes written as attributes: <text fontSize="10">
    for (const m of text.matchAll(/fontSize="([^"]+)"/g)) fail(file, line, 'font-size as an attribute', m[1]);
    if (/linear-gradient|radial-gradient/.test(text)) {
      const allowed = GRADIENT_ALLOWED.some((g) => g.file === rel);
      if (!allowed) fail(file, line, 'a gradient that is not the shimmer', text.trim().slice(0, 60));
    }
    if (/letter-spacing/.test(text)) fail(file, line, 'tracking on Arabic text', text.trim().slice(0, 60));
    // Motion: closed sets of tokens, never a duration typed at the call site. A shorthand
    // `transition: .15s` animates every property, which is how a hover ends up moving a
    // layout. Two sets are allowed and both are tokens: the interaction pair (--dur-1,
    // --dur-2) for press, hover and dialog, and the entrance set (--m-*) for the reveal, the
    // count-up, the sparkline draw and the nav pill. A literal duration here is a third
    // language nobody agreed to; `none` is how prefers-reduced-motion turns them all off.
    if (/transition\s*:\s*all\b/.test(text)) fail(file, line, 'transition: all', text.trim().slice(0, 60));
    for (const m of text.matchAll(/transition(?:-duration)?\s*:\s*([^;}]*)/g)) {
      const v = m[1].replace(/['"]/g, '').trim();
      if (/var\(--dur-(1|2)\)/.test(v) || /var\(--m-[a-z-]+\)/.test(v) || /0\.01ms/.test(v) || v === 'none') continue;
      fail(file, line, 'a transition outside the two durations', v.trim().slice(0, 40));
    }
    const em = text.match(EMOJI);
    if (em && !text.trim().startsWith('//') && !text.trim().startsWith('*')) fail(file, line, 'a symbol or emoji used as an icon', em[0]);
  });
}

/* The dark block is asserted by rendering, not by grepping: a stylesheet can carry a
   [data-theme='dark'] rule that never applies and a grep would pass it. See
   tests/e2e/dark-mode.mjs. Here we only assert that one exists and sets surfaces. */
const theme = readFileSync(join(ROOT, TOKENS), 'utf8');
// There is more than one dark block: the canonical one carries the state pairs and the
// app-only one carries the surfaces. Read all of them, or this check fails on the file
// that is right.
const darkBlocks = [...theme.matchAll(/\[data-theme='dark'\]\s*\{([\s\S]*?)\}/g)].map((m) => m[1]).join('\n');
/* Dark mode is a product decision, not a law: this app deleted it (the toggle wrote a
   setting nothing applied). The check therefore applies only to an app that has one — a
   half-declared dark mode, surfaces missing, is still a failure. */
if (darkBlocks) {
  for (const surface of ['--bg', '--card', '--ink', '--line']) {
    if (!darkBlocks.includes(`${surface}:`)) problems.push(`${TOKENS}  no dark block sets ${surface}, so dark mode has no surface for it`);
  }
}

if (problems.length) {
  console.error(`FAIL design: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log(`ok    design: ${files.length} files, radii, shadows, type, gradients and tracking all inside the closed sets`);
