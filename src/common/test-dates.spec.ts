import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * No database test names a date of the coming two years (30 November 2026).
 *
 * A date written down "ahead of today" is right until that day comes; then
 * the test fails on main, on the day of some deploy. Four did, or were about
 * to: a convention week of March 2027, a Memorial week of April 2027, a
 * member «since September 2026» read as inactive by spring, and «23 February
 * next year» taken for a Tuesday. A coming date is counted from today, or
 * put far away — 2083 has the weekdays of 2027.
 *
 * The window rolls with the calendar: a date of 2033 is fine today and is
 * named here two years before it comes, not on the day.
 */
describe('database tests do not name a date that is coming soon', () => {
  const dir = join(__dirname, '..', '..', 'test', 'db');
  // A day either side does not matter for a window of two years, so the
  // calendar day is read plainly here (not a congregation's «today»).
  const day = (d: Date) =>
    [
      d.getUTCFullYear(),
      String(d.getUTCMonth() + 1).padStart(2, '0'),
      String(d.getUTCDate()).padStart(2, '0'),
    ].join('-');
  // The real clock, even in the nightly run on faked days
  // (test/fake-date.setup.js moves Date only): read from a faked 29 February
  // 2028, the window reached 2030-01-15 and the night failed every evening
  // from 4 December 2026, while every pull request passed. The window is the
  // same two years for both now; the faked days test the code, not this list.
  const now = new Date(performance.timeOrigin + performance.now());
  const today = day(now);
  const until = day(
    new Date(
      Date.UTC(now.getUTCFullYear() + 2, now.getUTCMonth(), now.getUTCDate()),
    ),
  );

  it('every literal date in test/db is in the past or more than two years ahead', () => {
    const near: string[] = [];
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const lines = readFileSync(join(dir, name), 'utf8').split('\n');
      lines.forEach((line, i) => {
        // A real calendar date only — «2026-13-01» is a test of a refusal.
        const re = /\b(20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b/g;
        for (const m of line.matchAll(re)) {
          if (m[1] >= today && m[1] <= until)
            near.push(`${name}:${i + 1} ${m[1]}`);
        }
      });
    }
    expect(near).toEqual([]);
  });
});
