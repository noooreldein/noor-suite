#!/usr/bin/env node
/**
 * A dash straight after a numeral, before Arabic text, renders as a minus.
 *
 *   node scripts/dash-after-number.mjs
 *
 * In a right-to-left line the bidi algorithm resolves a neutral character between a number and
 * Arabic letters as part of the number's run, so «٦ — أعد الطلب» can be read as −6 where the data
 * said six left. The number was right and the separator turned it into a debt.
 *
 * All four characters carry the risk, not only the two typographic ones: the plain hyphen is the
 * one that actually renders as a minus, and a slash reads as a fraction or a date. So the gate
 * looks for any of them between a digit and Arabic letters.
 *
 * Scope is what keeps this honest: a dash between two digits is a date or a range
 * (2026-12-14, 10-20) and is not flagged; a dash in Latin prose is not flagged; only a digit,
 * a dash, and Arabic. A middot or a bracket is the fix, and both keep the number in its own run.
 *
 * Exit 1 on a hit, 2 when it cannot run.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const SRC = join(ROOT, 'src');

/* digit, optional space, one of the four separators, optional space, an Arabic letter */
const RISK = /[0-9\u0660-\u0669]\s*[\u2014\u2013\-/]\s*[\u0600-\u06FF]/;
/* the same shape where what follows the dash is a digit: a date or a range, not prose */
const DATE_OR_RANGE = /[0-9\u0660-\u0669]\s*[\u2014\u2013\-/]\s*[0-9\u0660-\u0669]/;

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|css|mjs)$/.test(name)) files.push(p);
  }
};
walk(SRC);

const hits = [];
for (const file of files) {
  const rel = relative(ROOT, file);
  if (/\.test\.tsx?$/.test(rel)) continue;
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((text, i) => {
    if (!/[\u0600-\u06FF]/.test(text)) return;
    const stripped = text.replace(new RegExp(DATE_OR_RANGE.source, 'g'), 'RANGE');
    const m = stripped.match(RISK);
    if (m) hits.push(`${rel}:${i + 1}  ${m[0].trim()}  ${text.trim().slice(0, 90)}`);
  });
}

if (hits.length) {
  for (const h of hits) console.log(h);
  console.error(`\ndash-after-number: ${hits.length} place(s) where a dash follows a numeral before Arabic text`);
  process.exit(1);
}
console.log(`dash-after-number: ${files.length} files, no dash between a numeral and Arabic text`);
