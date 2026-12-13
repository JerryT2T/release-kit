#!/usr/bin/env node
// release-kit publisher. Used by .github/workflows/publish.yml AND runnable locally
// (uses the caller's `gh` login). Node >= 20, no dependencies, needs the `gh` CLI.
//
//   node publish-local.mjs publish --app my-app --name "My App" --repo JerryT2T/my-app-releases \
//        --channel alpha --version 1.2.3 --source-repo JerryT2T/my-app --source-tag alpha/v1.2.3 \
//        --source-commit <sha> --dir ./dist [--files "MyApp-*.exe,MyApp-portable-x64.zip"] [--notes-file notes.md]
//   node publish-local.mjs pointer --repo o/r --channel alpha --manifest latest.json [--pointer-branch release-channels]
//   node publish-local.mjs promote --repo JerryT2T/my-app-releases --version 1.2.3 [--to stable|beta]
//   node publish-local.mjs brand --repo JerryT2T/my-app-releases [--brand-dir brand] [--brand-path brand]
//
// Brand kit: publish also mirrors the source repo's brand/icon.png and brand/promo.(jpg|png|webp)
// (--brand-dir, default ./brand when it exists) to <brand-path> on the releases repo's default branch,
// so a hub that reads the public releases repo shows the current icon and detail image. Skipped when
// the releases repo is the source repo (its brand/ is already public) or no brand dir exists.
//
// Every option can also come from env RK_<UPPER_SNAKE> (e.g. RK_SOURCE_TAG).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';

import { isHigherThanAll } from './semver.mjs';

const GENERATED =['SHA256SUMS.txt', 'latest.json'];
const CHANNELS = ['alpha', 'beta', 'stable'];

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = {};
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) throw new Error(`Unexpected argument: ${rest[i]}`);
    o[rest[i].slice(2)] = rest[++i];
  }
  const get = (k) => o[k] ?? process.env['RK_' + k.toUpperCase().replace(/-/g, '_')] ?? '';
  return { cmd, get };
}

