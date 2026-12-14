/** A workflow that cannot be triggered by the file it guards is not a gate.
 *
 *  The Compose Smoke Test named three of the six scripts its job runs, so role-matrix.mjs
 *  could be edited — and was — without ever re-running the workflow that executes it. The
 *  Schema Drift filter had the same shape: five gates it runs were absent from its paths.
 *
 *  This reads every workflow, collects the repository files its steps mention, and fails when
 *  a push-triggered workflow with a `paths:` filter mentions a file that filter cannot match.
 *  A workflow with no `paths:` runs on every push and is never wrong in this way.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = '.github/workflows';
const REF = /(?:^|[\s'"`=(])((?:tests|scripts|deploy|docs|src|public)\/[\w./@-]+)/g;

const files = readdirSync(DIR).filter(f => /\.ya?ml$/.test(f)).sort();
const problems = [];

for (const f of files) {
  const text = readFileSync(join(DIR, f), 'utf8');
  const pushBlock = text.split(/\non:/)[1]?.split(/\npermissions:|\njobs:/)[0] ?? '';
  const hasPush = /^\s*push:/m.test(pushBlock);
  if (!hasPush) continue;
  const pathsSection = pushBlock.split(/paths:/)[1] ?? null;
  if (pathsSection === null) continue; // no filter: runs on every push
  const paths = [...pathsSection.matchAll(/-\s*'([^']+)'/g)].map(m => m[1]);
  const covered = (p) => paths.some(g => g === p || (g.endsWith('/**') && p.startsWith(g.slice(0, -2))) || p.startsWith(g + '/'));
  // Comments are prose about a file, not a file the job runs: a note pointing at
  // docs/HANDOFF.md is not a reason to trigger a Docker build. Strip them before matching.
  const runnable = text.split('\n')
    .filter(line => !/^\s*#/.test(line))
    .map(line => line.replace(/\s+#\s.*$/, ''))
    .join('\n');
  const refs = new Set();
  for (const m of runnable.matchAll(REF)) refs.add(m[1].replace(/[.,;:)]+$/, ''));
  for (const r of refs) {
    // a glob or a directory reference is the author pointing at a set, not a file
    if (r.includes('*')) continue;
    if (!covered(r)) problems.push(`${f}: runs ${r}, but its paths: filter cannot match it`);
  }
}

if (problems.length) {
  console.error('workflow path filters do not cover what the jobs run:\n');
  for (const p of problems) console.error('  ' + p);
  console.error('\nA gate that cannot be triggered by the file it guards is not a gate.');
  process.exit(1);
}
console.log(`ok    workflows: ${files.length} read, every push filter covers the files its steps run`);
