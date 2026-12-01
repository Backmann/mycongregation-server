import { SupportedLanguage } from '../common/i18n/supported-languages';
import type { MeetingKind } from '../common/week-rules';
import { dayOf } from '../meeting-moves/meeting-move-messages';
import type { NotHeldReason } from './not-held.service';

/**
 * The words to a brother whose part or duty was taken off a meeting that is
 * not held (1 December 2026, events review).
 *
 * The parts were taken off quietly on the thought that everyone knows from
 * the event itself. Not everyone does: whoever switched off the notices of
 * events heard nothing, and his part simply left «Мои назначения». Now each
 * one with something at that meeting is told, in his own language, what was
 * his and why — once, when it is taken off.
 */
export interface Message {
  title: string;
  body: string;
}

type Strings = {
  title: string;
  titleMany: string;
  backTitle: string;
  back: string;
  meeting: Record<MeetingKind, string>;
  on: (day: string) => string;
  notHeld: string;
  reason: Record<NotHeldReason, string>;
  off: (what: string) => string;
};

const STR: Record<SupportedLanguage, Strings> = {
  ru: {
    title: 'Ваше назначение снято',
    titleMany: 'Ваши назначения сняты',
    backTitle: 'Назначение снова в программе',
    back: 'снятие отменено — ваше назначение снова в программе.',
    meeting: { midweek: 'Будняя встреча', weekend: 'Выходная встреча' },
    on: (d) => ` (${d})`,
    notHeld: 'не проводится',
    reason: {
      congress: 'на этой неделе конгресс',
      memorial: 'на этой неделе Вечеря воспоминания',
      replaced: 'её заменяет особое событие',
    },
    off: (w) => `Снято: ${w}.`,
  },
  en: {
    title: 'Your assignment is off',
    titleMany: 'Your assignments are off',
    backTitle: 'Assignment back in the programme',
    back: 'taking it off was undone — your assignment is back in the programme.',
    meeting: { midweek: 'The midweek meeting', weekend: 'The weekend meeting' },
    on: (d) => ` on ${d}`,
    notHeld: 'is not held',
    reason: {
      congress: 'there is a convention this week',
      memorial: 'the Memorial is this week',
      replaced: 'a special event takes its place',
    },
    off: (w) => `Taken off: ${w}.`,
  },
  de: {
    title: 'Ihre Aufgabe entfällt',
    titleMany: 'Ihre Aufgaben entfallen',
    backTitle: 'Aufgabe wieder im Programm',
    back: 'das Streichen wurde rückgängig gemacht — Ihre Aufgabe steht wieder im Programm.',
    meeting: {
      midweek: 'Die Zusammenkunft unter der Woche',
      weekend: 'Die Wochenendzusammenkunft',
    },
    on: (d) => ` am ${d}`,
    notHeld: 'findet nicht statt',
    reason: {
      congress: 'in dieser Woche ist ein Kongress',
      memorial: 'in dieser Woche ist das Gedächtnismahl',
      replaced: 'stattdessen findet eine besondere Veranstaltung statt',
    },
    off: (w) => `Entfällt: ${w}.`,
  },
};

export function notHeldMessage(
  input: {
    kind: MeetingKind;
    date: string | null;
    reason: NotHeldReason;
    items: string[];
  },
  lang: SupportedLanguage,
): Message {
  const s = STR[lang];
  const day = input.date ? s.on(dayOf(input.date, lang)) : '';
  const what = input.items.join(', ');
  return {
    title: input.items.length > 1 ? s.titleMany : s.title,
    body: `${s.meeting[input.kind]}${day} ${s.notHeld} — ${s.reason[input.reason]}.${
      what ? ` ${s.off(what)}` : ''
    }`,
  };
}

/** «Вернуть» after it: the same meeting, and that it is his again. */
export function givenBackMessage(
  input: { kind: MeetingKind; date: string | null },
  lang: SupportedLanguage,
): Message {
  const s = STR[lang];
  const day = input.date ? s.on(dayOf(input.date, lang)) : '';
  return {
    title: s.backTitle,
    body: `${s.meeting[input.kind]}${day}: ${s.back}`,
  };
}
