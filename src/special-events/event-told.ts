import { createHash } from 'crypto';
import {
  EventChange,
  EventForMessage,
  ChangeExtras,
  signatureOf,
} from './event-messages';

/**
 * What people were last told about an event, against how it stands (28
 * December 2026). Every save used to be a message of its own: an event
 * entered, put right twice, removed and brought back was five messages to
 * everybody — and an hour set BACK to what had been said before was no
 * message at all, because the same change was only ever said once. Now the
 * event as it was last said is compared with the event as it is. Pure.
 */
export interface ToldEvent {
  /** Whether people think it takes place. */
  on: boolean;
  title: string;
  type: string | null;
  date: string;
  endDate: string | null;
  time: string | null;
  timeEnd: string | null;
  address: string | null;
  elsewhere: boolean;
  replacesMeeting: boolean;
  coMidweekDow: number | null;
  meetingMode: string | null;
  meetingNote: string | null;
  meetingTime: string | null;
  meetingAddress: string | null;
  /** The note and the programme link as marks: only whether they changed. */
  noteMark: string;
  programmeMark: string;
}

/** An event as this file needs it. */
export interface EventToTell extends EventForMessage {
  note?: string | null;
  programUrl?: string | null;
}

/**
 * The mark of a text. md5 because the migration that recorded what had been
 * said before this existed makes the very same mark in SQL.
 */
export const markOf = (s: string | null | undefined): string =>
  createHash('md5')
    .update(s ?? '')
    .digest('hex');

export function toldOf(e: EventToTell, on: boolean): ToldEvent {
  return {
    on,
    title: e.title,
    type: e.type === 'other' ? null : (e.type ?? null),
    date: String(e.date).slice(0, 10),
    endDate: e.endDate ? String(e.endDate).slice(0, 10) : null,
    time: e.time ?? null,
    timeEnd: e.timeEnd ?? null,
    address: e.address ?? null,
    elsewhere: !!e.elsewhere,
    replacesMeeting: !!e.replacesMeeting,
    coMidweekDow: e.coMidweekDow ?? null,
    meetingMode: e.meetingMode ?? null,
    meetingNote: e.meetingNote ?? null,
    meetingTime: e.meetingTime ?? null,
    meetingAddress: e.meetingAddress ?? null,
    noteMark: markOf(e.note),
    programmeMark: markOf(e.programUrl),
  };
}

export interface ToSay {
  change: EventChange;
  /** The event the message is about: a cancellation names what was SAID. */
  about: EventForMessage;
  extras: ChangeExtras;
}

/**
 * What is to be said, or null for nothing.
 *
 * @param asked the keeper asked to tell a change that is not told by itself:
 *   the name, the note, the programme link.
 */
export function whatToSay(
  told: ToldEvent | null,
  now: EventToTell,
  on: boolean,
  asked: boolean,
): ToSay | null {
  if (!told?.on) {
    if (!on) return null;
    return { change: told ? 'restored' : 'created', about: now, extras: {} };
  }
  if (!on) return { change: 'cancelled', about: told, extras: {} };

  const is = toldOf(now, true);
  const planChanged = signatureOf(told) !== signatureOf(is);
  const renamed = told.title !== is.title;
  const noted = told.noteMark !== is.noteMark;
  const linked = told.programmeMark !== is.programmeMark;
  if (!planChanged && !(asked && (renamed || noted || linked))) return null;
  return {
    change: 'changed',
    about: now,
    extras: {
      samePlan: !planChanged,
      wasTitle: renamed ? told.title : null,
      note: asked && noted ? (now.note ?? null) : null,
      noteGone: asked && noted && !now.note?.trim(),
      programme: asked && linked && !!now.programUrl?.trim(),
      programmeGone: asked && linked && !now.programUrl?.trim(),
    },
  };
}
