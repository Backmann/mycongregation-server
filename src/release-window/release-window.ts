import type { DataSource } from 'typeorm';
import { Congregation } from '../entities/congregation.entity';
import { MeetingSettings } from '../entities/meeting-settings.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { minutesOfDayIn, todayIn } from '../common/congregation-clock';
import {
  loadWeekRulesContext,
  rulesFromContext,
  type WeekRulesContext,
} from '../common/week-rules.service';

/**
 * NO RELEASE WHILE A MEETING IS HELD (29 December 2026).
 *
 * Replacing the server takes it away for three to eleven seconds. Between
 * 14 October and 27 December eleven releases went out while a meeting ran —
 * the last in the middle of a talk — and the screen on the stage, which asks
 * every two seconds, went grey each time. So a release waits from half an
 * hour before a meeting until it is certainly over.
 */
export const BEFORE_MIN = 30;
/** An hour and three quarters, and three quarters of an hour to spare. */
export const AFTER_MIN = 150;

/** The Monday of the week a date lies in. */
export function mondayOf(dateISO: string): string {
  const d = new Date(`${dateISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const minutesOf = (hhmm: string | null | undefined): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Whether `minute` of `today` lies in the window of a meeting held then. */
export function inMeetingWindow(
  ctx: WeekRulesContext,
  today: string,
  minute: number,
): boolean {
  const starts: (number | null)[] = [];
  if (ctx.versions.length) {
    const rules = rulesFromContext(ctx, mondayOf(today));
    for (const m of rules.meetings) {
      if (m.date === today) starts.push(minutesOf(rules.timeOf(m.kind)));
    }
  }
  // The Memorial takes the place of a meeting and is no meeting of the week;
  // a special meeting of a visit is a gathering of its own.
  for (const e of [...ctx.memorials, ...(ctx.specials ?? [])]) {
    if (e.date === today) starts.push(minutesOf(e.time));
  }
  return starts.some(
    (s) => s !== null && minute >= s - BEFORE_MIN && minute < s + AFTER_MIN,
  );
}

/** Whether any congregation holds a meeting now, or will within half an hour. */
export async function meetingNow(
  db: DataSource,
  now = new Date(),
): Promise<boolean> {
  const congregations = await db
    .getRepository(Congregation)
    .find({ select: { id: true, timezone: true } });
  for (const c of congregations) {
    const ctx = await loadWeekRulesContext(
      db.getRepository(MeetingSettings),
      db.getRepository(SpecialEvent),
      c.id,
    );
    if (
      inMeetingWindow(
        ctx,
        todayIn(now, c.timezone),
        minutesOfDayIn(now, c.timezone),
      )
    )
      return true;
  }
  return false;
}
