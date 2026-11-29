#!/usr/bin/env node
// node enable-immutable.mjs owner/repo   - turns on immutable releases (equivalent: gh api -X PUT repos/<o>/<r>/immutable-releases)
import { execFileSync } from 'node:child_process';
const repo = process.argv[2];
if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) { console.error('usage: enable-immutable.mjs owner/repo'); process.exit(2); }
const gh = (a) => execFileSync('gh', a, { encoding: 'utf8' }).trim();
gh(['api', '-X', 'PUT', `repos/${repo}/immutable-releases`]);
const s = JSON.parse(gh(['api', `repos/${repo}/immutable-releases`]));
console.log(`${repo}: immutable releases enabled=${s.enabled}`);
process.exit(s.enabled ? 0 : 1);
