#!/usr/bin/env node
// In this repository the hooks are husky's (.husky/), so the stand's hook
// folder never ran here: two pushes with a Cyrillic word got through and
// cost a closed pull request each (#247 → #248, #250 → #251, 29 November
// 2026). .husky/pre-push runs this copy.
// Git is strictly English (Lionel, 16 October 2026): every commit message
// that leaves this machine. A pushed commit is never rewritten, so a Cyrillic
// word found later means a closed pull request and a new branch (17.11:
// app #233 → #234; 22.11: app #267 → #268). The gate's
// check-commit-english.mjs could not stop either: it reads commits, and the
// gate runs before the commit. This hook runs at the push itself.
//
// Checks only what this push sends: <remote sha>..<local sha>, or, for a new
// branch, what origin/main does not have. Wired by bootstrap.sh
// (core.hooksPath) into the server, app and stand clones.
const { execFileSync } = require('node:child_process');
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const ZERO = /^0+$/;
const input = require('node:fs').readFileSync(0, 'utf8');
const bad = [];
for (const line of input.split('\n').filter(Boolean)) {
  const [, localSha, , remoteSha] = line.split(' ');
  if (ZERO.test(localSha)) continue; // deleting a branch
  let range;
  if (!ZERO.test(remoteSha)) range = `${remoteSha}..${localSha}`;
  else {
    try { range = `${git('merge-base', localSha, 'origin/main')}..${localSha}`; }
    catch { range = localSha; }
  }
  const log = git('log', '--format=%h%x09%B%x00', range);
  for (const m of log.split('\0').map((s) => s.trim()).filter(Boolean)) {
    if (/[Ѐ-ӿ]/.test(m)) bad.push(m.split('\n')[0]);
  }
}
if (bad.length) {
  for (const b of bad) console.error(`✗ Not English: ${b}`);
  console.error('pre-push: commit messages are in English (a Cyrillic R in a decision number counts too). Amend while the commit is local, then push.');
  process.exit(1);
}
