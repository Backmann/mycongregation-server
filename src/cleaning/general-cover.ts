import { IsNull, LessThanOrEqual, Repository } from 'typeorm';
import { SpecialEvent } from '../entities/special-event.entity';
import { GENERAL_CLEANING_TYPE } from '../special-events/event-shape';

/**
 * WHICH WEEKS A GENERAL CLEANING COVERS (cleaning R-11, 5 December 2026).
 *
 * The general cleaning is the weekly one plus the yearly extras (R-07), so a
 * week that has one needs no weekly cleaning of a group: Lionel, «конечно,
 * генеральная уборка заменяет еженедельную». It covers EVERY week it
 * touches, from its first day to its last — a cleaning from Saturday to
 * Monday covers both weeks. One rule, asked from everywhere the weekly
 * cleaning is spoken of: reminders, the digest, the agenda, Home, the fill.
 */
export interface GeneralCover {
  eventId: string;
  date: string;
  time: string | null;
}

/** Monday of the week of a calendar date. */
export function mondayOfDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function plusDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The weeks from `fromWeek` (a Monday) up to `toWeek` (a Monday, included)
 * that a general cleaning covers, each with the cleaning that covers it.
 */
export async function generalWeeks(
  events: Repository<SpecialEvent>,
  congregationId: string,
  fromWeek: string,
  toWeek: string,
): Promise<Map<string, GeneralCover>> {
  const rows = await events.find({
    where: {
      congregationId,
      type: GENERAL_CLEANING_TYPE,
      date: LessThanOrEqual(plusDays(toWeek, 6)),
      deletedAt: IsNull(),
    },
    select: { id: true, date: true, endDate: true, time: true },
  });
  const out = new Map<string, GeneralCover>();
  for (const e of rows) {
    const first = String(e.date).slice(0, 10);
    const last = String(e.endDate ?? e.date).slice(0, 10);
    if (last < fromWeek) continue;
    for (
      let w = mondayOfDate(first);
      w <= mondayOfDate(last);
      w = plusDays(w, 7)
    ) {
      if (w < fromWeek || w > toWeek || out.has(w)) continue;
      out.set(w, { eventId: e.id, date: first, time: e.time ?? null });
    }
  }
  return out;
}
