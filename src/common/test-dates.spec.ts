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
 * named here two years before it comes, not on the day — or two years
 * before the next 29 February that the nightly run lives through.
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
  const now = new Date();
  const today = day(now);
  // The nightly run (scripts/test-on-dates.mjs) also lives through the next
  // 29 February, up to four years ahead, and reads this window from there.
  // A date of 4 December 2026 — 2030-01-15 — passed here and failed every
  // night: two years from 29 February 2028 reach it. So the window ends two
  // years after that day too, and a pull request fails where the night would.
  let leap = now.getUTCFullYear();
  const isLeap = (y: number) =>
    new Date(Date.UTC(y, 1, 29)).getUTCMonth() === 1;
  while (!isLeap(leap) || Date.UTC(leap, 1, 29, 10) < now.getTime()) leap += 1;
  const until = day(
    new Date(
      Math.max(
        Date.UTC(now.getUTCFullYear() + 2, now.getUTCMonth(), now.getUTCDate()),
        Date.UTC(leap + 2, 1, 28),
      ),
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
