/**
 * What a week actually holds.
 *
 * Which meetings a congregation holds in a given week is not a property of the
 * settings alone — a convention week has none, a circuit visit moves the
 * midweek one, the Memorial takes one of them away. That question was being
 * answered in two places with two different answers: `meetingsOfWeek` inside
 * the attendance service, and `week-rules.ts` in the app. They agreed about
 * the weekend and disagreed about everything else, and neither of them was
 * right about a convention.
 *
 * So the rule lives here, once, named, with nothing else in it: no database,
 * no timezone, no i18n — calendar strings in, calendar strings out.
 *
 * THE RULES, in the order they are applied:
 *
 *  1. A convention or a circuit assembly TOUCHING the week ⇒ the congregation
 *     holds NO meetings that week at all — neither midweek nor weekend, and
 *     regardless of which days of the week the event itself covers. A regional
 *     convention runs Friday to Sunday and the midweek meeting is on Thursday;
 *     that meeting is not held either. The old server rule asked whether the
 *     event covered the meeting's own date, so it kept the Thursday meeting
 *     and asked the secretary to record attendance at it.
 *
 *  2. A circuit-overseer visit ⇒ the midweek meeting moves. The day is on the
 *     event (`coMidweekDow`); Tuesday is only the default, not a fixture. The
 *     weekend meeting does not move.
 *
 *  3. The Memorial ⇒ ONE meeting gives way, chosen by the KIND OF DAY the
 *     Memorial falls on: on a weekday the midweek meeting, at the weekend the
 *     weekend meeting. Not "the meeting on the same day" — the Memorial can
 *     fall on a Tuesday while the midweek meeting is a Thursday, and it is
 *     still the midweek meeting that goes. The other meeting that week is held
 *     as usual.
 *
 *  4. Any OTHER event carrying `replacesMeeting` ⇒ the meeting whose day it
 *     COVERS is not held. By the covered day, not by the kind of day: a
 *     special talk on a Saturday is an event of that Saturday, not of "the
 *     weekend in general", so it cannot stand in for a Sunday meeting the way
 *     the Memorial does. This is the switch the event form offers as «В этот
 *     день обычной встречи нет»; the app has always obeyed it and the server
 *     read it nowhere, which made it the last way left to get two answers to
 *     one question.
 *
 * Rules 1 and 3 win over rule 4, and rule 1 over rule 3: in a convention week
 * there is nothing left for anything to displace, and an event that already
 * has a rule of its own — a convention, an assembly, the Memorial, a circuit
 * visit — is not judged a second time by its flag.
 */

