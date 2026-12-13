/**
 * Compare two layout snapshots from tests/e2e/layout-snapshot.mjs.
 *
 *   node tests/e2e/layout-diff.mjs /tmp/before.json /tmp/after.json [max-report]
 *
 * Prints every element whose box moved, and exits 1 if any did. Elements that only
 * appeared or disappeared are listed separately: a substitution adds nothing, so a
 * new or missing element is worth reading even when it is not a move.
 */
import { readFileSync } from 'node:fs';

const [aPath, bPath, limitArg] = process.argv.slice(2);
const limit = Number(limitArg || 25);
const a = JSON.parse(readFileSync(aPath, 'utf8'));
const b = JSON.parse(readFileSync(bPath, 'utf8'));

if (a.width !== b.width || a.height !== b.height || a.theme !== b.theme) {
  console.error(`FAIL layout: snapshots are not comparable (${a.width}x${a.height} ${a.theme} vs ${b.width}x${b.height} ${b.theme})`);
  process.exit(1);
}

const moved = [];
const same = [];
for (const [key, box] of Object.entries(a.boxes)) {
  const other = b.boxes[key];
  if (!other) continue;
  const delta = box.map((v, i) => v - other[i]);
  if (delta.some((d) => Math.abs(d) > 0)) moved.push({ key, from: box, to: other, delta });
  else same.push(key);
}
const added = Object.keys(b.boxes).filter((k) => !(k in a.boxes));
const gone = Object.keys(a.boxes).filter((k) => !(k in b.boxes));

console.log(`${a.width}x${a.height} ${a.theme}: ${same.length} boxes unmoved, ${moved.length} moved, ${added.length} added, ${gone.length} gone`);
for (const m of moved.slice(0, limit)) console.log(`  MOVED ${m.key}\n        ${m.from.join(',')} -> ${m.to.join(',')}  (${m.delta.join(',')})`);
for (const k of added.slice(0, limit)) console.log(`  ADDED ${k}`);
for (const k of gone.slice(0, limit)) console.log(`  GONE  ${k}`);

process.exit(moved.length || added.length || gone.length ? 1 : 0);
