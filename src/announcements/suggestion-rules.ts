import { createHash } from 'crypto';
import type { SupportedLanguage } from '../common/i18n/supported-languages';
import type { MeetingKind, WeekRules } from '../common/week-rules';
import {
  addDaysISO,
  SPECIAL_MEETING_TYPE,
  visitMidweekDowOf,
} from '../common/week-rules';
import { mondayOf } from '../common/week';
import {
  SUGGESTION_WORDS,
  type Later,
  type SuggestionWords,
} from './suggestion-words';
import {
  NO_TEMPLATES,
  isOn,
  say,
  weeksOf,
  type TemplateKey,
  type Templates,
} from './announcement-templates';

/**
 * What the app offers the announcement writers, and for which meeting
 * (announcements R-04, R-06, R-08, R-09).
 *
 * A suggestion is computed, never stored: it comes from the events, the
 * meetings for field service and the elders' tasks as they stand now. Only
 * two things are stored — that it was taken (the announcement keeps its
 * `sourceKey`) and that a writer said «not needed» (a dismissal).
 *
 * Each suggestion has ONE target week, chosen by the week rules, so the
 * meetings it may go to are the meetings actually held that week: a
 * convention week has none, a circuit-overseer visit moves the midweek
 * meeting, the Memorial takes one (R-06). It also carries `facts` — a short
 * fingerprint of the dates and hours its words were made from. An
 * announcement taken from it keeps that fingerprint; when the event changes,
 * the fingerprint no longer matches and the writer is told the text is stale.
 *
 * Nothing here reads a clock or a database: the service hands everything in,
 * and the tests can say exactly which day it is.
 */

export type SuggestionTopic =
  | 'general_cleaning'
  | 'co_visit'
  | 'memorial'
  | 'special_meeting'
  | 'convention'
  | 'field_service'
  | 'accounts_month'
  | 'accounts_audit'
  | 'new_publisher';

/** «ahead» — weeks in advance; «next» — the last week before. */
export type SuggestionStage = 'ahead' | 'next' | 'once';

export type SuggestionGap = 'time' | 'place' | 'report';

export interface Suggestion {
  /** Stable while the thing it comes from exists: «memorial:ahead:<id>». */
  key: string;
  topic: SuggestionTopic;
  stage: SuggestionStage;
  /** Monday of the week whose meetings it is meant for. */
  targetWeek: string;
  /** The meetings of that week it may go to, in order. */
  meetings: { kind: MeetingKind; date: string }[];
  /** The ones the app ticks by default. */
  defaultKinds: MeetingKind[];
  text: string;
  /** What the text could not be told — shown as a gap and a warning. */
  gaps: SuggestionGap[];
  /** Fingerprint of the dates and hours the text was made from. */
  facts: string;
  /** The event it comes from, to open it from the suggestion. */
  eventId: string | null;
  /**
   * Monday of the week of the thing itself (the event, the meeting, the
   * report): a «not needed» is kept at least until then, even when the
   * suggestion's own week is earlier.
   */
  anchorWeek: string;
  /** Which template of the «Templates» screen it is (R-09 step 4). */
  template: TemplateKey;
  /** The moment's values for the template's placeholders. */
  values: Record<string, string | null>;
  /**
   * Off on the «Templates» screen: not offered, but still computed, so an
   * announcement taken before is not taken for «gone» (independent check).
   */
  enabled: boolean;
  /** What its event does not know yet: own words are told so too. */
  later?: Later;
}

export interface SuggestionEvent {
  id: string;
  type: string | null;
  date: string;
  endDate: string | null;
  time: string | null;
  coMidweekDow: number | null;
  /** Where it is held, when known (the Memorial may be elsewhere). */
  address?: string | null;
  /** Not in the hall; with no address yet the place is still to be told. */
  elsewhere?: boolean | null;
  /** A special meeting (R-12): its programme is out — before, the elders'. */
  published?: boolean;
  /** A special meeting (R-12): the congregations invited. */
  invitedCongregations?: string[] | null;
}

