// Migration lint (runs in the pipeline before any database is touched).
// Fails if anything that reaches production (common/ + production/) mentions a staging-only name:
//  - every role and policy created in staging/ (derived automatically), plus a fixed deny-list;
//  - or creates a role outside the production role allow-list;
//  - or the migrations folder holds an environment folder nobody declared.
// Usage: node db/check-migrations.mjs <migrations-dir>
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: check-migrations.mjs <migrations-dir>'); process.exit(2); }

const ENV_FOLDERS = ['common', 'staging', 'production'];
const PRODUCTION_PATH = ['common', 'production'];
const DENY_ALWAYS = ['journey_reader'];
const PRODUCTION_ROLE_ALLOW = ['ng_owner', 'ng_app', 'engine_app'];

const sqlFiles = (sub) => readdirSync(join(dir, sub)).filter((f) => f.endsWith('.sql')).sort().map((f) => join(sub, f));
const read = (rel) => readFileSync(join(dir, rel), 'utf8');
const stripComments = (s) => s.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

let failures = 0;
const result = (ok, id, msg) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${msg}`); };

const folders = readdirSync(dir).filter((f) => statSync(join(dir, f)).isDirectory());
const unknown = folders.filter((f) => !ENV_FOLDERS.includes(f));
result(unknown.length === 0, 'MC01', `only declared environment folders exist (${folders.join(', ')})${unknown.length ? ' unknown: ' + unknown.join(', ') : ''}`);

// Names created in staging (comments are ignored, so a comment cannot hide or fake a name).
const stagingNames = new Set(DENY_ALWAYS);
for (const f of sqlFiles('staging')) {
  const s = stripComments(read(f));
  for (const m of s.matchAll(/CREATE\s+ROLE\s+"?([A-Za-z_][\w$]*)"?/gi)) stagingNames.add(m[1].toLowerCase());
  for (const m of s.matchAll(/CREATE\s+POLICY\s+"?([A-Za-z_][\w$]*)"?/gi)) stagingNames.add(m[1].toLowerCase());
}
console.log(`     staging-only names: ${[...stagingNames].sort().join(', ')}`);

const prodFiles = PRODUCTION_PATH.flatMap(sqlFiles);
for (const f of prodFiles) {
  const text = read(f); // comments included on purpose: production files should not mention them at all
  const hits = [...stagingNames].filter((n) => new RegExp(`\\b${n}\\b`, 'i').test(text));
  result(hits.length === 0, 'MC02', `${f} mentions no staging-only name${hits.length ? ' -> found: ' + hits.join(', ') : ''}`);
  const created = [...stripComments(text).matchAll(/CREATE\s+ROLE\s+"?([A-Za-z_][\w$]*)"?/gi)].map((m) => m[1].toLowerCase());
  const outside = created.filter((r) => !PRODUCTION_ROLE_ALLOW.includes(r));
  result(outside.length === 0, 'MC03', `${f} creates only allow-listed roles${created.length ? ' (' + created.join(', ') + ')' : ''}${outside.length ? ' -> outside list: ' + outside.join(', ') : ''}`);
}

console.log(`${failures === 0 ? 'PASS' : 'FAIL'} migration lint: ${prodFiles.length} production-path files checked, ${failures} failure(s)`);
process.exit(failures ? 1 : 0);
