import { BadRequestException } from '@nestjs/common';
import { inviteesOf } from './invitations';

/**
 * What an event must look like to be saved (27 September).
 *
 * The form always sent tidy values, so nobody noticed that the server took
 * anything: an hour written as any text up to fifty characters, an end
 * before the start, a «link» that was not one, a kind nobody knows. Each of
 * these is refused now with its own reason. Only what the save CHANGES is
 * checked — an old record with an odd hour can still have its note fixed.
 */
export const EVENT_TYPES = [
  'regional_convention',
  'circuit_assembly',
  'memorial',
  'circuit_overseer_visit',
  'branch_representative_visit',
  // A campaign of the congregation's ministry (29 October 2026): for
  // everybody to see, and with `auxReducedHours` a month where auxiliary
  // pioneers may take 15 hours. It changes no meeting.
  'campaign',
  // For the invited only (10 November 2026) — see invitations.ts.
  'kingdom_ministry_school_elders',
  'kingdom_ministry_school_servants',
  'pioneer_special_meeting',
  // The general cleaning of the hall (25 November 2026, special-events R-09):
  // the whole congregation's, so an event — kept by the cleaning coordinator
  // too, and nowhere else since.
  'general_cleaning',
  'other',
] as const;

/** The general cleaning — the one kind the cleaning coordinator keeps. */
export const GENERAL_CLEANING_TYPE = 'general_cleaning';

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LINK = /^https?:\/\/\S+$/i;

export interface EventShape {
  title?: string | null;
  date?: string | null;
  endDate?: string | null;
  type?: string | null;
  time?: string | null;
  timeEnd?: string | null;
  mapUrl?: string | null;
  programUrl?: string | null;
}

/** The longest an event lasts: a campaign or «Другое», and any other kind. */
export const LONG_EVENT_DAYS = 100;
export const EVENT_DAYS = 14;

const refuse = (code: string, message: string) =>
  new BadRequestException({ code, message });

const blank = (s: string | null | undefined) => !s || !s.trim();

/** A day that exists in the calendar, YYYY-MM-DD: not the 31st of February. */
export function isRealDay(s: string): boolean {
  // Between 2000 and 2100: another year is a slip of the hand.
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * The days of an event (28 December 2026). The 31st of February answered
 * with an internal error, and a convention of ten years — a slip of the
 * finger in the year — took the congregation's meetings away for all of
 * them. As below, only what the save changes is checked.
 */
export function assertEventDates(
  next: { type?: string | null; date: string; endDate?: string | null },
  prev: { type?: string | null; date: string; endDate?: string | null } | null,
): void {
  const end = next.endDate || null;
  const same =
    !!prev &&
    prev.date === next.date &&
    (prev.endDate || null) === end &&
    (prev.type ?? null) === (next.type ?? null);
  if (same) return;
  if (!isRealDay(next.date) || (end && !isRealDay(end))) {
    throw refuse('EVENT_DATE_INVALID', 'There is no such day in the calendar');
  }
  if (end && end < next.date) {
    throw refuse(
      'EVENT_END_BEFORE_START',
      'The event cannot end before it starts',
    );
  }
  const days =
    (Date.parse(end ?? next.date) - Date.parse(next.date)) / 86400000 + 1;
  const most =
    !next.type || next.type === 'other' || next.type === 'campaign'
      ? LONG_EVENT_DAYS
      : EVENT_DAYS;
  if (days > most) {
    throw refuse('EVENT_TOO_LONG', `An event of this kind lasts ${most} days`);
  }
}

export function assertEventShape(
  next: EventShape,
  prev: EventShape | null,
): void {
  const changed = (k: keyof EventShape) =>
    !prev || (next[k] ?? null) !== (prev[k] ?? null);

  if (next.title !== undefined && changed('title') && blank(next.title)) {
    throw refuse('EVENT_TITLE_NEEDED', 'An event has a name');
  }
  if (changed('type') && !blank(next.type)) {
    if (next.type === 'special_talk') {
      throw refuse(
        'EVENT_SPECIAL_TALK_IN_JOURNAL',
        'A special talk is recorded in the talk log, with its speaker',
      );
    }
    if (!(EVENT_TYPES as readonly string[]).includes(next.type!)) {
      throw refuse('EVENT_TYPE_UNKNOWN', 'Unknown kind of event');
    }
  }
  // The kind of an event for the invited decides who was told about it: a
  // school for elders turned into one for servants would leave the elders
  // with a message about nothing and the servants with none (10 November
  // 2026). Such a kind is not changed, nor is another kind changed into it —
  // delete and enter it again.
  if (
    prev &&
    changed('type') &&
    (inviteesOf(prev.type) !== null || inviteesOf(next.type) !== null)
  ) {
    throw refuse(
      'EVENT_TYPE_LOCKED',
      'The kind of an event for the invited cannot be changed; delete it and enter it again',
    );
  }

  const hourTouched = changed('time') || changed('timeEnd');
  const daysTouched = !!prev && (changed('date') || changed('endDate'));
  if (hourTouched || daysTouched) {
    const t = blank(next.time) ? null : next.time!.trim();
    const e = blank(next.timeEnd) ? null : next.timeEnd!.trim();
    if (hourTouched && ((t && !HM.test(t)) || (e && !HM.test(e)))) {
      throw refuse('EVENT_TIME_INVALID', 'The time is written as HH:mm');
    }
    if (hourTouched && e && !t) {
      throw refuse('EVENT_TIME_ORDER', 'An end time needs a start time');
    }
    // Over several days the end is on the last of them: from 18:00 on one to
    // 10:00 on the next is an event like any other (28 December 2026).
    const several = !blank(next.endDate) && next.endDate !== next.date;
    if (t && e && HM.test(t) && HM.test(e) && e <= t && !several) {
      throw refuse('EVENT_TIME_ORDER', 'The event must end after it starts');
    }
  }

  for (const k of ['mapUrl', 'programUrl'] as const) {
    if (changed(k) && !blank(next[k]) && !LINK.test(next[k]!.trim())) {
      throw refuse('EVENT_LINK_INVALID', 'A link starts with https://');
    }
  }
}

/** September to August, named by the year it starts in. */
export function serviceYearOf(dateISO: string): number {
  const y = Number(dateISO.slice(0, 4));
  const m = Number(dateISO.slice(5, 7));
  return m >= 9 ? y : y - 1;
}
