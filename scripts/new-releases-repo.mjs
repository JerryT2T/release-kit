#!/usr/bin/env node
// Creates a public "<repo>-releases" repo with README template and immutable releases enabled.
//   node new-releases-repo.mjs --owner JerryT2T --app hll-overlay --name "HLL Overlay" --asset HllOverlay-Setup-x64.exe
// Idempotent: an existing repo only gets immutable releases enabled.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const o = {};
for (let i = 2; i < process.argv.length; i += 2) o[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
for (const k of ['app', 'name']) if (!o[k]) { console.error(`missing --${k}`); process.exit(2); }
const owner = o.owner || 'JerryT2T';
const repo = o.repo || `${o.app}-releases`;
const full = `${owner}/${repo}`;
const dry = o['dry-run'] === 'true';
const git = (cwd, a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const gh = (a, ok) => { try { return execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (e) { if (ok) return null; throw new Error(e.stderr || e.message); } };

const tpl = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'RELEASES-README.md'), 'utf8')
  .replaceAll('{{NAME}}', o.name).replaceAll('{{REPO}}', full).replaceAll('{{ASSET}}', o.asset || `${o.name.replace(/\s+/g, '')}-Setup-x64.exe`)
  .replaceAll('{{SOURCE}}', o.source || 'private source repository');

if (dry ? true : gh(['repo', 'view', full, '--json', 'name'], true) === null) {
  const dir = mkdtempSync(join(tmpdir(), 'nrr-'));
  writeFileSync(join(dir, 'README.md'), tpl);
  // gh repo create --source needs an existing git repository with a commit
  git(dir, ['init', '-b', 'main']);
  git(dir, ['add', 'README.md']);
  git(dir, ['-c', 'user.name=release-kit', '-c', 'user.email=release-kit@users.noreply.github.com', 'commit', '-m', 'Initial README']);
  if (dry) { console.log(`dry-run ok: ${dir} (HEAD ${git(dir, ['rev-parse', '--short', 'HEAD']).trim()}), would create ${full}`); process.exit(0); }
  gh(['repo', 'create', full, '--public', '--description', `${o.name} - download releases`, '--source', dir, '--push', ...(o.homepage ? ['--homepage', o.homepage] : [])]);
  console.log(`created ${full}`);
} else console.log(`${full} exists`);

gh(['api', '-X', 'PUT', `repos/${full}/immutable-releases`]);
const s = JSON.parse(gh(['api', `repos/${full}/immutable-releases`]));
console.log(`immutable releases: ${s.enabled}`);
if (!s.enabled) process.exit(1);