/** ISO day of week: 1 = Monday … 7 = Sunday. */
export function isoDowOf(iso: string): number {
  const d = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Add days to a calendar date, staying a calendar date. */
export function addDaysISO(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type MeetingKind = 'midweek' | 'weekend';

/**
 * WHICH meeting a Memorial on this date takes — by the KIND OF DAY it falls
 * on, not by the day it covers.
 *
 * Exported because three places now need the answer — the week rules, the list
 * of weeks the drawer offers, and the marks on those weeks — and a rule about
 * meeting kinds written out a second time is how this project has lost a day
 * before. The client's copy in lib/week-rules.ts is held to it by the gate.
 */
export function memorialTakesKind(dateISO: string): MeetingKind {
  return isoDowOf(dateISO) >= 6 ? 'weekend' : 'midweek';
}

/** Only the fields the rules need — every caller has at least these. */
export interface WeekEvent {
  type?: string | null;
  date: string;
  endDate?: string | null;
  /** Weekday the midweek meeting moves to during a visit (1=Mon…7=Sun). */
  coMidweekDow?: number | null;
  /** «В этот день обычной встречи нет» — set by hand on the event. */
  replacesMeeting?: boolean | null;
  /** «С изменениями»: the meeting on this event's days goes ahead … */
  meetingMode?: string | null;
  /** … starting at this hour (HH:mm), when one is given … */
  meetingTime?: string | null;
  /** … and held here, when one is given. */
  meetingAddress?: string | null;
  /** A special meeting: the meeting of the week it stands in for, if any. */
  replacesKind?: string | null;
  /** A special meeting: its hour (HH:mm) — `time` of the event. */
  time?: string | null;
  id?: string;
}

/**
 * The kind of event a special meeting is (special-events R-12) — ONE place
 * for the word; the app keeps the same in lib/week-rules.ts.
 */
export const SPECIAL_MEETING_TYPE = 'special_meeting';

/**
 * A meeting moved for one week to another day or hour of that week — a row of
 * `meeting_moves` (4 November 2026). Only the fields the rules need.
 */
export interface WeekMove {
  weekStartDate: string;
  eventType: string;
  date: string;
  time: string;
  /** Null: at the hall, as the settings give it. */
  address?: string | null;
}

/**
 * The weekday a circuit visit holds the midweek meeting on, when the visit
 * does not say: Tuesday. ONE place for it (5 November 2026) — the rules, the
 * visit's messages and its programme template read it here; the app keeps
 * the same in lib/week-rules.ts.
 */
export const VISIT_MIDWEEK_DOW_DEFAULT = 2;

/** The midweek weekday of a visit (1=Mon…7=Sun). */
export function visitMidweekDowOf(e: { coMidweekDow?: number | null }): number {
  return e.coMidweekDow ?? VISIT_MIDWEEK_DOW_DEFAULT;
}

/** Only the fields the rules need from a meeting-settings version. */
export interface WeekSettingsVersion {
  effectiveFrom: string;
  midweekDow?: number | null;
  weekendDow?: number | null;
  midweekTime?: string | null;
  weekendTime?: string | null;
  address?: string | null;
  /**
   * Not used by the rules themselves — carried so that a caller holding the
   * version for a week can count that weeks duty places without fetching the
   * settings a second time, and without disagreeing with the duties side.
   */
  microphoneSlots?: number | null;
}

/** A convention or a circuit assembly — both cancel the week's meetings. */
export function isCongressEvent(e: WeekEvent): boolean {
  return e.type === 'regional_convention' || e.type === 'circuit_assembly';
}

/** The events touching a week, from a longer list. */
export function eventsOfWeek(
  events: WeekEvent[],
  weekStart: string,
): WeekEvent[] {
  const weekEnd = addDaysISO(weekStart, 6);
  return events.filter(
    (e) => e.date <= weekEnd && (e.endDate ?? e.date) >= weekStart,
  );
}

/**
 * The settings version in force for a week — THE one rule for it (26 September).
 *
 * A version takes effect on the Monday on or after its date: one schedule per
 * week, so a change dated on a Wednesday does not give that week a second
 * meeting on the new day. Before the first version, the first one applies.
 *
 * Any date of the week may be passed; it is read as its week. And the list
 * may come in any order — this used to keep «the last one that fits» and so
 * silently needed the caller to sort, while four other places picked the
 * version their own way: the latest of all (a FUTURE one included) for the
 * talk journal and the cleaning reminders, and by the day rather than the
 * week for duties and the «now in force» line.
 */
export function versionForWeek<T extends WeekSettingsVersion>(
  versions: T[],
  anyDateOfWeek: string,
): T | null {
  const monday = addDaysISO(anyDateOfWeek, 1 - isoDowOf(anyDateOfWeek));
  let found: T | null = null;
  let first: T | null = null;
  for (const v of versions) {
    if (!first || v.effectiveFrom < first.effectiveFrom) first = v;
    if (
      v.effectiveFrom <= monday &&
      (!found || v.effectiveFrom > found.effectiveFrom)
    ) {
      found = v;
    }
  }
  return found ?? first;
}

/**
 * The hour a meeting of this kind begins on this date: an event that keeps
 * the meeting «with changes» on that day at another hour, else the settings
 * version given. HH:mm, or null when none is recorded.
 *
 * The one implementation of it (4 November 2026). `WeekRules.timeOf` asks it
 * for the meeting's own day; attendance asks it for the day a figure was
 * recorded on.
 */
export function meetingTimeOn(
  date: string,
  kind: MeetingKind,
  version: WeekSettingsVersion | null,
  events: WeekEvent[],
  /** Moves of any weeks; the one for this meeting on this day wins. */
  moves: WeekMove[] = [],
): string | null {
  const move = moves.find((m) => m.eventType === kind && m.date === date);
  if (move) return move.time.slice(0, 5);
  const changed = changedOn(events, date, 'meetingTime');
  if (changed?.meetingTime) return changed.meetingTime.slice(0, 5);
  const t = kind === 'midweek' ? version?.midweekTime : version?.weekendTime;
  return t ? t.slice(0, 5) : null;
}

/** Where a meeting is held on this date: the event's address «with changes», else the settings'. */
export function meetingPlaceOn(
  date: string,
  version: WeekSettingsVersion | null,
  events: WeekEvent[],
): string | null {
  const changed = changedOn(events, date, 'meetingAddress');
  if (changed?.meetingAddress) return changed.meetingAddress.trim();
  return version?.address?.trim() || null;
}

function changedOn(
  events: WeekEvent[],
  date: string,
  field: 'meetingTime' | 'meetingAddress',
): WeekEvent | undefined {
  return events.find(
    (e) =>
      e.meetingMode === 'changed' &&
      !!e[field]?.trim() &&
      e.date <= date &&
      (e.endDate ?? e.date) >= date,
  );
}

export interface WeekRules {
  /** Monday of the week these rules describe. */
  weekStart: string;
  /** The settings version in force, or null when none is recorded. */
  version: WeekSettingsVersion | null;
  /** The circuit-overseer visit touching this week, if any. */
  coVisit: WeekEvent | null;
  /** The convention or assembly touching this week, if any. */
  congress: WeekEvent | null;
  /** The Memorial falling inside this week, if any. */
  memorial: WeekEvent | null;
  /** False in a convention week: the congregation does not meet at all. */
  meetingsHeld: boolean;
  /** Which meeting the Memorial takes, or null when there is no Memorial. */
  memorialTakes: MeetingKind | null;
  /**
   * The special meeting falling inside this week (R-12), or null. Not in
   * `meetings`: like the Memorial it is a gathering of its own.
   */
  special: WeekEvent | null;
  /** The meeting of the week the special meeting stands in for, if any. */
  specialTakes: MeetingKind | null;
  /**
   * The one-week move of this meeting, if there is one and it counts. A visit
   * week's midweek meeting is set by the visit, so a move of it is ignored
   * (and the app refuses to make one).
   */
  moveOf: (kind: MeetingKind) => WeekMove | null;
  /** Weekday of a meeting (1=Mon…7=Sun), the visit's shift and a move included. */
  dowOf: (kind: MeetingKind) => number | null;
  /** Calendar date of a meeting, or null when it has no day. */
  dateOf: (kind: MeetingKind) => string | null;
  /** The flagged event standing in for a meeting, if one covers its day. */
  replacedBy: (kind: MeetingKind) => WeekEvent | null;
  /**
   * The hour a meeting begins (HH:mm): an event that keeps it «with changes»
   * at another hour on that day, else the settings version in force. Null
   * when none is recorded. Asked HERE so that every reminder, notice and
   * table says the same hour — until 4 November only attendance and the
   * cleaning reminder knew about the event's hour.
   */
  timeOf: (kind: MeetingKind) => string | null;
  /** Where it is held — the same answer as the app's `placeOf`. */
  placeOf: (kind: MeetingKind) => string | null;
  /** The meetings actually held that week, in order. */
  meetings: { date: string; kind: MeetingKind }[];
  /** Days covered by the convention or assembly, within this week. */
  congressDays: string[];
}

export function weekRules(input: {
  weekStart: string;
  versions: WeekSettingsVersion[];
  /** All known events; narrowed to the week here. */
  events: WeekEvent[];
  /** One-week moves of meetings, any weeks; this week's are picked here. */
  moves?: WeekMove[];
}): WeekRules {
  const { weekStart } = input;
  const events = eventsOfWeek(input.events, weekStart);
  const version = versionForWeek(input.versions, weekStart);

  const congress = events.find(isCongressEvent) ?? null;
  const coVisit =
    events.find((e) => e.type === 'circuit_overseer_visit') ?? null;
  // The Memorial must fall INSIDE the week to displace one of its meetings —
  // unlike a convention, which cancels the week merely by touching it.
  const weekEnd = addDaysISO(weekStart, 6);
  const memorial =
    events.find(
      (e) => e.type === 'memorial' && e.date >= weekStart && e.date <= weekEnd,
    ) ?? null;

  const meetingsHeld = !congress;

  // A special meeting inside the week (R-12) — none in a convention week:
  // there is no week of meetings for it to belong to.
  const special = congress
    ? null
    : (events.find(
        (e) =>
          e.type === SPECIAL_MEETING_TYPE &&
          e.date >= weekStart &&
          e.date <= weekEnd,
      ) ?? null);
  const specialTakes: MeetingKind | null =
    special?.replacesKind === 'midweek' || special?.replacesKind === 'weekend'
      ? special.replacesKind
      : null;

  const memorialTakes: MeetingKind | null = memorial
    ? memorialTakesKind(memorial.date)
    : null;

  // A move counts only inside its own week and never against a visit: the
  // visit's day for the midweek meeting is set on the visit itself.
  const moveOf = (kind: MeetingKind): WeekMove | null => {
    if (kind === 'midweek' && coVisit) return null;
    return (
      (input.moves ?? []).find(
        (m) =>
          m.eventType === kind &&
          m.weekStartDate === weekStart &&
          m.date >= weekStart &&
          m.date <= weekEnd,
      ) ?? null
    );
  };

  const dowOf = (kind: MeetingKind): number | null => {
    const move = moveOf(kind);
    if (move) return isoDowOf(move.date);
    if (kind === 'weekend') return version?.weekendDow ?? null;
    if (coVisit) return visitMidweekDowOf(coVisit);
    return version?.midweekDow ?? null;
  };

  const dateOf = (kind: MeetingKind): string | null => {
    const dow = dowOf(kind);
    return dow ? addDaysISO(weekStart, dow - 1) : null;
  };

  // An event that already has a rule of its own is not judged again by its
  // flag: a convention cancels the week, the Memorial goes by the kind of day,
  // and a circuit visit MOVES the midweek meeting rather than cancelling it.
  const flagged = events.filter(
    (e) =>
      !!e.replacesMeeting &&
      !isCongressEvent(e) &&
      e.type !== 'memorial' &&
      e.type !== SPECIAL_MEETING_TYPE &&
      e.type !== 'circuit_overseer_visit',
  );

  const replacedBy = (kind: MeetingKind): WeekEvent | null => {
    // The special meeting stands in for the meeting it names, wherever in
    // the week it falls (R-12) — the app's replacedBy says the same.
    if (specialTakes === kind) return special;
    const date = dateOf(kind);
    if (!date) return null;
    return (
      flagged.find((e) => e.date <= date && (e.endDate ?? e.date) >= date) ??
      null
    );
  };

  const timeOf = (kind: MeetingKind): string | null => {
    const move = moveOf(kind);
    if (move) return move.time.slice(0, 5);
    const date = dateOf(kind);
    return date ? meetingTimeOn(date, kind, version, events) : null;
  };

  const placeOf = (kind: MeetingKind): string | null => {
    const move = moveOf(kind);
    if (move) return move.address?.trim() || version?.address?.trim() || null;
    const date = dateOf(kind);
    return date ? meetingPlaceOn(date, version, events) : null;
  };

  const meetings: { date: string; kind: MeetingKind }[] = [];
  if (meetingsHeld && version) {
    for (const kind of ['midweek', 'weekend'] as const) {
      if (memorialTakes === kind) continue;
      if (specialTakes === kind) continue;
      if (replacedBy(kind)) continue;
      const date = dateOf(kind);
      if (date) meetings.push({ date, kind });
    }
  }

  const congressDays: string[] = [];
  if (congress) {
    const end = congress.endDate ?? congress.date;
    for (let i = 0; i < 7; i++) {
      const day = addDaysISO(weekStart, i);
      if (day >= congress.date && day <= end) congressDays.push(day);
    }
  }

  return {
    weekStart,
    version,
    coVisit,
    congress,
    memorial,
    meetingsHeld,
    memorialTakes,
    special,
    specialTakes,
    moveOf,
    dowOf,
    dateOf,
    replacedBy,
    timeOf,
    placeOf,
    meetings,
    congressDays,
  };
}
