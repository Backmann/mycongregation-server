import { SPECIAL_MEETING_TYPE } from '../common/week-rules';
import { SupportedLanguage } from '../common/i18n/supported-languages';
import { inviteesOf } from './invitations';
import {
  addDaysISO,
  isCongressEvent,
  isoDowOf,
  memorialTakesKind,
  visitMidweekDowOf,
} from '../common/week-rules';

/**
 * What the congregation is told about an event, in each language.
 *
 * Pure — no database, no clock — so every wording can be read and tested in
 * one place. The notification says what happens and what it means for the
 * meetings; the details stay on the event's own page, one tap away.
 */
export type EventChange = 'created' | 'changed' | 'cancelled' | 'restored';

export interface EventForMessage {
  title: string;
  type: string | null;
  date: string;
  endDate: string | null;
  time: string | null;
  timeEnd: string | null;
  address: string | null;
  /** Somewhere other than the hall; no address yet: «место уточняется». */
  elsewhere?: boolean | null;
  replacesMeeting: boolean;
  coFirstName?: string | null;
  coLastName?: string | null;
  coMidweekDow?: number | null;
  /** How the congregation meeting goes that day — see meeting-mode.ts. */
  meetingMode?: string | null;
  meetingNote?: string | null;
  meetingTime?: string | null;
  meetingAddress?: string | null;
}

export interface Message {
  title: string;
  body: string;
}

/** What a message about a change says besides the day, hour and place. */
export interface ChangeExtras {
  /** The days, hours and place are as they were: not «Now: …». */
  samePlan?: boolean;
  /** The name it was told under, when that is another one. */
  wasTitle?: string | null;
  /** The note, when the keeper asked to tell it. */
  note?: string | null;
  /** A link to the programme was added. */
  programme?: boolean;
  /** … or taken away, and the note likewise. */
  programmeGone?: boolean;
  noteGone?: boolean;
}

/** How much of a note a message carries; the rest is on the event's page. */
export const NOTE_IN_MESSAGE = 160;

/**
 * A note in a message: one line, without the marks the form writes for bold
 * and italics, cut at a word.
 */
