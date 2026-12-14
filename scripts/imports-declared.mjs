#!/usr/bin/env node
/**
 * Every package a script imports must be declared in package.json, and installed.
 *
 *   node scripts/imports-declared.mjs [--root DIR]
 *
 * Why this exists: surface-audit, keyboard-audit and affordance-audit imported `puppeteer-core`,
 * and it was in neither package.json nor package-lock.json. It was sitting in the node_modules of
 * the machine they were written on, so they ran there and could not run after any clean install.
 * The first CI run that actually called them said `Cannot find package 'puppeteer-core'` three
 * times, which is the third shape a fictional check takes: a gate that runs only where it was born.
 *
 * Two different things are checked:
 *   - declared: the package name is in dependencies/devDependencies/optional/peer. An import that
 *     is not declared is a script that works on one machine.
 *   - installed: the package is actually in node_modules. A declared package that is absent means
 *     this tree was not installed from the lockfile, so its numbers are about a tree nobody else
 *     can reproduce.
 *
 * Source text has prose in it. A plain regex over the raw file read `from '` inside a template
 * literal in tests/e2e/invoice-flow.mjs as an import of a package whose name was seventy
 * characters of JavaScript - a false positive that would have made this gate the thing it exists
 * to catch. Comments and template literals are blanked first, and the patterns are anchored to
 * statement position, so only import syntax counts. Template interpolation nesting is not
 * modelled: a backtick inside ${} ends the literal early. That is a limit of this stripper, not of
 * the rule it checks.
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinModules } from 'node:module';

const argv = process.argv.slice(2);
const rootAt = argv.indexOf('--root');
const ROOT = rootAt >= 0 ? resolve(argv[rootAt + 1]) : resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIRS = ['scripts', 'tests'];

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const declared = new Set([
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.devDependencies ?? {}),
  ...Object.keys(pkg.optionalDependencies ?? {}),
  ...Object.keys(pkg.peerDependencies ?? {}),
]);
const builtins = new Set(builtinModules);

/** Blank comments and template literals, keeping every other byte in place. */
const strip = (text) => {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (c === '`') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '`') { j++; break; }
        j++;
      }
      out += ' '.repeat(j - i);
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
};

const PATTERNS = [
  /^[ \t]*import\s+[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/gm,
  /^[ \t]*import\s*['"]([^'"]+)['"]/gm,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

const walk = (dir) => {
  const out = [];
  let entries;
  try { entries = readdirSync(dir); } catch { return out; }
  for (const name of entries) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(mjs|js)$/.test(name)) out.push(p);
  }
  return out;
};

const packageOf = (spec) => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);

const files = DIRS.flatMap((d) => walk(join(ROOT, d)));
const problems = [];
const packages = new Set();
let specCount = 0;

for (const file of files) {
  const text = strip(readFileSync(file, 'utf8'));
  const rel = file.slice(ROOT.length + 1);
  for (const re of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const spec = m[1];
      if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) continue;
      const name = packageOf(spec);
      if (builtins.has(spec) || builtins.has(name)) continue;
      specCount++;
      packages.add(name);
      if (!declared.has(name)) {
        problems.push(`${rel}: imports '${spec}', and package.json does not declare '${name}'`);
      } else if (!existsSync(join(ROOT, 'node_modules', name))) {
        problems.push(`${rel}: imports '${spec}', which is declared but not installed (node_modules/${name} is missing)`);
      }
    }
  }
}

if (problems.length) {
  console.error('a script imports a package this tree does not promise to have:\n');
  for (const p of problems) console.error('  ' + p);
  console.error('\nA gate that only runs on the machine it was written on is not a gate.');
  process.exit(1);
}
console.log(`ok    imports: ${files.length} script files, ${specCount} bare import(s) across ${packages.size} package(s), every one declared and installed`);