function gh(args, { input, allowFail = false } = {}) {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${(e.stderr || e.message).toString().trim()}`);
  }
}
const ghJson = (args, opts) => { const r = gh(args, opts); return r === null ? null : JSON.parse(r || 'null'); };

function need(get, keys) {
  const missing = keys.filter((k) => !get(k));
  if (missing.length) throw new Error(`Missing required option(s): ${missing.map((m) => '--' + m).join(', ')}`);
}

function globToRe(g) {
  return new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
}
function sha256(file) { return createHash('sha256').update(readFileSync(file)).digest('hex'); }
function kind(name) {
  if (/-setup-/i.test(name)) return 'installer';
  if (/portable/i.test(name) && /\.zip$/i.test(name)) return 'portable';
  if (/\.exe$/i.test(name)) return 'exe';
  return 'other';
}
const log = (m) => console.log(`[release-kit] ${m}`);

function releaseByTag(repo, tag) {
  // `gh release view` also finds drafts when the token may push to the repo.
  const r = ghJson(['release', 'view', tag, '--repo', repo, '--json', 'tagName,isDraft,isPrerelease,isImmutable,assets,url,body'], { allowFail: true });
  if (r) return r;
  // drafts have no tag yet, look them up by name in the list
  const list = ghJson(['release', 'list', '--repo', repo, '--limit', '100', '--json', 'tagName,isDraft,name']) || [];
  const d = list.find((x) => x.isDraft && (x.tagName === tag || x.name === tag));
  return d ? { ...d, draftOnly: true } : null;
}

// True when `version` is higher (SemVer) than every other published stable release, i.e. it may become "latest".
// Otherwise the caller passes --latest=false so the existing latest stays untouched.
function shouldBeLatest(repo, version, selfTag) {
  const out = gh(['api', '--paginate', `repos/${repo}/releases?per_page=100`, '--jq', '.[] | select(.draft==false and .prerelease==false) | .tag_name']);
  const tags = out.split(/\r?\n/).map((s) => s.trim()).filter((t) => t && t !== selfTag);
  return isHigherThanAll(version, tags);
}

// Branch for pointer files: explicit option > 'release-channels' when the releases repo is also the
// source repo (never write onto a source repo's protected main) > default branch of a dedicated releases repo.
function pointerBranch(get, repo, sourceRepo) {
  const explicit = get('pointer-branch');
  if (explicit) return explicit;
  const caller = process.env.GITHUB_REPOSITORY || '';
  if ((caller && caller.toLowerCase() === repo.toLowerCase()) || (sourceRepo && sourceRepo.toLowerCase() === repo.toLowerCase())) return 'release-channels';
  return '';
}

function ensureOrphanBranch(repo, branch, path, content) {
  if (ghJson(['api', `repos/${repo}/git/ref/heads/${branch}`], { allowFail: true })) return false;
  const tree = ghJson(['api', '-X', 'POST', `repos/${repo}/git/trees`, '--input', '-'], { input: JSON.stringify({ tree: [{ path, mode: '100644', type: 'blob', content }] }) });
  const commit = ghJson(['api', '-X', 'POST', `repos/${repo}/git/commits`, '--input', '-'], { input: JSON.stringify({ message: `release-kit: init ${branch}`, tree: tree.sha, parents: [] }) });
  gh(['api', '-X', 'POST', `repos/${repo}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${commit.sha}`]);
  log(`created orphan branch ${branch}`);
  return true;
}

function writePointer(repo, channel, manifest, branch = '') {
  // Mutable per-channel pointer: channels/<channel>.json (on `branch`, default branch when empty).
  // Release assets are immutable, so this is the only place the *current* channel of a version is authoritative.
  const path = `channels/${channel}.json`;
  const content = JSON.stringify(manifest, null, 2) + '\n';
  if (process.env.RK_DRY_RUN === 'true') { log(`dry-run: would write ${repo}:${branch || '(default branch)'}:${path} -> v${manifest.version}`); return; }
  if (branch && ensureOrphanBranch(repo, branch, path, content)) return;
  const q = branch ? `?ref=${encodeURIComponent(branch)}` : '';
  const existing = ghJson(['api', `repos/${repo}/contents/${path}${q}`], { allowFail: true });
  if (existing?.content && Buffer.from(existing.content, 'base64').toString('utf8') === content) return;
  const args = ['api', '-X', 'PUT', `repos/${repo}/contents/${path}`, '-f', `message=release-kit: ${channel} -> v${manifest.version}`,
    '-f', `content=${Buffer.from(content).toString('base64')}`];
  if (branch) args.push('-f', `branch=${branch}`);
  if (existing?.sha) args.push('-f', `sha=${existing.sha}`);
  gh(args);
  log(`pointer ${branch || 'default'}:${path} -> v${manifest.version}`);
}

function pointerCmd(get) {
  need(get, ['repo', 'channel', 'manifest']);
  const m = JSON.parse(readFileSync(get('manifest'), 'utf8'));
  writePointer(get('repo'), get('channel'), m, pointerBranch(get, get('repo'), m.sourceRepo));
}

const BRAND_FILES = /^(icon\.png|promo\.(jpe?g|png|webp))$/i;
// Mirrors brand files into the releases repo's default branch; unchanged files are left alone (blob sha compare).
function mirrorBrand(repo, dir, path = 'brand') {
  if (!dir || !existsSync(dir)) { log('brand: no brand dir, skipped'); return; }
  const files = readdirSync(dir).filter((f) => BRAND_FILES.test(f));
  if (!files.length) { log(`brand: nothing to mirror in ${dir}`); return; }
  for (const f of files) {
    const buf = readFileSync(join(dir, f));
    const target = `${path.replace(/\/+$/, '')}/${f}`;
    const blobSha = createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
    if (process.env.RK_DRY_RUN === 'true') { log(`dry-run: would write ${repo}:${target}`); continue; }
    const existing = ghJson(['api', `repos/${repo}/contents/${target}`], { allowFail: true });
    if (existing?.sha === blobSha) continue;
    const body = { message: `release-kit: brand ${f}`, content: buf.toString('base64'), ...(existing?.sha ? { sha: existing.sha } : {}) };
    gh(['api', '-X', 'PUT', `repos/${repo}/contents/${target}`, '--input', '-'], { input: JSON.stringify(body) });
    log(`brand ${target} updated`);
  }
}
function brandCmd(get) {
  need(get, ['repo']);
  mirrorBrand(get('repo'), get('brand-dir') || 'brand', get('brand-path') || 'brand');
}

function publish(get) {
  need(get, ['app', 'name', 'repo', 'channel', 'version', 'source-repo', 'source-tag', 'source-commit', 'dir']);
  const repo = get('repo'), channel = get('channel'), version = get('version').replace(/^v/, ''), dir = get('dir');
  if (!CHANNELS.includes(channel)) throw new Error(`channel must be one of ${CHANNELS.join('|')}`);
  if (!/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`version must be semver, got "${version}"`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`repo must be owner/name, got "${repo}"`);
  const tag = `v${version}`;

  // 1. collect + verify files
  const all = readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile() && !GENERATED.includes(f));
  const patterns = (get('files') || '*').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const files = new Set();
  for (const p of patterns) {
    const re = globToRe(p);
    const hit = all.filter((f) => re.test(f));
    if (!hit.length) throw new Error(`Expected file missing: no file in ${dir} matches "${p}" (have: ${all.join(', ') || 'nothing'})`);
    hit.forEach((f) => files.add(f));
  }
  const names = [...files].sort();
  const dup = names.filter((n) => /\s/.test(n));
  if (dup.length) throw new Error(`Asset names must not contain whitespace: ${dup.join(', ')}`);

  // 2. sums + manifest
  const info = names.map((n) => ({ name: n, size: statSync(join(dir, n)).size, sha256: sha256(join(dir, n)) }));
  const base = `https://github.com/${repo}/releases`;
  const manifest = {
    schema: 1, app: get('app'), name: get('name'), version, channel, tag,
    sourceRepo: get('source-repo'), sourceCommit: get('source-commit'),
    publishedAt: new Date().toISOString(), notesUrl: `${base}/tag/${tag}`,
    assets: info.map((a) => ({ name: a.name, kind: kind(a.name), size: a.size, sha256: a.sha256, url: `${base}/download/${tag}/${a.name}` })),
  };
  const out = mkdtempSync(join(tmpdir(), 'release-kit-'));
  const sums = info.map((a) => `${a.sha256}  ${a.name}`).join('\n') + '\n';

  // 3. idempotency
  const existing = releaseByTag(repo, tag);
  if (existing && !existing.isDraft && !existing.draftOnly) {
    const have = new Map((existing.assets || []).map((a) => [a.name, a]));
    const wantNames = [...names, ...GENERATED];
    const missing = wantNames.filter((n) => !have.has(n));
    const mismatch = info.filter((a) => have.has(a.name) && have.get(a.name).size !== a.size);
    // compare the content hash via SHA256SUMS of the published release
    let sumsOk = false;
    try {
      const tmp = mkdtempSync(join(tmpdir(), 'rk-chk-'));
      gh(['release', 'download', tag, '--repo', repo, '--pattern', 'SHA256SUMS.txt', '--dir', tmp, '--clobber']);
      sumsOk = readFileSync(join(tmp, 'SHA256SUMS.txt'), 'utf8').trim() === sums.trim();
      rmSync(tmp, { recursive: true, force: true });
    } catch { /* fall through to failure */ }
    if (!missing.length && !mismatch.length && sumsOk) {
      log(`${repo} ${tag} is already published with identical assets - nothing to do.`);
      return writeOutputs({ tag, url: existing.url, published: 'false', noop: 'true' });
    }
    throw new Error(`${repo} ${tag} is already published with DIFFERENT content (missing: ${missing.join(',') || '-'}; size mismatch: ${mismatch.map((m) => m.name).join(',') || '-'}; sums equal: ${sumsOk}). Published releases are immutable - bump the version.`);
  }
  if (existing) { log(`removing stale draft ${tag} from an earlier failed run`); gh(['release', 'delete', tag, '--repo', repo, '--yes'], { allowFail: true }); }

  writeFileSync(join(out, 'SHA256SUMS.txt'), sums);
  writeFileSync(join(out, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n');

  // 4. draft -> upload -> verify -> publish
  const notes = get('notes-file') ? readFileSync(get('notes-file'), 'utf8')
    : get('notes') ? get('notes')
    : `${get('name')} ${version} (${channel})\n\nBuilt from \`${get('source-tag')}\` (${get('source-commit').slice(0, 7)}).\n\nVerify downloads with \`SHA256SUMS.txt\`. Builds are unsigned - see the README for the SmartScreen note.\n`;
  const notesFile = join(out, 'notes.md'); writeFileSync(notesFile, notes);
  const prerelease = channel !== 'stable';
  // Same-repo release (source commit exists in the releases repo): tag must land on the built commit,
  // not on the default branch head. Dedicated releases repos do not have the commit, so no target there.
  const sourceCommit = get('source-commit');
  const commitHere = /^[0-9a-f]{40}$/i.test(sourceCommit) && gh(['api', `repos/${repo}/commits/${sourceCommit}`, '--jq', '.sha'], { allowFail: true });
  const target = commitHere ? ['--target', sourceCommit] : [];
  if (!target.length) log(`source commit not in ${repo}; tag ${tag} will point at its default branch head`);
  gh(['release', 'create', tag, '--repo', repo, '--draft', '--title', `${get('name')} ${version}`, '--notes-file', notesFile, ...target, ...(prerelease ? ['--prerelease'] : [])]);
  const uploads = [...names.map((n) => join(dir, n)), join(out, 'SHA256SUMS.txt'), join(out, 'latest.json')];
  gh(['release', 'upload', tag, '--repo', repo, ...uploads]);
  const draft = ghJson(['release', 'view', tag, '--repo', repo, '--json', 'assets']);
  const got = new Set(draft.assets.map((a) => a.name));
  const lacking = [...names, ...GENERATED].filter((n) => !got.has(n));
  if (lacking.length) throw new Error(`Upload incomplete, draft ${tag} left in place for inspection; missing: ${lacking.join(', ')}`);
  const makeLatest = !prerelease && shouldBeLatest(repo, version, tag);
  if (!prerelease && !makeLatest) log(`${tag} is not higher than the current latest release; latest stays untouched`);
  gh(['release', 'edit', tag, '--repo', repo, '--draft=false', `--prerelease=${prerelease}`, `--latest=${makeLatest}`]);
  const pub = ghJson(['release', 'view', tag, '--repo', repo, '--json', 'url,isImmutable']);
  log(`published ${repo} ${tag} (${channel}, immutable=${pub.isImmutable}) ${pub.url}`);
  writePointer(repo, channel, manifest, pointerBranch(get, repo, get('source-repo')));
  // Best effort: a failed brand mirror never fails a published release.
  if (repo !== get('source-repo')) { try { mirrorBrand(repo, get('brand-dir') || 'brand', get('brand-path') || 'brand'); } catch (e) { log(`brand mirror failed: ${e.message}`); } }
  writeOutputs({ tag, url: pub.url, published: 'true', noop: 'false' });
  rmSync(out, { recursive: true, force: true });
}

function promote(get) {
  need(get, ['repo', 'version']);
  const repo = get('repo'), to = get('to') || 'stable', tag = `v${get('version').replace(/^v/, '')}`;
  if (!['beta', 'stable'].includes(to)) throw new Error('--to must be beta or stable');
  const rel = ghJson(['release', 'view', tag, '--repo', repo, '--json', 'isDraft,isPrerelease,url,body,assets']);
  if (rel.isDraft) throw new Error(`${tag} is still a draft - publish it first`);
  // The channel asset is immutable; read the manifest and re-emit it with the new channel as pointer.
  const tmp = mkdtempSync(join(tmpdir(), 'rk-promote-'));
  gh(['release', 'download', tag, '--repo', repo, '--pattern', 'latest.json', '--dir', tmp, '--clobber']);
  const manifest = JSON.parse(readFileSync(join(tmp, 'latest.json'), 'utf8'));
  rmSync(tmp, { recursive: true, force: true });
  const rank = (c) => CHANNELS.indexOf(c);
  const current = rel.isPrerelease ? (manifest.promotedTo || manifest.channel) : 'stable';
  if (rank(to) < rank(current)) throw new Error(`${tag} is already ${current}; cannot demote to ${to}`);
  const stable = to === 'stable';
  const marker = `\n\n<!-- release-kit: promoted to ${to} at ${new Date().toISOString()} -->\nPromoted to **${to}** (same binaries, no rebuild).`;
  const body = (rel.body || '').replace(/\n*<!-- release-kit: promoted[\s\S]*$/, '') + marker;
  const f = mkdtempSync(join(tmpdir(), 'rk-notes-')); const nf = join(f, 'n.md'); writeFileSync(nf, body);
  const makeLatest = stable && shouldBeLatest(repo, tag.slice(1), tag);
  if (stable && !makeLatest) log(`${tag} is not higher than the current latest release; latest stays untouched`);
  gh(['release', 'edit', tag, '--repo', repo, `--prerelease=${!stable}`, `--latest=${makeLatest}`, '--notes-file', nf]);
  rmSync(f, { recursive: true, force: true });
  writePointer(repo, to, { ...manifest, channel: to, promotedFrom: manifest.channel, promotedAt: new Date().toISOString() }, pointerBranch(get, repo, manifest.sourceRepo));
  log(`promoted ${repo} ${tag}: ${current} -> ${to} (assets untouched; latest.json asset still says "${manifest.channel}", use channels/${to}.json or the prerelease flag)`);
  writeOutputs({ tag, url: rel.url, published: 'false', noop: 'false' });
}

function writeOutputs(o) {
  if (!process.env.GITHUB_OUTPUT) return;
  const lines = Object.entries(o).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  writeFileSync(process.env.GITHUB_OUTPUT, lines, { flag: 'a' });
}

try {
  const { cmd, get } = parseArgs(process.argv.slice(2));
  if (cmd === 'publish') publish(get);
  else if (cmd === 'promote') promote(get);
  else if (cmd === 'pointer') pointerCmd(get);
  else if (cmd === 'brand') brandCmd(get);
  else { console.error('usage: publish-local.mjs publish|promote|pointer|brand [--option value ...]  (see header)'); process.exit(2); }
} catch (e) {
  console.error(`[release-kit] ERROR: ${e.message}`);
  process.exit(1);
}
void basename;