export function noteLine(note: string | null | undefined): string | null {
  const flat = (note ?? '')
    .replace(/\*\*/g, '')
    // Italics, but never inside a web address.
    .split(/(https?:\/\/\S+)/)
    .map((x, i) =>
      i % 2
        ? x
        : x.replace(/(^|[^\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])/gu, '$1$2'),
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return null;
  const chars = [...flat];
  if (chars.length <= NOTE_IN_MESSAGE) return flat;
  const cut = chars.slice(0, NOTE_IN_MESSAGE).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > NOTE_IN_MESSAGE / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

type Strings = {
  /** «Раньше: «…»» — the name it was told under. */
  was: (t: string) => string;
  programmeAdded: string;
  programmeGone: string;
  noteGone: string;
  created: (t: string) => string;
  changed: (t: string) => string;
  cancelled: (t: string) => string;
  restored: (t: string) => string;
  tomorrow: (t: string) => string;
  /** An event for the invited only, announced to them (10 November 2026). */
  invited: (t: string) => string;
  inAWeek: (t: string) => string;
  now: string;
  startsAt: (time: string) => string;
  /** The Memorial's hour, not known yet (27 November 2026). */
  timeLater: string;
  /** Elsewhere, the address not known yet. */
  placeLater: string;
  noMeetingsWeek: string;
  noMeetingsBack: string;
  midweekOn: (day: string) => string;
  midweekBack: string;
  noMeetingThatDay: string;
  memorialInsteadMidweek: string;
  memorialInsteadWeekend: string;
  wontHappen: (when: string) => string;
  visitTomorrow: (who: string) => string;
  meetingChanged: string;
  meetingAt: (x: string) => string;
  meetingBack: string;
};

const STR: Record<SupportedLanguage, Strings> = {
  ru: {
    was: (t) => `Раньше называлось: «${t}».`,
    programmeAdded: 'Есть ссылка на программу.',
    programmeGone: 'Ссылки на программу больше нет.',
    noteGone: 'Прежняя заметка больше не действует.',
    created: (t) => `Новое событие: ${t}`,
    changed: (t) => `Изменение: ${t}`,
    cancelled: (t) => `Отменено: ${t}`,
    restored: (t) => `Снова в силе: ${t}`,
    tomorrow: (t) => `Завтра — ${t}`,
    invited: (t) => `Вас приглашают: ${t}`,
    inAWeek: (t) => `Через неделю — ${t}`,
    now: 'Теперь',
    startsAt: (time) => `начало в ${time}`,
    timeLater: 'время уточняется',
    placeLater: 'место уточняется',
    noMeetingsWeek: 'Встреч собрания на этой неделе не будет.',
    noMeetingsBack: 'Встречи собрания на этой неделе идут как обычно.',
    midweekOn: (day) => `Будняя встреча — ${day}.`,
    midweekBack: 'Программа недели вернулась к обычной.',
    noMeetingThatDay: 'Обычной встречи в этот день нет.',
    memorialInsteadMidweek: 'Вместо встречи в будний день.',
    memorialInsteadWeekend: 'Вместо встречи в выходной.',
    wontHappen: (when) => `${when} — события не будет.`,
    visitTomorrow: (who) =>
      who
        ? `Будняя встреча с районным старейшиной — ${who}.`
        : 'Будняя встреча с районным старейшиной.',
    meetingChanged: 'Встреча собрания в этот день идёт с изменениями',
    meetingAt: (x) => `Встреча: ${x}.`,
    meetingBack: 'Встреча собрания в этот день идёт как обычно.',
  },
  en: {
    was: (t) => `Previously: “${t}”.`,
    programmeAdded: 'A link to the programme has been added.',
    programmeGone: 'The link to the programme has been removed.',
    noteGone: 'The earlier note no longer applies.',
    created: (t) => `New event: ${t}`,
    changed: (t) => `Changed: ${t}`,
    cancelled: (t) => `Cancelled: ${t}`,
    restored: (t) => `On again: ${t}`,
    tomorrow: (t) => `Tomorrow — ${t}`,
    invited: (t) => `You are invited: ${t}`,
    inAWeek: (t) => `In a week — ${t}`,
    now: 'Now',
    startsAt: (time) => `starts at ${time}`,
    timeLater: 'time to be announced',
    placeLater: 'place to be announced',
    noMeetingsWeek: 'No congregation meetings this week.',
    noMeetingsBack: 'The congregation meetings this week are held as usual.',
    midweekOn: (day) => `Midweek meeting — ${day}.`,
    midweekBack: 'The week’s programme is back to normal.',
    noMeetingThatDay: 'No regular meeting that day.',
    memorialInsteadMidweek: 'In place of the midweek meeting.',
    memorialInsteadWeekend: 'In place of the weekend meeting.',
    wontHappen: (when) => `${when} — the event will not take place.`,
    visitTomorrow: (who) =>
      who
        ? `Midweek meeting with the circuit overseer — ${who}.`
        : 'Midweek meeting with the circuit overseer.',
    meetingChanged: 'The congregation meeting that day goes ahead with changes',
    meetingAt: (x) => `Meeting: ${x}.`,
    meetingBack: 'The congregation meeting that day is held as usual.',
  },
  de: {
    was: (t) => `Bisher: „${t}“.`,
    programmeAdded: 'Der Link zum Programm ist da.',
    programmeGone: 'Der Link zum Programm wurde entfernt.',
    noteGone: 'Die bisherige Notiz gilt nicht mehr.',
    created: (t) => `Neues Ereignis: ${t}`,
    changed: (t) => `Geändert: ${t}`,
    cancelled: (t) => `Abgesagt: ${t}`,
    restored: (t) => `Wieder geplant: ${t}`,
    tomorrow: (t) => `Morgen — ${t}`,
    invited: (t) => `Sie sind eingeladen: ${t}`,
    inAWeek: (t) => `In einer Woche — ${t}`,
    now: 'Jetzt',
    startsAt: (time) => `Beginn ${time}`,
    timeLater: 'Uhrzeit folgt',
    placeLater: 'Ort folgt',
    noMeetingsWeek: 'In dieser Woche finden keine Zusammenkünfte statt.',
    noMeetingsBack: 'Die Zusammenkünfte dieser Woche finden wie gewohnt statt.',
    midweekOn: (day) => `Zusammenkunft unter der Woche — ${day}.`,
    midweekBack: 'Das Programm der Woche ist wieder wie gewohnt.',
    noMeetingThatDay: 'An diesem Tag keine gewöhnliche Zusammenkunft.',
    memorialInsteadMidweek: 'Anstelle der Zusammenkunft unter der Woche.',
    memorialInsteadWeekend: 'Anstelle der Zusammenkunft am Wochenende.',
    wontHappen: (when) => `${when} — das Ereignis findet nicht statt.`,
    visitTomorrow: (who) =>
      who
        ? `Zusammenkunft unter der Woche mit dem Kreisaufseher — ${who}.`
        : 'Zusammenkunft unter der Woche mit dem Kreisaufseher.',
    meetingChanged:
      'Die Zusammenkunft an diesem Tag findet mit Änderungen statt',
    meetingAt: (x) => `Zusammenkunft: ${x}.`,
    meetingBack: 'Die Zusammenkunft an diesem Tag findet wie gewohnt statt.',
  },
};

const VISIT = 'circuit_overseer_visit';

function fmt(
  dateISO: string,
  lang: SupportedLanguage,
  opts: Intl.DateTimeFormatOptions,
): string {
  try {
    return new Intl.DateTimeFormat(lang, opts).format(
      new Date(`${dateISO}T12:00:00Z`),
    );
  } catch {
    return dateISO;
  }
}

/** «воскресенье, 8 ноября» / «16 июля – 18 июля». */
export function whenOf(e: EventForMessage, lang: SupportedLanguage): string {
  if (e.endDate && e.endDate !== e.date) {
    const o: Intl.DateTimeFormatOptions = {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    };
    return `${fmt(e.date, lang, o)} – ${fmt(e.endDate, lang, o)}`;
  }
  return fmt(e.date, lang, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
}

/** The day the midweek meeting is held during a circuit visit. */
export function visitMidweekDay(e: EventForMessage): string {
  const monday = addDaysISO(e.date, 1 - isoDowOf(e.date));
  return addDaysISO(monday, visitMidweekDowOf(e) - 1);
}

/**
 * The day the evening-before reminder is about: a visit's is the moved
 * midweek meeting — that is the day people have to remember; everything
 * else, its first day.
 */
export function reminderDayOf(e: EventForMessage): string {
  return e.type === VISIT ? visitMidweekDay(e) : e.date;
}

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Time and place in one short clause, or nothing. */
function timePlace(e: EventForMessage, s: Strings): string {
  // «начало в 09:40», but a range speaks for itself: «09:40–16:00».
  const time = e.time
    ? e.timeEnd
      ? `${e.time}–${e.timeEnd}`
      : s.startsAt(e.time)
    : e.type === 'memorial'
      ? s.timeLater
      : null;
  const place = e.address?.trim() || (e.elsewhere ? s.placeLater : null);
  return [time, place].filter(Boolean).join(' · ');
}

/** What the event means for the congregation's own meetings. */
function effectOf(
  e: EventForMessage,
  s: Strings,
  lang: SupportedLanguage,
): string | null {
  if (isCongressEvent({ type: e.type, date: e.date })) return s.noMeetingsWeek;
  if (e.type === VISIT) {
    return s.midweekOn(
      fmt(visitMidweekDay(e), lang, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        timeZone: 'UTC',
      }),
    );
  }
  if (e.type === 'memorial') {
    return memorialTakesKind(e.date) === 'weekend'
      ? s.memorialInsteadWeekend
      : s.memorialInsteadMidweek;
  }
  // A special meeting standing in for one of the week's (R-12) — the same
  // words: they name no event.
  const kind = (e as { replacesKind?: string | null }).replacesKind;
  if (e.type === SPECIAL_MEETING_TYPE && kind) {
    return kind === 'weekend'
      ? s.memorialInsteadWeekend
      : s.memorialInsteadMidweek;
  }
  if (e.replacesMeeting) return s.noMeetingThatDay;
  if (e.meetingMode === 'changed') {
    const note = e.meetingNote?.trim();
    const at = [
      e.meetingTime ? s.startsAt(e.meetingTime) : null,
      e.meetingAddress?.trim() || null,
    ]
      .filter(Boolean)
      .join(' · ');
    return sentence([
      `${s.meetingChanged}${note ? `: ${note}` : ''}.`,
      at ? s.meetingAt(at) : null,
    ]);
  }
  return null;
}

function sentence(parts: (string | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function eventMessage(
  change: EventChange,
  e: EventForMessage,
  lang: SupportedLanguage,
  extras: ChangeExtras = {},
): Message {
  const s = STR[lang];
  const when = capitalize(whenOf(e, lang));
  const tp = timePlace(e, s);
  const head = tp ? `${when} · ${tp}.` : `${when}.`;
  switch (change) {
    case 'created':
      return {
        title: inviteesOf(e.type) ? s.invited(e.title) : s.created(e.title),
        body: sentence([head, effectOf(e, s, lang)]),
      };
    case 'restored':
      return {
        title: s.restored(e.title),
        body: sentence([head, effectOf(e, s, lang)]),
      };
    case 'changed':
      return {
        title: s.changed(e.title),
        body: sentence([
          extras.wasTitle ? s.was(extras.wasTitle) : null,
          extras.samePlan ? head : `${s.now}: ${head}`,
          extras.samePlan ? null : effectOf(e, s, lang),
          extras.programme ? s.programmeAdded : null,
          extras.programmeGone ? s.programmeGone : null,
          extras.noteGone ? s.noteGone : noteLine(extras.note),
        ]),
      };
    case 'cancelled': {
      const back = isCongressEvent({ type: e.type, date: e.date })
        ? s.noMeetingsBack
        : e.type === VISIT
          ? s.midweekBack
          : e.replacesMeeting || e.meetingMode === 'changed'
            ? s.meetingBack
            : null;
      return {
        title: s.cancelled(e.title),
        body: sentence([s.wontHappen(when), back]),
      };
    }
  }
}

/** «Завтра — …», sent the evening before. */
export function reminderMessage(
  e: EventForMessage & { note?: string | null },
  lang: SupportedLanguage,
): Message {
  const s = STR[lang];
  if (e.type === VISIT) {
    const who = [e.coFirstName, e.coLastName].filter(Boolean).join(' ');
    return {
      title: s.tomorrow(e.title),
      body: sentence([s.visitTomorrow(who), noteLine(e.note)]),
    };
  }
  const tp = timePlace(e, s);
  return {
    title: s.tomorrow(e.title),
    body: sentence([
      tp ? `${capitalize(tp)}.` : null,
      effectOf(e, s, lang),
      // What to bring, where to come in: worth most on the evening before
      // (28 December 2026). A special meeting's note stays on its page.
      e.type === SPECIAL_MEETING_TYPE ? null : noteLine(e.note),
    ]),
  };
}

/** «Через неделю — …», to the invited of an event for the invited only. */
export function weekBeforeMessage(
  e: EventForMessage & { note?: string | null },
  lang: SupportedLanguage,
): Message {
  const s = STR[lang];
  const when = capitalize(whenOf(e, lang));
  const tp = timePlace(e, s);
  return {
    title: s.inAWeek(e.title),
    body: sentence([tp ? `${when} · ${tp}.` : `${when}.`, noteLine(e.note)]),
  };
}

/**
 * What a change must touch for the congregation to be told again: the days,
 * the hours, the place, the kind, whether the meeting goes — not a name, a
 * note or a link: those are told when the keeper asks (event-told.ts).
 */
export function signatureOf(e: EventForMessage): string {
  return [
    e.type ?? '',
    e.date,
    e.endDate ?? '',
    e.time ?? '',
    e.timeEnd ?? '',
    e.address ?? '',
    // Only when set, so the signature of every other event stays the very
    // string it was before the flag existed.
    ...(e.elsewhere ? ['elsewhere'] : []),
    e.replacesMeeting ? '1' : '0',
    e.coMidweekDow ?? '',
    // «usual» is the absence of an answer: an old row and a new one agree.
    e.meetingMode && e.meetingMode !== 'usual' ? e.meetingMode : '',
    e.meetingTime ?? '',
    e.meetingAddress ?? '',
    e.meetingNote ?? '',
  ].join('|');
}

const SPECIAL_TALK: Record<
  SupportedLanguage,
  { title: string; body: (theme: string, when: string) => string }
> = {
  ru: {
    title: 'Специальная речь',
    body: (theme, when) => `«${theme}» — ${when}, на встрече в выходные.`,
  },
  en: {
    title: 'Special talk',
    body: (theme, when) => `“${theme}” — ${when}, at the weekend meeting.`,
  },
  de: {
    title: 'Sondervortrag',
    body: (theme, when) =>
      `„${theme}“ — ${when}, in der Zusammenkunft am Wochenende.`,
  },
};

/**
 * «Специальная речь: «…» — воскресенье, 14 марта».
 *
 * Специальная речь с 27 сентября не событие, а речь в журнале; но для
 * собрания это по-прежнему новость, которую стоит сказать всем, — один раз,
 * когда тема записана. Напоминания накануне у неё нет: это обычная встреча.
 */
export function specialTalkMessage(
  theme: string,
  date: string,
  lang: SupportedLanguage,
): Message {
  const s = SPECIAL_TALK[lang];
  const when = whenOf(
    {
      title: theme,
      type: null,
      date,
      endDate: null,
      time: null,
      timeEnd: null,
      address: null,
      replacesMeeting: false,
    },
    lang,
  );
  return { title: s.title, body: s.body(theme, when) };
}
