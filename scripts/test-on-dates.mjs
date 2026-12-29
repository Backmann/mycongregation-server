#!/usr/bin/env node
/**
 * The unit tests, run as if today were another day (30 November 2026).
 *
 * A test that names a date "ahead of today" is right until that day comes,
 * and then it fails on main — on the day of some deploy, about something
 * nobody touched. On 30 November 2026 one did (summer time in a test of the
 * stand), and running the suite on faked dates found three more waiting:
 * duties of a 2027 Memorial week (failing from April 2027), a convention
 * that ended 31 August 2027, and «23 February next year is a Tuesday»
 * (failing from 1 January 2027).
 *
 * The days asked are the ones where calendars break: the turn of the service
 * year, New Year's Eve late in the evening, 29 February, the two nights the
 * clocks change, and a year from now. Every test sees that day through
 * test/fake-date.setup.js; time moves on from it as usual.
 *
 * Usage: node scripts/test-on-dates.mjs  (exit 1 when any day fails)
 * The database tests are not run here: the database's own clock (now(),
 * current_date) cannot be moved with the tests', so they would fail for the
 * method, not for the code. test/db is guarded by src/common/test-dates.spec.ts.
 */
import { spawnSync } from 'node:child_process';

const now = new Date();
const y = now.getUTCFullYear();
const iso = (d) => d.toISOString().replace('.000', '');
const next = (make) => {
  for (let k = 0; k < 9; k++) {
    const d = make(y + k);
    if (d && d > now) return d;
  }
  return null;
};
const lastSunday = (year, month) => {
  const d = new Date(Date.UTC(year, month + 1, 0, 0, 30));
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d;
};
const days = [
  ['service year turns', next((yy) => new Date(Date.UTC(yy, 8, 1, 7)))],
  [
    'New Year, 23:30 in Berlin',
    next((yy) => new Date(Date.UTC(yy, 11, 31, 22, 30))),
  ],
  [
    '29 February',
    next((yy) => {
      const d = new Date(Date.UTC(yy, 1, 29, 10));
      return d.getUTCMonth() === 1 ? d : null;
    }),
  ],
  ['clocks go forward', next((yy) => lastSunday(yy, 2))],
  ['clocks go back', next((yy) => lastSunday(yy, 9))],
  ['a year from now', new Date(now.getTime() + 365 * 86_400_000)],
];

let failed = 0;
for (const [why, day] of days) {
  const at = iso(day);
  const r = spawnSync(
    'npx',
    [
      'jest',
      '--silent',
      '--setupFilesAfterEnv=<rootDir>/../test/fake-date.setup.js',
    ],
    { env: { ...process.env, FAKE_NOW: at }, encoding: 'utf8' },
  );
  const out = `${r.stdout}\n${r.stderr}`;
  const line =
    out.split('\n').find((l) => l.startsWith('Tests:')) ?? '(no summary)';
  console.log(
    `${r.status === 0 ? 'OK  ' : 'FAIL'} ${at}  ${why}  — ${line.trim()}`,
  );
  if (r.status !== 0) {
    failed++;
    // Each failed test with the first line of what went wrong: the name alone
    // did not say that a failure had nothing to do with the day.
    const lines = out.split('\n');
    const said = new Set();
    lines.forEach((l, i) => {
      if (!l.startsWith('  ● ') || said.has(l)) return;
      said.add(l);
      const why = lines.slice(i + 1).find((x) => x.trim());
      console.log(`     ${l.trim()}\n         ${(why ?? '').trim()}`);
    });
  }
}
if (failed) {
  console.error(
    `\n${failed} of ${days.length} days failed: most likely a test names a date that is coming.`,
  );
  console.error(
    'Count it from today, or use a far year (2083 has the weekdays of 2027). One day alone, with an error that names no date: a test that does not wait.',
  );
  process.exit(1);
}
console.log(`\nAll ${days.length} days pass.`);
