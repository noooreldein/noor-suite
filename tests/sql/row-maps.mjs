#!/usr/bin/env node
// Does every PORTED collection in src/lib/backend.ts name real columns?
//
//   node tests/sql/row-maps.mjs /tmp/ref_cols.txt
//
// /tmp/ref_cols.txt is `table.column`, one per line, from information_schema of a
// database built from the dump plus every migration — written by
// tests/sql/reference-types.sh, which calls this.
//
// The blueprint row map wrote reviewed_by and reviewed_at while the merged table
// had review_note and approved_date, and nothing failed: PostgREST answers an
// unknown column in a write only at the moment a customer saves a blueprint. Two
// names for one idea is the drift that hides longest, because the code reads as
// if it works.
//
// Only top-level keys of the toRow object are columns. A key nested inside a
// JSONB value (`data: { ref: ... }`) names a field inside that document, and a
// name inside a comment or a template literal is prose.
import fs from 'node:fs';

const colsFile = process.argv[2];
if (!colsFile) {
  console.error('usage: node tests/sql/row-maps.mjs <table.column file>');
  process.exit(2);
}
const schema = new Set(
  fs.readFileSync(colsFile, 'utf8').split('\n').map(l => l.trim()).filter(Boolean),
);

const src = fs.readFileSync('src/lib/backend.ts', 'utf8');
const start = src.indexOf('export const PORTED');
if (start < 0) {
  console.error('row-maps: FAILED — no PORTED export in src/lib/backend.ts');
  process.exit(1);
}
const block = src.slice(start, src.indexOf('\n};', start));
const entries = [...block.matchAll(/\n {2}(\w+): \{\n {4}table: '(\w+)'/g)];
if (!entries.length) {
  console.error('row-maps: FAILED — PORTED parsed to nothing; the shape of the file changed');
  process.exit(1);
}

const STRUCT = new Set(['table', 'orderCol', 'keepId', 'toRow', 'fromRow',
  'id', 'org_id', 'created_by_user_id']);

/** Top-level keys of the object literal that starts at or after `from`. */
function topLevelKeys(text, from) {
  const open = text.indexOf('({', from);
  if (open < 0) return [];
  let i = open + 2, depth = 1, keys = [], expectKey = true;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) i += text[i] === '\\' ? 2 : 1;
      i++;
      expectKey = false;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (ch === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i) + 2; continue; }
    if (ch === '{' || ch === '[' || ch === '(') { depth++; i++; continue; }
    if (ch === '}' || ch === ']' || ch === ')') { depth--; i++; expectKey = false; continue; }
    if (depth === 1) {
      if (ch === ',') { expectKey = true; i++; continue; }
      if (expectKey && /[A-Za-z_]/.test(ch)) {
        const m = /^([A-Za-z_]\w*)\s*:/.exec(text.slice(i, i + 80));
        if (m) { keys.push(m[1]); i += m[0].length; expectKey = false; continue; }
      }
    }
    i++;
  }
  return keys;
}

const problems = [];
entries.forEach((m, i) => {
  const coll = m[1];
  const table = m[2];
  const end = i + 1 < entries.length ? entries[i + 1].index : block.length;
  const body = block.slice(m.index + m[0].length, end);
  if (![...schema].some(c => c.startsWith(`${table}.`))) {
    problems.push(`${coll}: table ${table} does not exist`);
    return;
  }
  const writeAt = body.indexOf('toRow:');
  const writes = writeAt < 0 ? [] : topLevelKeys(body, writeAt);
  const readAt = body.indexOf('fromRow:');
  const reads = readAt < 0 ? [] : [...body.slice(readAt).matchAll(/r\.(\w+)/g)].map(x => x[1]);
  for (const k of new Set(writes)) {
    if (!STRUCT.has(k) && !schema.has(`${table}.${k}`)) {
      problems.push(`${coll}: writes ${table}.${k}, which does not exist`);
    }
  }
  for (const k of new Set(reads)) {
    if (!schema.has(`${table}.${k}`)) {
      problems.push(`${coll}: reads ${table}.${k}, which does not exist`);
    }
  }
});

if (problems.length) {
  console.error('row-maps: FAILED — the app names columns the merged schema does not have:');
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log(`row-maps: OK — ${entries.length} PORTED collections, every column exists`);
