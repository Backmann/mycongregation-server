import { In, type Repository } from 'typeorm';
import type { Assignment } from '../entities/assignment.entity';
import { AssignmentStatus } from './enums/assignment-status.enum';
import { EventType } from './enums/event-type.enum';

/**
 * WHO SAYS THE CLOSING PRAYER AT THE WEEKEND (R-87, 29 December 2026).
 *
 * The guest who gives the public talk — always; his name is not written on
 * the prayer's line, it is read off the talk's, so a replaced speaker is
 * replaced here too. He does not always stay to the end, so the one
 * responsible for the weekend names a second brother: HIS card is what the
 * prayer's line holds. A brother of ours who gives the talk prays himself,
 * and his line may stay empty.
 *
 * Nothing of this where the line says otherwise: another brother beside our
 * own speaker, a name typed on the prayer, the circuit overseer's visit (he
 * closes the meeting by its own rules), a week without a speaker.
 */
export const CLOSING_PRAYER_PART = 'weekend_closing_prayer';
export const PUBLIC_TALK_PART = 'public_talk_speaker';
const VISIT_PART = 'co_concluding_talk';

/** Weeks before it mean what they said: whoever stands on the line prayed. */
export const CLOSING_PRAYER_FROM = '2026-12-28';

type Row = Pick<
  Assignment,
  'partKey' | 'status' | 'publisherId' | 'speakerName'
> &
  Partial<
    Pick<
      Assignment,
      | 'id'
      | 'weekStartDate'
      | 'deletedAt'
      | 'talkExchangeId'
      | 'visitingSpeakerId'
      | 'speakerStays'
      | 'speakerStaysFor'
    >
  >;

export type ClosingPrayer =
  /** A guest speaks: he prays, or the second brother when he has left. */
  | {
      who: 'guest';
      secondId: string | null;
      /** Said on the day: he stays, he leaves; null — nobody has said. */
      stays: boolean | null;
    }
  /** Our own speaker, and nobody else is named: he prays. */
  | { who: 'ours'; speakerId: string };

/**
 * Whom an answer was about, without a name: another guest on the talk's line
 * is another answer. The app makes the same key (lib/closing-prayer.ts).
 */
export function guestKeyOf(
  talk: Partial<Pick<Assignment, 'talkExchangeId' | 'visitingSpeakerId'>>,
): string {
  return `${talk.talkExchangeId ?? ''}:${talk.visitingSpeakerId ?? ''}`;
}

const lives = (r: Row) =>
  !r.deletedAt && r.status !== AssignmentStatus.CANCELLED;

/** From the rows of ONE weekend meeting; null — the line speaks for itself. */
export function closingPrayerOf(rows: Row[]): ClosingPrayer | null {
  const of = (key: string) => rows.find((r) => r.partKey === key && lives(r));
  const prayer = of(CLOSING_PRAYER_PART);
  const talk = of(PUBLIC_TALK_PART);
  if (!prayer || !talk || of(VISIT_PART)) return null;
  if (prayer.speakerName?.trim()) return null;
  const week = (prayer.weekStartDate ?? CLOSING_PRAYER_FROM).slice(0, 10);
  if (week < CLOSING_PRAYER_FROM) return null;
  if (talk.publisherId) {
    return prayer.publisherId
      ? null
      : { who: 'ours', speakerId: talk.publisherId };
  }
  if (!talk.speakerName?.trim()) return null;
  return {
    who: 'guest',
    secondId: prayer.publisherId ?? null,
    stays:
      typeof prayer.speakerStays === 'boolean' &&
      prayer.speakerStaysFor === guestKeyOf(talk)
        ? prayer.speakerStays
        : null,
  };
}

/** The same for many weeks at once, by the week's Monday. */
export async function closingPrayers(
  assignments: Pick<Repository<Assignment>, 'find'>,
  congregationId: string,
  weeks: string[],
): Promise<Map<string, ClosingPrayer>> {
  const want = [...new Set(weeks.map((w) => String(w).slice(0, 10)))].filter(
    (w) => w >= CLOSING_PRAYER_FROM,
  );
  const out = new Map<string, ClosingPrayer>();
  if (want.length === 0) return out;
  const rows =
    (await assignments.find({
      where: {
        congregationId,
        weekStartDate: In(want),
        eventType: EventType.WEEKEND,
        partKey: In([CLOSING_PRAYER_PART, PUBLIC_TALK_PART, VISIT_PART]),
      },
    })) ?? [];
  for (const week of want) {
    const c = closingPrayerOf(
      rows.filter((r) => String(r.weekStartDate).slice(0, 10) === week),
    );
    if (c) out.set(week, c);
  }
  return out;
}

/** «Closing prayer, if the speaker does not stay» (PART_NAMES). */
export const SECOND_PRAYER_LABEL = 'weekend_closing_prayer_second';
/** «Public talk and closing prayer» (PART_NAMES). */
export const TALK_AND_PRAYER_LABEL = 'public_talk_and_closing_prayer';

/**
 * How a part is called to the person who has it: the same key, except where
 * the closing prayer makes it say more.
 */
export function partLabelKey(
  row: Pick<Assignment, 'partKey' | 'weekStartDate' | 'eventType'>,
  closing: Map<string, ClosingPrayer>,
): string {
  if (String(row.eventType) !== 'weekend') return row.partKey;
  const c = closing.get(String(row.weekStartDate).slice(0, 10));
  if (!c) return row.partKey;
  if (row.partKey === CLOSING_PRAYER_PART && c.who === 'guest')
    // Once it is known that the guest leaves, the prayer is simply his.
    return c.stays === false ? row.partKey : SECOND_PRAYER_LABEL;
  if (row.partKey === PUBLIC_TALK_PART && c.who === 'ours')
    return TALK_AND_PRAYER_LABEL;
  return row.partKey;
}

/** It has been said that the guest of that week stays. */
export function guestStays(
  closing: Map<string, ClosingPrayer>,
  week: string,
): boolean {
  const c = closing.get(String(week).slice(0, 10));
  return c?.who === 'guest' && c.stays === true;
}

/**
 * The closing prayer is called more exactly since R-87: «Closing prayer» in
 * what a person last saw and «Closing prayer, if the speaker does not stay»
 * now is the same part said better, and no «changed». The other way round is
 * news: the prayer has become his.
 */
export function sameSaidBetter(
  was: string,
  now: string,
  names: Record<string, string>,
): boolean {
  return (
    (was === names[CLOSING_PRAYER_PART] &&
      now === names[SECOND_PRAYER_LABEL]) ||
    (was === names[PUBLIC_TALK_PART] && now === names[TALK_AND_PRAYER_LABEL])
  );
}
