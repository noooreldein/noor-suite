#!/usr/bin/env node
/**
 * The token block in src/styles/theme.css is a published interface: every app that carries
 * a copy of it (the restaurant ERP today) fails its own gate when this hash changes.
 * This script is the only place that decides what the hash is.
 *
 *   node scripts/tokens-hash.mjs          check the header against the block, exit 1 on drift
 *   node scripts/tokens-hash.mjs --fix    rewrite the header from the block
 *
 * What is hashed: the text between the tokens:start and tokens:end markers, with the
 * marker lines themselves excluded, trailing spaces and tabs stripped from every line,
 * and blank lines trimmed from the edges. Comments and everything outside the markers
 * are not covered, so the rest of the file can differ between apps.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const FILE = new URL('../src/styles/theme.css', import.meta.url);
const raw = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');

const blockMatch = raw.match(/\/\* tokens:start \*\/([\s\S]*?)\/\* tokens:end \*\//);
if (!blockMatch) {
  console.error('FAIL tokens: src/styles/theme.css has no /* tokens:start */ and /* tokens:end */ markers');
  process.exit(1);
}
const block = blockMatch[1]
  .split('\n')
  .map((line) => line.replace(/[ \t]+$/, ''))
  .join('\n')
  .trim();
const hash = createHash('sha256').update(block, 'utf8').digest('hex');

const fix = process.argv.includes('--fix');
const headerMatch = raw.match(/tokens-sha256:\s*([0-9a-f]{64}|PENDING)/);
if (!headerMatch) {
  console.error('FAIL tokens: the file header has no "tokens-sha256:" line');
  process.exit(1);
}
const declared = headerMatch[1];

if (fix) {
  if (declared === hash) {
    console.log(`ok    tokens: header already matches ${hash.slice(0, 16)}…`);
    process.exit(0);
  }
  writeFileSync(FILE, raw.replace(headerMatch[0], `tokens-sha256: ${hash}`), 'utf8');
  console.log(`fixed tokens: header set to ${hash}`);
  process.exit(0);
}

if (declared !== hash) {
  console.error(`FAIL tokens: header says ${declared}`);
  console.error(`     tokens: the block hashes to ${hash}`);
  console.error('     tokens: a copy of this file in another app will not match until the header is bumped there too');
  process.exit(1);
}
console.log(`ok    tokens: ${hash.slice(0, 16)}… matches the block`);