export interface SuggestionFieldServiceMeeting {
  date: string;
  time: string;
  published: boolean;
  cancelled: boolean;
  movedFromDate: string | null;
  notice: string | null;
}

export interface SuggestionAudit {
  /** «2026-Q1» — the quarter checked, as the calendar task names it. */
  period: string;
  /** The congregation's own day the task was ticked done. */
  doneOn: string;
}

export interface SuggestionNewPublisher {
  id: string;
  /** As it is read aloud: «Ольга Новикова». */
  name: string;
  sister: boolean;
  /** The congregation's own day he became an unbaptized publisher. */
  since: string;
}

export interface SuggestionInput {
  lang: SupportedLanguage;
  /** Week rules for every week the rules may look at, keyed by Monday. */
  weeks: Map<string, WeekRules>;
  events: SuggestionEvent[];
  fieldService: SuggestionFieldServiceMeeting[];
  audits: SuggestionAudit[];
  /** New unbaptized publishers (R-41): the day each card became his. */
  newPublishers?: SuggestionNewPublisher[];
  /** The congregation's own settings; none — the app's own. */
  templates?: Templates;
}

// How far ahead each topic is offered: TEMPLATE_WEEKS (announcement-templates.ts),
// which a congregation may change on its «Templates» screen.

/** How many weeks back from the target a rule may step to find meetings. */
const STEP_BACK = 3;

/** The quarter a calendar task checks: the months it covers (calendar-tasks). */
const AUDIT_MONTHS: Record<string, [number, number]> = {
  Q1: [9, 11],
  Q2: [12, 2],
  Q3: [3, 5],
  Q4: [6, 8],
};

export function factsOf(...parts: (string | number | null)[]): string {
  return createHash('sha256')
    .update(parts.map((p) => (p == null ? '' : String(p))).join('|'))
    .digest('hex')
    .slice(0, 16);
}

// ---- Words ---------------------------------------------------------------

function fmt(
  lang: SupportedLanguage,
  dateISO: string,
  opts: Intl.DateTimeFormatOptions,
): string {
  try {
    return new Intl.DateTimeFormat(lang, opts).format(
      new Date(`${dateISO}T12:00:00`),
    );
  } catch {
    return dateISO;
  }
}

const day = (lang: SupportedLanguage, d: string) =>
  fmt(lang, d, { day: 'numeric', month: 'long' });

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** «9:00», never «09:00»: it is read aloud. */
function clock(time: string | null): string | null {
  if (!time) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(time);
  return m ? `${Number(m[1])}:${m[2]}` : null;
}

/** «Суббота, 13 марта, 9:00» — or with the gap where the hour is missing. */
function when(
  lang: SupportedLanguage,
  w: SuggestionWords,
  date: string,
  time: string | null,
): { text: string; gap: boolean } {
  const weekday = capital(fmt(lang, date, { weekday: 'long' }));
  const hour = clock(time);
  // No «[время]» in the words: an hour not known yet is left out, and the
  // words say it will be told (26 November 2026 — often not known weeks
  // ahead). `gap` still tells the writer it is missing.
  return {
    text: hour
      ? `${weekday}, ${day(lang, date)}, ${hour}`
      : `${weekday}, ${day(lang, date)}`,
    gap: !hour,
  };
}

/** Inside a sentence: Russian weekdays are lower case; German and English keep theirs. */
function inner(lang: SupportedLanguage, s: string): string {
  return lang === 'ru' ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

/**
 * Two days of one span, the month said once when it is the same: «5» and
 * «10 января», «5.» and «10. Januar», «January 5» and «10».
 */
function span(
  lang: SupportedLanguage,
  from: string,
  to: string,
): { from: string; to: string } {
  if (from.slice(0, 7) !== to.slice(0, 7))
    return { from: day(lang, from), to: day(lang, to) };
  const n = (d: string) => String(Number(d.slice(8, 10)));
  if (lang === 'en') return { from: day(lang, from), to: n(to) };
  if (lang === 'de') return { from: `${n(from)}.`, to: day(lang, to) };
  return { from: n(from), to: day(lang, to) };
}

function dates(lang: SupportedLanguage, from: string, to: string | null) {
  if (!to || to === from) return day(lang, from);
  const sp = span(lang, from, to);
  return `${sp.from} – ${sp.to}`;
}

function monthName(lang: SupportedLanguage, month: number, year: number) {
  const iso = `${year}-${String(month).padStart(2, '0')}-15`;
  return fmt(lang, iso, { month: 'long' });
}

// ---- Which meetings ------------------------------------------------------

type Pick = { week: string; meetings: { kind: MeetingKind; date: string }[] };

function meetingsOf(weeks: Map<string, WeekRules>, week: string) {
  return weeks.get(week)?.meetings ?? [];
}

/** The last week holding a meeting before `date`, with those meetings. */
export function lastWeekBefore(
  weeks: Map<string, WeekRules>,
  date: string,
): Pick | null {
  let w = mondayOf(date);
  for (let i = 0; i <= STEP_BACK; i++, w = addDaysISO(w, -7)) {
    if (!weeks.has(w)) return null;
    const ms = meetingsOf(weeks, w).filter((m) => m.date < date);
    if (ms.length) return { week: w, meetings: ms };
  }
  return null;
}

/** The week `n` weeks before the week of `date` — or the nearest one before it holding meetings. */
export function weeksBefore(
  weeks: Map<string, WeekRules>,
  date: string,
  n: number,
): Pick | null {
  let w = addDaysISO(mondayOf(date), -7 * n);
  for (let i = 0; i <= STEP_BACK; i++, w = addDaysISO(w, -7)) {
    if (!weeks.has(w)) return null;
    const ms = meetingsOf(weeks, w);
    if (ms.length) return { week: w, meetings: ms };
  }
  return null;
}

const kinds = (p: Pick) => p.meetings.map((m) => m.kind);

function midweekFirst(p: Pick): MeetingKind[] {
  return p.meetings.some((m) => m.kind === 'midweek')
    ? ['midweek']
    : [p.meetings[0].kind];
}

// ---- The rules -----------------------------------------------------------

export function suggestionsFrom(input: SuggestionInput): Suggestion[] {
  const { lang, weeks } = input;
  const templates = input.templates ?? NO_TEMPLATES;
  const w = SUGGESTION_WORDS[lang];
  const out: Suggestion[] = [];

  for (const e of input.events) {
    if (e.type === 'general_cleaning') {
      const p = lastWeekBefore(weeks, e.date);
      if (!p) continue;
      const at = when(lang, w, e.date, e.time);
      out.push({
        key: `general_cleaning:${e.id}`,
        topic: 'general_cleaning',
        stage: 'once',
        targetWeek: p.week,
        meetings: p.meetings,
        defaultKinds: kinds(p),
        text: w.generalCleaning({
          when: at.text,
          later: at.gap ? 'time' : undefined,
        }),
        template: 'general_cleaning',
        // Lower case inside own words; a line it starts gets its capital.
        values: { when: inner(lang, at.text) },
        later: at.gap ? 'time' : undefined,
        enabled: true,
        // Its only word, at the last meeting before: the writer is told the
        // hour is still missing.
        gaps: at.gap ? ['time'] : [],
        facts: factsOf(e.date, clock(e.time)),
        eventId: e.id,
        anchorWeek: mondayOf(e.date),
      });
    }

    if (e.type === 'circuit_overseer_visit') {
      const visitWeek = mondayOf(e.date);
      const rules = weeks.get(visitWeek);
      if (!rules) continue;
      const dow = visitMidweekDowOf(e);
      // The week rules alone say whether the midweek meeting is held that week
      // and when (an assembly in the visit week holds none).
      // dateOf names a day even for a meeting not held — ask the meetings held.
      const mwDate =
        rules.meetings.find((m) => m.kind === 'midweek')?.date ?? null;
      const mwTime = mwDate ? rules.timeOf('midweek') : null;
      const mw = mwDate ? when(lang, w, mwDate, mwTime) : null;
      const sp = span(lang, e.date, e.endDate ?? e.date);
      const words = {
        from: sp.from,
        to: sp.to,
        midweek: mw ? inner(lang, mw.text) : null,
      };
      // Raw values, not words: another language must not look like a change.
      const facts = factsOf(e.date, e.endDate, dow, mwDate, clock(mwTime));
      const next = lastWeekBefore(weeks, visitWeek);
      const ahead = weeksBefore(
        weeks,
        e.date,
        weeksOf(templates, 'co_visit.ahead'),
      );
      // An «ahead» that would fall on or after the last week is not offered,
      // but still computed: one taken before the number of weeks was
      // lowered must not turn «gone» (R-09 step 4).
      if (ahead) {
        const offered = !next || ahead.week < next.week;
        out.push({
          key: `co_visit:ahead:${e.id}`,
          topic: 'co_visit',
          stage: 'ahead',
          targetWeek: ahead.week,
          meetings: ahead.meetings,
          defaultKinds: kinds(ahead),
          text: w.coVisitAhead(words),
          template: 'co_visit.ahead',
          values: words,
          enabled: offered,
          gaps: mw?.gap ? ['time'] : [],
          facts,
          eventId: e.id,
          anchorWeek: mondayOf(e.date),
        });
      }
      if (next) {
        out.push({
          key: `co_visit:next:${e.id}`,
          topic: 'co_visit',
          stage: 'next',
          targetWeek: next.week,
          meetings: next.meetings,
          defaultKinds: kinds(next),
          text: w.coVisitNext(words),
          template: 'co_visit.next',
          values: words,
          enabled: true,
          gaps: mw?.gap ? ['time'] : [],
          facts,
          eventId: e.id,
          anchorWeek: mondayOf(e.date),
        });
      }
    }

    if (e.type === 'memorial') {
      const at = when(lang, w, e.date, e.time);
      const place = e.address?.trim() || null;
      // Elsewhere, and where not known yet: «место сообщим позже».
      const placeLater = !place && !!e.elsewhere;
      const later: Later | undefined =
        at.gap && placeLater
          ? 'both'
          : at.gap
            ? 'time'
            : placeLater
              ? 'place'
              : undefined;
      // The address joins the facts only once given, «elsewhere» only while
      // the address is missing: words taken before are then marked
      // «changed» and can be refreshed; an event that has neither keeps the
      // fingerprint it always had.
      const facts = factsOf(
        e.date,
        clock(e.time),
        ...(place ? [place] : placeLater ? ['@elsewhere'] : []),
      );
      const said = { when: inner(lang, at.text), place, later };
      const values = { when: inner(lang, at.text), place };
      const next = lastWeekBefore(weeks, mondayOf(e.date));
      const ahead = weeksBefore(
        weeks,
        e.date,
        weeksOf(templates, 'memorial.ahead'),
      );
      // An «ahead» that would fall on or after the last week is not offered,
      // but still computed: one taken before the number of weeks was
      // lowered must not turn «gone» (R-09 step 4).
      if (ahead) {
        const offered = !next || ahead.week < next.week;
        out.push({
          key: `memorial:ahead:${e.id}`,
          topic: 'memorial',
          stage: 'ahead',
          targetWeek: ahead.week,
          meetings: ahead.meetings,
          defaultKinds: midweekFirst(ahead),
          text: w.memorialAhead(said),
          template: 'memorial.ahead',
          values,
          later,
          enabled: offered,
          // Weeks ahead an hour not known yet is ordinary: no warning.
          gaps: [],
          facts,
          eventId: e.id,
          anchorWeek: mondayOf(e.date),
        });
      }
      if (next) {
        out.push({
          key: `memorial:next:${e.id}`,
          topic: 'memorial',
          stage: 'next',
          targetWeek: next.week,
          meetings: next.meetings,
          defaultKinds: kinds(next),
          text: w.memorialNext(said),
          template: 'memorial.next',
          values,
          later,
          enabled: true,
          // The week before: what is still missing is a warning.
          gaps: [
            ...(at.gap ? (['time'] as const) : []),
            ...(placeLater ? (['place'] as const) : []),
          ],
          facts,
          eventId: e.id,
          anchorWeek: mondayOf(e.date),
        });
      }
    }

    // A visit's special meeting (special-events R-12): weeks ahead, and the
    // week before — its day and hour are everyone's once entered (R-13).
    if (e.type === SPECIAL_MEETING_TYPE) {
      const at = when(lang, w, e.date, e.time);
      const place = e.elsewhere ? e.address?.trim() || null : null;
      const invited = e.invitedCongregations?.length
        ? e.invitedCongregations.join(', ')
        : null;
      const facts = factsOf(
        e.date,
        clock(e.time),
        ...(place ? [place] : []),
        ...(invited ? [`@invited:${invited}`] : []),
      );
      const values = { when: inner(lang, at.text), place, invited };
      const next = lastWeekBefore(weeks, mondayOf(e.date));
      const ahead = weeksBefore(
        weeks,
        e.date,
        weeksOf(templates, 'special_meeting.ahead'),
      );
      if (ahead) {
        out.push({
          key: `special_meeting:ahead:${e.id}`,
          topic: 'special_meeting',
          stage: 'ahead',
          targetWeek: ahead.week,
          meetings: ahead.meetings,
          defaultKinds: midweekFirst(ahead),
          text: w.specialAhead(values),
          template: 'special_meeting.ahead',
          values,
          enabled: !next || ahead.week < next.week,
          gaps: [],
          facts,
          eventId: e.id,
          anchorWeek: mondayOf(e.date),
        });
      }
      if (next) {
        out.push({
          key: `special_meeting:next:${e.id}`,
          topic: 'special_meeting',
          stage: 'next',
          targetWeek: next.week,
          meetings: next.meetings,
          defaultKinds: kinds(next),
          text: w.specialNext(values),
          template: 'special_meeting.next',
          values,
          enabled: true,
          gaps: at.gap ? ['time'] : [],
          facts,
          eventId: e.id,
          anchorWeek: mondayOf(e.date),
        });
      }
    }

    if (e.type === 'circuit_assembly' || e.type === 'regional_convention') {
      const name =
        e.type === 'circuit_assembly'
          ? w.circuitAssembly
          : w.regionalConvention;
      const words = { name, dates: dates(lang, e.date, e.endDate) };
      const facts = factsOf(e.date, e.endDate);
      const next = lastWeekBefore(weeks, e.date);
      const ahead = weeksBefore(
        weeks,
        e.date,
        weeksOf(templates, 'convention.ahead'),
      );
      // An «ahead» that would fall on or after the last week is not offered,
      // but still computed: one taken before the number of weeks was
      // lowered must not turn «gone» (R-09 step 4).
      if (ahead) {
        const offered = !next || ahead.week < next.week;
        out.push({
          key: `convention:ahead:${e.id}`,
          topic: 'convention',
          stage: 'ahead',
          targetWeek: ahead.week,
          meetings: ahead.meetings,
          defaultKinds: midweekFirst(ahead),
          text: w.conventionAhead(words),
          template: 'convention.ahead',
          values: words,
          enabled: offered,
          gaps: [],
          facts,
          eventId: e.id,
          anchorWeek: mondayOf(e.date),
        });
      }
      if (next) {
        out.push({
          key: `convention:next:${e.id}`,
          topic: 'convention',
          stage: 'next',
          targetWeek: next.week,
          meetings: next.meetings,
          defaultKinds: kinds(next),
          text: w.conventionNext(words),
          template: 'convention.next',
          values: {
            ...words,
            name: lang === 'de' ? name : name.toLowerCase(),
          },
          enabled: true,
          gaps: [],
          facts,
          eventId: e.id,
          anchorWeek: mondayOf(e.date),
        });
      }
    }
  }

  out.push(...fieldServiceSuggestions(input, w));
  out.push(...accountsSuggestions(input, w));
  out.push(...newPublisherSuggestions(input, w));
  // The congregation's own settings: what is off is not offered, and its own
  // words replace the app's (R-09 step 4).
  return out.map((s) => {
    const own = templates.get(s.template)?.words;
    // Own words without the placeholder: no gap to warn about.
    const gaps = own
      ? s.gaps.filter((g) =>
          g === 'time'
            ? /\{(when|midweek)\}/.test(own)
            : g === 'place'
              ? /\{place\}/.test(own)
              : /\{report\}/.test(own),
        )
      : s.gaps;
    let text = say(templates, s.template, () => s.text, s.values);
    // Own words name what the event does not know yet only through their
    // placeholders: what they leave out is said after them, as the app's
    // own words say it — the hour or the place must not just vanish.
    if (own && s.later) {
      const time = s.later !== 'place' && /\{when\}/.test(own);
      const place = s.later !== 'time' && /\{place\}/.test(own);
      const what: Later | null =
        time && place ? 'both' : time ? 'time' : place ? 'place' : null;
      if (what && !text.includes(w.later(what)))
        text = `${text.trimEnd()} ${w.later(what)}`;
    }
    return {
      ...s,
      enabled: s.enabled && isOn(templates, s.template),
      gaps,
      text,
    };
  });
}

/**
 * A published meeting for field service that was called off, moved, or
 * carries a word on what is different this time — told at the meetings
 * before it (R-08). Changes of hour or place are not told apart from other
 * edits, so they are not offered (R-09).
 */
function fieldServiceSuggestions(
  input: SuggestionInput,
  w: SuggestionWords,
): Suggestion[] {
  const { lang, weeks } = input;
  const out: Suggestion[] = [];
  const mondays = [...weeks.keys()].sort();
  for (const week of mondays) {
    const ms = meetingsOf(weeks, week);
    if (!ms.length) continue;
    const from = ms[0].date;
    // Up to the first meeting of the next week that has one.
    let until = addDaysISO(week, 13);
    for (let n = addDaysISO(week, 7); weeks.has(n); n = addDaysISO(n, 7)) {
      const nm = meetingsOf(weeks, n);
      if (nm.length) {
        until = nm[0].date;
        break;
      }
    }
    const changed = input.fieldService
      .filter(
        (f) =>
          f.published &&
          f.date > from &&
          f.date <= until &&
          (f.cancelled || !!f.movedFromDate || !!f.notice?.trim()),
      )
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    if (!changed.length) continue;
    const meetings = ms.filter((m) => m.date < changed[0].date);
    if (!meetings.length) continue;
    const lines = changed.map((f) => {
      const at = when(lang, w, f.date, f.time).text;
      if (f.cancelled) return w.fieldServiceCancelled({ when: at });
      if (f.movedFromDate)
        return w.fieldServiceMoved({
          when: at,
          from: day(lang, f.movedFromDate),
        });
      return w.fieldServiceNotice({ when: at, notice: f.notice!.trim() });
    });
    out.push({
      key: `field_service:${week}`,
      topic: 'field_service',
      stage: 'once',
      targetWeek: week,
      meetings,
      defaultKinds: [meetings[0].kind],
      text: lines.join(' '),
      template: 'field_service',
      values: {},
      enabled: true,
      gaps: [],
      facts: factsOf(...lines),
      eventId: null,
      anchorWeek: week,
    });
  }
  return out;
}

/**
 * The first week from `date` on with a midweek meeting on or after it — or,
 * in a week with no midweek meeting, its first meeting — with the meetings
 * from that day.
 */
function firstMidweekOn(
  weeks: Map<string, WeekRules>,
  date: string,
): Pick | null {
  for (const week of [...weeks.keys()].sort()) {
    const ms = meetingsOf(weeks, week);
    const mw = ms.find((m) => m.kind === 'midweek' && m.date >= date);
    if (mw) return { week, meetings: ms.filter((m) => m.date >= date) };
    const any = ms.find((m) => m.date >= date);
    if (any && ms.every((m) => m.kind !== 'midweek'))
      return { week, meetings: ms.filter((m) => m.date >= date) };
  }
  return null;
}

/**
 * A new unbaptized publisher (R-41): offered for the first midweek meeting
 * after the day the card became his. The body coordinator decides whether
 * it is read — «Не нужно» is one tap.
 */
function newPublisherSuggestions(
  input: SuggestionInput,
  w: SuggestionWords,
): Suggestion[] {
  const out: Suggestion[] = [];
  for (const n of input.newPublishers ?? []) {
    const after = addDaysISO(n.since, 1);
    if (!input.weeks.has(mondayOf(after))) continue;
    const p = firstMidweekOn(input.weeks, after);
    if (!p) continue;
    const became = w.became(n.sister);
    const values = { person: n.name, became };
    out.push({
      key: `new_publisher:${n.id}`,
      topic: 'new_publisher',
      stage: 'once',
      targetWeek: p.week,
      meetings: p.meetings,
      defaultKinds: midweekFirst(p),
      text: w.newPublisher({ name: n.name, became, sister: n.sister }),
      template: 'new_publisher',
      values,
      enabled: true,
      gaps: [],
      facts: factsOf(n.name),
      eventId: null,
      anchorWeek: p.week,
    });
  }
  return out;
}

/** The monthly accounts report and «the audit has been done» (R-04). */
function accountsSuggestions(
  input: SuggestionInput,
  w: SuggestionWords,
): Suggestion[] {
  const { lang, weeks } = input;
  const out: Suggestion[] = [];
  const mondays = [...weeks.keys()].sort();
  const firstMidweekFrom = (date: string) => firstMidweekOn(weeks, date);

  // Each month's first midweek meeting carries the report on the month before.
  const months = new Set(mondays.map((m) => addDaysISO(m, 6).slice(0, 7)));
  for (const ym of months) {
    // The week of the 1st must be in view, or the «first» meeting found would
    // be a later one — a month already begun would be reported mid-month.
    if (!weeks.has(mondayOf(`${ym}-01`))) continue;
    const p = firstMidweekFrom(`${ym}-01`);
    if (!p || p.meetings[0].date.slice(0, 7) !== ym) continue;
    const [y, m] = ym.split('-').map(Number);
    const prevY = m === 1 ? y - 1 : y;
    const prevM = m === 1 ? 12 : m - 1;
    const prev = `${prevY}-${String(prevM).padStart(2, '0')}`;
    out.push({
      key: `accounts_month:${prev}`,
      topic: 'accounts_month',
      stage: 'once',
      targetWeek: p.week,
      meetings: p.meetings,
      defaultKinds: midweekFirst(p),
      text: w.accountsMonth({
        month: monthName(lang, prevM, prevY),
        report: w.gapReport,
      }),
      template: 'accounts_month',
      values: { month: monthName(lang, prevM, prevY), report: w.gapReport },
      enabled: true,
      gaps: ['report'],
      facts: factsOf(prev),
      eventId: null,
      anchorWeek: p.week,
    });
  }

  for (const a of input.audits) {
    const q = /^(\d{4})-(Q[1-4])$/.exec(a.period);
    if (!q) continue;
    const after = addDaysISO(a.doneOn, 1);
    if (!weeks.has(mondayOf(after))) continue;
    const p = firstMidweekFrom(after);
    if (!p) continue;
    const year = Number(q[1]);
    const [m1, m2] = AUDIT_MONTHS[q[2]];
    // Q2 runs December to February and is named after the year it ends in.
    const y1 = m1 > m2 ? year - 1 : year;
    const months = `${monthName(lang, m1, y1)} – ${monthName(lang, m2, year)}`;
    out.push({
      key: `accounts_audit:${a.period}`,
      topic: 'accounts_audit',
      stage: 'once',
      targetWeek: p.week,
      meetings: p.meetings,
      defaultKinds: midweekFirst(p),
      text: w.accountsAudit({ months }),
      template: 'accounts_audit',
      values: { months },
      enabled: true,
      gaps: [],
      facts: factsOf(a.period),
      eventId: null,
      anchorWeek: p.week,
    });
  }
  return out;
}
