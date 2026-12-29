import { MEETING_NAMES, PART_NAMES } from '../common/i18n/push-strings';
import {
  SECOND_PRAYER_LABEL,
  TALK_AND_PRAYER_LABEL,
} from '../common/closing-prayer';
import {
  HALL,
  hallWord,
  noteToSay,
  whatOf,
} from '../co-visit-items/co-visit-notice';
import { SupportedLanguage } from '../common/i18n/supported-languages';

/**
 * THE EVENING DIGEST: what a person is told about their own assignments.
 *
 * Decided 1–2 October 2026, after an audit found that an assignment was
 * announced once — when the programme was published or changed — and never
 * again, and that on the weekend meeting it was usually not announced at all
 * because the change had been applied «тихо».
 *
 *   - A part is recalled 21, 14, 7, 3 and 1 day before, around 18:00.
 *     Lionel's own ladder: the nearer the meeting, the oftener.
 *   - A duty (microphones, attendants, sound) is recalled 7 and 1 day before:
 *     nobody prepares three weeks to carry a microphone.
 *   - A person may choose the short ladder (7 and 1) for parts as well. The
 *     evening before cannot be switched off here.
 *   - ONE message an evening, whatever falls due: three parts and a duty are
 *     one digest, not four notifications.
 *   - ONE LINE A MEETING. Somebody who chairs and prays on the same Sunday
 *     reads the day once and both things after it (Lionel, 3 October 2026,
 *     on the first real digest: the day was printed twice over four lines of
 *     a locked screen).
 *   - A step already passed is not caught up. Somebody assigned ten days
 *     ahead hears at seven.
 *   - THE FIRST WORD ABOUT AN ITEM SAYS «ВАМ НАЗНАЧЕНО». «Применить тихо»
 *     means silent NOW, not silent for ever: the person learns from the next
 *     step, and it must not read as a reminder of something they never heard.
 *   - An item that was announced and is no longer theirs is said too —
 *     otherwise a brother prepares a part that was given to somebody else.
 *
 * Everything here is pure: dates in, lines out. What was already said is a
 * list of marks the caller keeps.
 */

export type Ladder = 'full' | 'short';
export type ItemType =
  | 'part'
  | 'duty'
  | 'service'
  | 'cleaning'
  | 'talk'
  | 'cart'
  | 'co';
export type MeetingKindOf =
  | 'midweek'
  | 'weekend'
  | 'service'
  | 'away'
  | 'cart'
  | 'co'
  // The weekly cleaning of the hall, on the day the group chose (cleaning
  // R-03, 5 December 2026): a line of its own, with its hour.
  | 'hall';

/**
 * Things that are only ever RECALLED here — never announced, never marked.
 *
 *   - `service`: conducting a meeting for field service. The conductor is
 *     told the moment he is put down.
 *   - `talk`: a talk one of ours gives in ANOTHER congregation. He is told
 *     when it is arranged (OutgoingTalkNotificationsService); here it comes
 *     back a week before and the evening before, like a duty.
 *   - `cleaning`: the hall after a meeting, which a whole service group does.
 *     Nobody is «assigned» it — the group's week simply comes round — so it
 *     is a line in tomorrow's digest and nothing more (3 October 2026: it
 *     was the one thing a person did at a meeting that the digest left out).
 *   - `cart`: a shift at the stand. He is told when the week is published
 *     or when he is put on later; here it comes back the evening before,
 *     with the hour, the place and who stands with him (2 November 2026).
 */
const RECALL_ONLY: ReadonlySet<ItemType> = new Set<ItemType>([
  // `co`: what is his at a circuit overseer's visit. He is told when the week
  // is published and when it changes (co-visit-notice.service.ts); here it
  // comes back a week before and the evening before (18 November 2026).
  'co',
  'service',
  'cleaning',
  'talk',
  'cart',
]);
export const isRecallOnly = (type: ItemType): boolean => RECALL_ONLY.has(type);

export const PART_STEPS: Record<Ladder, readonly number[]> = {
  full: [21, 14, 7, 3, 1],
  short: [7, 1],
};
export const DUTY_STEPS: readonly number[] = [7, 1];
export const SERVICE_STEPS: readonly number[] = [1];
// The cleaning after a meeting: a week before and the evening before, like
// a duty (notifications R-17, R-38). The push two hours before stays: it is
// the only word the group gets for the Memorial evening, which the digest
// does not carry.
export const CLEANING_STEPS: readonly number[] = [7, 1];
// The weekly cleaning: the group was told the moment it chose its day, so the
// digest recalls it only the evening before (cleaning R-03).
export const HALL_STEPS: readonly number[] = [1];
export const TALK_STEPS: readonly number[] = [7, 1];
export const CART_STEPS: readonly number[] = [1];
export const CO_STEPS: readonly number[] = [7, 1];

export function stepsFor(
  type: ItemType,
  ladder: Ladder,
  kind?: string,
): readonly number[] {
  if (type === 'service') return SERVICE_STEPS;
  if (type === 'cleaning') return kind === 'hall' ? HALL_STEPS : CLEANING_STEPS;
  if (type === 'talk') return TALK_STEPS;
  if (type === 'cart') return CART_STEPS;
  if (type === 'co') return CO_STEPS;
  return type === 'duty' ? DUTY_STEPS : PART_STEPS[ladder];
}

/** Something a person holds at a meeting. */
export interface ReminderItem {
  type: ItemType;
  /** The assignment's or the duty's own id. */
  id: string;
  /** The meeting's calendar day, visit shifts included. */
  date: string;
  kind: MeetingKindOf;
  /** How to name it WITHOUT a language: resolved by labelOf. */
  labelKey: string;
  labelTitle: string | null;
  /** The person is the assistant on this part, not its main assignee. */
  assistant: boolean;
  /** Microphone number and the like, 1-based; null when there is one. */
  slot: number | null;
  /** For a field-service meeting: when it starts and where. */
  time?: string | null;
  /** For a shift at the stand: when it ends, its kind, who stands with him. */
  endTime?: string | null;
  equipmentKind?: string | null;
  /**
   * Who stands with him: at the stand, everybody on the shift; on a part,
   * the one person of the pair who is not he — the assistant when he has
   * the part, the one who has it when he assists.
   */
  with?: string[];
  /**
   * A part's other half, as a card: what the record of «сказано» keeps, so
   * that a later word can say the pair CHANGED. Null — a part with no second
   * person; undefined — not a part, or not known.
   */
  partnerId?: string | null;
  /**
   * The pair is not what this person was last told: a new second person
   * («новый помощник») or none any more. Set only where that is news.
   */
  partnerChange?: 'new' | 'none';
  place?: string | null;
  /**
   * A talk of ours in another congregation: the Watchtower study's songs
   * that weekend, which he should not choose as his opening song (Lionel,
   * 25 October 2026). Empty when the week's study is not imported.
   */
  avoidSongs?: number[];
  /**
   * A line of a circuit overseer's visit: with whom (the overseer, his wife)
   * and who is visiting — what the words need (18 November 2026).
   */
  co?: {
    side: 'co' | 'wife' | null;
    withWife: boolean;
    name: string;
    wife: string;
    note: string | null;
  };
  /**
   * Where it stands in the programme. Only decides the order in which the
   * things of one meeting are named; a duty comes after the parts.
   */
  order?: number;
  /**
   * A student part's lesson and setting, as the workbook gives them
   * (assignments.lesson / .setting, 23 November 2026): what he prepares, said
   * in the weeks he prepares it in.
   */
  lesson?: string | null;
  setting?: string | null;
  /**
   * The chairman's part: how many announcements wait to be read at that
   * meeting (announcements R-09 step 5). Said the evening before only — a
   * week ahead the list is still being written. The number, never the words.
   */
  announcements?: number;
}

/** What the person has already been told about. */
export interface ReminderMark {
  type: ItemType;
  id: string;
  date: string;
  kind: MeetingKindOf;
  labelKey: string;
  labelTitle: string | null;
  assistant: boolean;
  slot: number | null;
  /**
   * Whom he was told he works with on this part. `partnerKnown` false — a
   * mark written before the pair was recorded (9 November 2026): no change
   * can be read from it, so none is claimed.
   */
  partnerId?: string | null;
  partnerKnown?: boolean;
}

/**
 * Did the pair change since this person was told? Only a part, and only when
 * what he was told is on record.
 */
export function partnerChangeOf(
  told: Pick<ReminderMark, 'partnerId' | 'partnerKnown'> | undefined,
  now: Pick<ReminderItem, 'type' | 'partnerId'>,
): 'new' | 'none' | undefined {
  if (!told?.partnerKnown || now.type !== 'part') return undefined;
  if (now.partnerId === undefined) return undefined;
  const was = told.partnerId ?? null;
  const is = now.partnerId ?? null;
  if (was === is) return undefined;
  return is ? 'new' : 'none';
}

export interface DigestLine {
  tone: 'new' | 'reminder' | 'cancelled';
  item: ReminderItem | ReminderMark;
  daysLeft: number;
}

export interface DigestPlan {
  lines: DigestLine[];
  /** Items to record as told (new ones, and reminded ones whose day moved). */
  mark: ReminderItem[];
  /** Marks to drop: said to be cancelled, or simply past. */
  forget: ReminderMark[];
}

const DAY = 24 * 60 * 60 * 1000;

export function daysBetween(fromISO: string, toISO: string): number {
  return Math.round(
    (Date.parse(`${toISO}T00:00:00Z`) - Date.parse(`${fromISO}T00:00:00Z`)) /
      DAY,
  );
}

const keyOf = (x: { type: ItemType; id: string }) => `${x.type}:${x.id}`;

/**
 * What to say to one person this evening.
 *
 * `items` is everything they hold from today on; `marks` is everything they
 * were told. The two together are enough — no clock, no database.
 */
export function planDigest(input: {
  today: string;
  ladder: Ladder;
  items: ReminderItem[];
  marks: ReminderMark[];
}): DigestPlan {
  const { today, ladder } = input;
  const markByKey = new Map(input.marks.map((m) => [keyOf(m), m]));
  const held = new Set(input.items.map(keyOf));

  const lines: DigestLine[] = [];
  const mark: ReminderItem[] = [];
  const forget: ReminderMark[] = [];

  for (const item of input.items) {
    const daysLeft = daysBetween(today, item.date);
    const told = markByKey.get(keyOf(item));
    // The meeting moved (a visit week, an event): keep the mark on the day
    // the item is on now, or a later «cancelled» would name the wrong day.
    if (told && told.date !== item.date) mark.push(item);
    if (daysLeft < 1) continue;
    if (!stepsFor(item.type, ladder, item.kind).includes(daysLeft)) continue;
    if (isRecallOnly(item.type)) {
      lines.push({ tone: 'reminder', item, daysLeft });
      continue;
    }
    // A pair changed since he was last told — «тихо», or before the press —
    // is said on the line that recalls it, and remembered as said.
    const change = told ? partnerChangeOf(told, item) : undefined;
    const said = change ? { ...item, partnerChange: change } : item;
    lines.push({ tone: told ? 'reminder' : 'new', item: said, daysLeft });
    if (!told) mark.push(item);
    else if (
      change ||
      (item.type === 'part' &&
        item.partnerId !== undefined &&
        !told.partnerKnown)
    ) {
      // Also a mark from before the pair was recorded: what was just said is
      // the pair, so it is on record from now on.
      if (told.date === item.date) mark.push(item);
    }
  }

  for (const m of input.marks) {
    if (held.has(keyOf(m))) continue;
    forget.push(m);
    const daysLeft = daysBetween(today, m.date);
    // Taken away before the day: say so. A mark whose day has passed is just
    // history and goes without a word.
    if (daysLeft >= 1) lines.push({ tone: 'cancelled', item: m, daysLeft });
  }

  lines.sort(
    (a, b) =>
      a.item.date.localeCompare(b.item.date) ||
      Number(a.tone === 'cancelled') - Number(b.tone === 'cancelled'),
  );
  return { lines, mark, forget };
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

export const DUTY_NAMES: Record<SupportedLanguage, Record<string, string>> = {
  ru: {
    security: 'Распорядитель у входа',
    attendant: 'Распорядитель в зале',
    microphone: 'Микрофон',
    av: 'Аудио/Видео',
    zoom: 'Видеосвязь (Zoom)',
    stage: 'Сцена',
    ventilation: 'Проветривание',
    timekeeper: 'Ведущий времени',
    custom: 'Обязанность',
  },
  en: {
    security: 'Entrance attendant',
    attendant: 'Hall attendant',
    microphone: 'Microphone',
    av: 'Audio/Video',
    zoom: 'Video conferencing (Zoom)',
    stage: 'Stage',
    ventilation: 'Ventilation',
    timekeeper: 'Timekeeper',
    custom: 'Duty',
  },
  de: {
    security: 'Ordner am Eingang',
    attendant: 'Ordner im Saal',
    microphone: 'Mikrofon',
    av: 'Audio/Video',
    zoom: 'Videokonferenz (Zoom)',
    stage: 'Bühne',
    ventilation: 'Lüftung',
    timekeeper: 'Zeitnehmer',
    custom: 'Aufgabe',
  },
};

/**
 * Parts named by what the person DOES, not by the title they carry.
 *
 * A prayer's title is the song beside it; the Watchtower conductor's is the
 * article, the speaker's is the theme of the talk. «Вам назначено: Доверяйте
 * Иегове» tells a brother nothing about what he was asked to do; «Изучение
 * «Сторожевой башни» — ведущий» does. The student parts are the other way
 * round: their title IS the name («Начинайте разговор»), and the table has
 * only «Совершенствуй своё служение 2».
 */
const ROLE_NAMED = new Set<string>([
  'midweek_chairman',
  'midweek_opening_prayer',
  'midweek_closing_prayer',
  'treasures_talk',
  'spiritual_gems',
  'bible_reading',
  'cbs_conductor',
  'cbs_reader',
  'weekend_chairman',
  'weekend_opening_prayer',
  'weekend_closing_prayer',
  SECOND_PRAYER_LABEL,
  'public_talk_speaker',
  TALK_AND_PRAYER_LABEL,
  'watchtower_conductor',
  'watchtower_reader',
  'co_service_talk',
  'co_concluding_talk',
]);

/** The equipment at a place, by the reader's word for it (S-80). */
const CART_KINDS: Record<SupportedLanguage, Record<string, string>> = {
  ru: { cart: 'тележка', stand: 'стенд', kiosk: 'стойка', table: 'стол' },
  en: { cart: 'cart', stand: 'stand', kiosk: 'kiosk', table: 'table' },
  de: { cart: 'Trolley', stand: 'Ständer', kiosk: 'Kiosk', table: 'Tisch' },
};
function cartKind(lang: SupportedLanguage, k?: string | null): string {
  return CART_KINDS[lang][k ?? 'cart'] ?? CART_KINDS[lang].cart;
}

interface Words {
  assigned: string;
  tomorrow: string;
  upcoming: string;
  cancelledTitle: string;
  newPrefix: string;
  cancelledPrefix: string;
  cancelledTail: string;
  assistant: string;
  part: string;
  /** «встреча для проповеди — ведёте вы» */
  conducting: string;
  /** «уборка после встречи (ваша группа)» */
  cleaning: string;
  /** «еженедельная уборка зала (ваша группа)» */
  cleaningWeekly: string;
  /** «речь в собрании Dortmund» / «речь в другом собрании» */
  talkAt: (congregation: string) => string;
  talkAway: string;
  /** «на изучении «Сторожевой башни» песни 12 и 34 — их не выбирайте» */
  avoidSongs: (songs: string) => string;
  /** «стенд Bahnhof», by the kind of equipment there. */
  cart: (kind: string | null | undefined, place: string) => string;
  /** «вместе: Хоффман Феликс» */
  together: (names: string) => string;
  /** A student part's setting in a few words: «по домам». */
  setting: Record<'house' | 'informal' | 'public', string>;
  /**
   * A part done by two, as the person of each half reads it — names in the
   * nominative, as the programme writes them: declining a name by rule
   * («с Урбан Юлией») goes wrong too often to be worth it.
   */
  pair: {
    /** He has the part: «помощник: Кох Виктория». */
    helper: (name: string) => string;
    /** He assists: «помощник, в паре: Урбан Юлия». */
    helping: (name: string) => string;
    /** He has the part, and the helper is not the one he was told of. */
    newHelper: (name: string) => string;
    /** He has the part, and the helper he was told of is gone. */
    noHelper: string;
    /** He assists, and the part is now somebody else's. */
    newLead: (name: string) => string;
    /**
     * Under a reminder a week before a part done by two, or under the first
     * word of one that comes later than that: the pair has to meet first.
     */
    prepare: string;
  };
  and: string;
  when: (days: number) => string;
  /** «объявлений: 3» after the chairman's part, the evening before. */
  toRead: (n: number) => string;
}

/** «песни 12 и 34», «песня 12»; «songs 12 and 34»; «Lieder 12 und 34». */
function songList(
  songs: number[],
  lang: SupportedLanguage,
  and: string,
): string {
  const nums =
    songs.length === 1
      ? String(songs[0])
      : `${songs.slice(0, -1).join(', ')} ${and} ${songs[songs.length - 1]}`;
  const one = songs.length === 1;
  if (lang === 'ru') return `${one ? 'песня' : 'песни'} ${nums}`;
  if (lang === 'de') return `${one ? 'Lied' : 'Lieder'} ${nums}`;
  return `${one ? 'song' : 'songs'} ${nums}`;
}

/** «2 дня», «5 дней», «21 день», «22 дня» — any number, not only the steps. */
function ruDays(n: number): string {
  const tens = n % 100;
  const ones = n % 10;
  if (tens >= 11 && tens <= 14) return 'дней';
  if (ones === 1) return 'день';
  if (ones >= 2 && ones <= 4) return 'дня';
  return 'дней';
}

const WORDS: Record<SupportedLanguage, Words> = {
  ru: {
    assigned: 'Вам назначено',
    tomorrow: 'Завтра у вас',
    upcoming: 'Ваши ближайшие задания',
    cancelledTitle: 'Назначение отменено',
    newPrefix: 'Новое: ',
    cancelledPrefix: 'Отменено: ',
    cancelledTail: 'готовиться не нужно',
    assistant: 'помощник',
    part: 'часть программы',
    conducting: 'встреча для проповеди — ведёте вы',
    cleaning: 'уборка после встречи (ваша группа)',
    cleaningWeekly: 'еженедельная уборка зала (ваша группа)',
    talkAt: (c) => `ваша речь в собрании ${c}`,
    talkAway: 'ваша речь в другом собрании',
    avoidSongs: (n) =>
      `на изучении «Сторожевой башни» ${n} — для вступления их не выбирайте`,
    cart: (k, place) => `${cartKind('ru', k)}${place ? ` ${place}` : ''}`,
    together: (n) => `вместе: ${n}`,
    setting: {
      house: 'по домам',
      informal: 'неформально',
      public: 'в общественных местах',
    },
    pair: {
      helper: (n) => `помощник: ${n}`,
      helping: (n) => `помощник, в паре: ${n}`,
      newHelper: (n) => `новый помощник: ${n}`,
      noHelper: 'помощника пока нет',
      newLead: (n) => `помощник, теперь в паре: ${n}`,
      prepare: 'Договоритесь с напарником, когда подготовитесь вместе.',
    },
    and: 'и',
    toRead: (n) => `объявлений: ${n}`,
    when: (d) =>
      d <= 0
        ? 'сегодня'
        : d === 1
          ? 'завтра'
          : d === 7
            ? 'через неделю'
            : d === 14
              ? 'через 2 недели'
              : d === 21
                ? 'через 3 недели'
                : `через ${d} ${ruDays(d)}`,
  },
  en: {
    assigned: 'You have been assigned',
    tomorrow: 'Tomorrow you have',
    upcoming: 'Your coming assignments',
    cancelledTitle: 'Assignment cancelled',
    newPrefix: 'New: ',
    cancelledPrefix: 'Cancelled: ',
    cancelledTail: 'no need to prepare',
    assistant: 'assistant',
    part: 'a part',
    conducting: 'field service meeting — you conduct',
    cleaning: 'cleaning after the meeting (your group)',
    cleaningWeekly: 'weekly cleaning of the hall (your group)',
    talkAt: (c) => `your talk in ${c}`,
    talkAway: 'your talk in another congregation',
    avoidSongs: (n) =>
      `the Watchtower study sings ${n} — do not choose them to open`,
    cart: (k, place) => `${cartKind('en', k)}${place ? ` at ${place}` : ''}`,
    together: (n) => `with ${n}`,
    setting: {
      house: 'house to house',
      informal: 'informal witnessing',
      public: 'public witnessing',
    },
    pair: {
      helper: (n) => `assistant: ${n}`,
      helping: (n) => `assistant to ${n}`,
      newHelper: (n) => `new assistant: ${n}`,
      noHelper: 'no assistant for now',
      newLead: (n) => `assistant, now to ${n}`,
      prepare: 'Agree with your partner when to prepare together.',
    },
    and: 'and',
    toRead: (n) => `announcements: ${n}`,
    when: (d) =>
      d <= 0
        ? 'today'
        : d === 1
          ? 'tomorrow'
          : d === 7
            ? 'in a week'
            : d === 14
              ? 'in 2 weeks'
              : d === 21
                ? 'in 3 weeks'
                : `in ${d} days`,
  },
  // «Sie», as the app speaks German (decision of 28 September 2026).
  de: {
    assigned: 'Ihnen wurde zugeteilt',
    tomorrow: 'Morgen haben Sie',
    upcoming: 'Ihre nächsten Aufgaben',
    cancelledTitle: 'Aufgabe entfällt',
    newPrefix: 'Neu: ',
    cancelledPrefix: 'Entfällt: ',
    cancelledTail: 'keine Vorbereitung nötig',
    assistant: 'Partner',
    part: 'ein Programmpunkt',
    conducting: 'Zusammenkunft für den Predigtdienst — Sie leiten',
    cleaning: 'Reinigung nach der Zusammenkunft (Ihre Gruppe)',
    cleaningWeekly: 'wöchentliche Reinigung des Saals (Ihre Gruppe)',
    talkAt: (c) => `Ihr Vortrag in ${c}`,
    talkAway: 'Ihr Vortrag in einer anderen Versammlung',
    avoidSongs: (n) =>
      `beim Wachtturm-Studium: ${n} — bitte nicht als Anfangslied wählen`,
    cart: (k, place) => `${cartKind('de', k)}${place ? ` ${place}` : ''}`,
    together: (n) => `mit ${n}`,
    setting: {
      house: 'von Haus zu Haus',
      informal: 'informelles Zeugnisgeben',
      public: 'öffentliches Zeugnisgeben',
    },
    pair: {
      helper: (n) => `Partner: ${n}`,
      helping: (n) => `Partner von ${n}`,
      newHelper: (n) => `neuer Partner: ${n}`,
      noHelper: 'vorerst kein Partner',
      newLead: (n) => `Partner, jetzt von ${n}`,
      prepare: 'Sprecht ab, wann ihr gemeinsam übt.',
    },
    and: 'und',
    toRead: (n) => `Bekanntmachungen: ${n}`,
    when: (d) =>
      d <= 0
        ? 'heute'
        : d === 1
          ? 'morgen'
          : d === 7
            ? 'in einer Woche'
            : d === 14
              ? 'in 2 Wochen'
              : d === 21
                ? 'in 3 Wochen'
                : `in ${d} Tagen`,
  },
};

/** «Чт 22 октября» — the weekday carries half the meaning of a date. */
export function shortDay(dateISO: string, lang: SupportedLanguage): string {
  try {
    const d = new Date(`${dateISO}T12:00:00Z`);
    // «7 October», not «October 7»: plain `en` is the American order, and
    // the month names elsewhere (the report reminders) are British already.
    const locale = lang === 'en' ? 'en-GB' : lang;
    const weekday = new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      timeZone: 'UTC',
    })
      .format(d)
      .replace(/\.$/, '');
    const day = new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    }).format(d);
    return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)} ${day}`;
  } catch {
    return dateISO;
  }
}

/** The name of a part or a duty, in the reader's language. */
export function labelOf(
  x: Pick<
    ReminderItem,
    'type' | 'labelKey' | 'labelTitle' | 'assistant' | 'slot'
  > &
    Partial<Pick<ReminderItem, 'with' | 'partnerChange'>>,
  lang: SupportedLanguage,
): string {
  const w = WORDS[lang];
  const title = x.labelTitle?.trim();
  let name: string;
  if (x.type === 'cleaning') return w.cleaning;
  if (x.type === 'duty') {
    name = title || DUTY_NAMES[lang][x.labelKey] || DUTY_NAMES[lang].custom;
    if (x.slot) name = `${name} ${x.slot}`;
  } else {
    const role = PART_NAMES[lang][x.labelKey];
    // The imported title is «<name of the part>: <first note, up to 120
    // characters>». On a locked screen only the name belongs.
    const head = title ? title.split(': ')[0].trim() : '';
    // A part with neither a title nor a known key is still a part: saying so
    // is better than printing `bible_reading` at somebody.
    name = (ROLE_NAMED.has(x.labelKey) ? role : head) || role || head || w.part;
  }
  if (x.type === 'part') return withPair(name, x, lang);
  return x.assistant ? `${name} (${w.assistant})` : name;
}

/**
 * A part's name with the other half of its pair, as this person reads it:
 * «Начинайте разговор (помощник: Кох Виктория)», «… (помощник, в паре:
 * Урбан Юлия)», «… (новый помощник: Рупп Олеся)», «… (помощника пока нет)».
 * Without a second person it is the name alone — «(помощник)» on the
 * assistant's side.
 */
export function withPair(
  name: string,
  x: { assistant: boolean } & Partial<
    Pick<ReminderItem, 'with' | 'partnerChange'>
  >,
  lang: SupportedLanguage,
): string {
  const w = WORDS[lang];
  const p = w.pair;
  const other = x.with?.[0]?.trim();
  if (x.assistant) {
    if (!other) return `${name} (${w.assistant})`;
    return `${name} (${x.partnerChange === 'new' ? p.newLead(other) : p.helping(other)})`;
  }
  if (x.partnerChange === 'none') return `${name} (${p.noHelper})`;
  if (!other) return name;
  return `${name} (${x.partnerChange === 'new' ? p.newHelper(other) : p.helper(other)})`;
}

/**
 * What a student part is given to work on, after its name: « — lmd урок 3,
 * пункт 3, по домам» (23 November 2026). Nothing when the part has neither.
 */
export function studyOf(
  x: Pick<ReminderItem, 'type' | 'lesson' | 'setting'>,
  lang: SupportedLanguage,
): string {
  if (x.type !== 'part') return '';
  const setting =
    x.setting === 'house' || x.setting === 'informal' || x.setting === 'public'
      ? WORDS[lang].setting[x.setting]
      : null;
  const what = [x.lesson?.trim() || null, setting].filter(Boolean).join(', ');
  return what ? ` — ${what}` : '';
}

/**
 * After the chairman's part, the evening before: how many announcements he
 * reads — «Председатель (объявлений: 2)». Nothing when there are none, and
 * nothing earlier: a week ahead the coordinator is still writing.
 */
export function toReadOf(
  x: Pick<ReminderItem, 'type'> & Partial<Pick<ReminderItem, 'announcements'>>,
  daysLeft: number,
  lang: SupportedLanguage,
): string {
  if (x.type !== 'part' || daysLeft !== 1 || !x.announcements) return '';
  return ` (${WORDS[lang].toRead(x.announcements)})`;
}

/**
 * The things of one meeting, one after another. A lesson has commas of its
 * own («lmd урок 3, пункт 3, по домам»), so where one is said the things are
 * parted by «; » — or «Микрофон 1» would read as the end of the lesson (the
 * reviewer's point, 23 November 2026).
 */
export function joinParts(names: string[]): string {
  return names.join(names.some((n) => n.includes(' — ')) ? '; ' : ', ');
}

/**
 * «завтра», «через 2 дня» — said after an assignment that falls this close,
 * so a late word reads as late: the pair has little time to meet.
 */
export const SOON_DAYS = 3;
export function whenWord(days: number, lang: SupportedLanguage): string {
  return WORDS[lang].when(days);
}

export interface DigestText {
  title: string;
  body: string;
}

/**
 * The digest as a person reads it. Null when there is nothing to say.
 *
 * The heading says what KIND of evening this is, because that is all a locked
 * screen shows: an assignment heard for the first time, tomorrow's meeting, a
 * cancellation, or simply what is coming.
 */
export function writeDigest(
  lines: DigestLine[],
  lang: SupportedLanguage,
): DigestText | null {
  if (lines.length === 0) return null;
  const w = WORDS[lang];
  const live = lines.filter((l) => l.tone !== 'cancelled');
  // The hall's cleaning is never «news» — nobody is assigned it — so it does
  // not decide the heading: a part heard of for the first time, with the
  // group's cleaning beside it, is still «Вам назначено».
  const said = lines.filter((l) => l.item.type !== 'cleaning');
  const allNew = said.length > 0 && said.every((l) => l.tone === 'new');
  const allCancelled = live.length === 0;
  const allTomorrow =
    live.length > 0 &&
    lines.every((l) => l.tone !== 'cancelled' && l.daysLeft === 1);

  const title = allCancelled
    ? w.cancelledTitle
    : allNew
      ? w.assigned
      : allTomorrow
        ? w.tomorrow
        : w.upcoming;

  // «Завтра у вас» has said when; any other heading has not. It stands by
  // the day it explains, not after a list of things where it would read as
  // belonging to the last of them.
  const whenOf = (l: DigestLine) =>
    title === w.tomorrow ? '' : ` (${w.when(l.daysLeft)})`;

  // One line a meeting: lines that would open with the same words are one
  // line that names everything after them.
  const groups: { head: string; tail: string; lines: DigestLine[] }[] = [];
  const byHead = new Map<string, (typeof groups)[number]>();
  // The cleaning after a meeting belongs on that meeting's line, whatever
  // that line is — news or a reminder. Left to open a line of its own it
  // printed the same day and meeting twice (seen on the stand, 3 October).
  const meetingOf = (l: DigestLine) => `${l.item.date}|${l.item.kind}`;
  const hasOwnLine = new Set(
    lines
      .filter((l) => l.tone !== 'cancelled' && l.item.type !== 'cleaning')
      .map(meetingOf),
  );
  const byMeeting = new Map<string, (typeof groups)[number]>();
  const cleaningToAttach: DigestLine[] = [];
  for (const l of lines) {
    if (l.item.type === 'cleaning' && hasOwnLine.has(meetingOf(l))) {
      cleaningToAttach.push(l);
      continue;
    }
    const day = shortDay(l.item.date, lang);
    let head: string;
    let tail = '';
    if (l.tone === 'cancelled') {
      const lead = allCancelled ? '' : w.cancelledPrefix;
      head = `${lead}${day}: `;
      tail = ` — ${w.cancelledTail}`;
    } else if (l.item.kind === 'hall') {
      // The weekly cleaning: its own line, at the hour the group chose.
      const it = l.item as ReminderItem;
      const at = it.time ? `, ${it.time.slice(0, 5)}` : '';
      groups.push({
        head: `${day}${whenOf(l)}${at}: ${w.cleaningWeekly}`,
        tail: '',
        lines: [],
      });
      continue;
    } else if (l.item.kind === 'service') {
      // A field-service meeting is a line of its own: its hour and its place
      // are its own, and two of them on one day are two meetings.
      const it = l.item as ReminderItem;
      const at = it.time ? `, ${it.time.slice(0, 5)}` : '';
      const where = it.place?.trim() ? `, ${it.place.trim()}` : '';
      groups.push({
        head: `${day}${whenOf(l)}${at}: ${w.conducting}${where}`,
        tail: '',
        lines: [],
      });
      continue;
    } else if (l.item.kind === 'cart') {
      // A shift at the stand: its own line, with the hour, the place and
      // who stands with him.
      const it = l.item as ReminderItem;
      const at = it.time
        ? `, ${it.time.slice(0, 5)}${it.endTime ? `–${it.endTime.slice(0, 5)}` : ''}`
        : '';
      const people =
        it.with && it.with.length > 0
          ? `, ${w.together(it.with.join(', '))}`
          : '';
      groups.push({
        head: `${day}${whenOf(l)}${at}: ${w.cart(it.equipmentKind, it.place?.trim() ?? '')}${people}`,
        tail: '',
        lines: [],
      });
      continue;
    } else if (l.item.kind === 'co') {
      // A circuit overseer's visit: its own line, worded as the notice that
      // announced it — with whom, where.
      const it = l.item as ReminderItem;
      const at = it.time ? `, ${it.time.slice(0, 5)}` : '';
      const c = it.co ?? {
        side: null,
        withWife: false,
        name: '',
        wife: '',
        note: null,
      };
      const what = whatOf(
        { kind: it.labelKey, side: c.side, withWife: c.withWife },
        { name: c.name, wife: c.wife },
        lang,
      );
      const place = it.place === HALL ? hallWord(lang) : it.place?.trim();
      const where = [place, noteToSay({ kind: it.labelKey, note: c.note })]
        .filter(Boolean)
        .join(' · ');
      groups.push({
        head: `${day}${whenOf(l)}${at}: ${what}${where ? `, ${where}` : ''}`,
        tail: '',
        lines: [],
      });
      continue;
    } else if (l.item.kind === 'away') {
      // A talk in another congregation: its own line too — it is not a
      // meeting of ours, and the hour is the host's.
      const it = l.item as ReminderItem;
      const at = it.time ? `, ${it.time.slice(0, 5)}` : '';
      const what = it.place?.trim() ? w.talkAt(it.place.trim()) : w.talkAway;
      const songs = (it.avoidSongs ?? []).filter((n) => n > 0);
      const avoid =
        songs.length > 0
          ? `; ${w.avoidSongs(songList(songs, lang, w.and))}`
          : '';
      groups.push({
        head: `${day}${whenOf(l)}${at}: ${what}${avoid}`,
        tail: '',
        lines: [],
      });
      continue;
    } else {
      const meeting = MEETING_NAMES[l.item.kind][lang];
      // In a mixed digest the first word about an item is marked as such; in
      // one that is all news the heading already says it.
      const lead = l.tone === 'new' && !allNew ? w.newPrefix : '';
      head = `${lead}${day}${whenOf(l)}, ${meeting}: `;
    }
    let g = byHead.get(head);
    if (!g) {
      g = { head, tail, lines: [] };
      byHead.set(head, g);
      groups.push(g);
    }
    g.lines.push(l);
    if (l.tone !== 'cancelled' && !byMeeting.has(meetingOf(l))) {
      byMeeting.set(meetingOf(l), g);
    }
  }
  for (const l of cleaningToAttach) byMeeting.get(meetingOf(l))?.lines.push(l);

  const orderOf = (l: DigestLine) =>
    (l.item as ReminderItem).order ?? Number.MAX_SAFE_INTEGER;
  const body = groups
    .map((g) => {
      const names = [...g.lines]
        .sort((a, b) => orderOf(a) - orderOf(b))
        .map((l) =>
          l.tone === 'cancelled'
            ? labelOf(l.item, lang)
            : `${labelOf(l.item, lang)}${studyOf(l.item as ReminderItem, lang)}${toReadOf(l.item as ReminderItem, l.daysLeft, lang)}`,
        );
      return `${g.head}${joinParts(names)}${g.tail}`;
    })
    .join('\n');

  // A PAIR HAS TO MEET (9 November 2026): a week before a part done by two —
  // or at the first word of one given later than that, while there are still
  // days to meet in — the reminder asks them to agree on when. Once, however
  // many such parts the evening names; not on the eve, when it is too late.
  const pairToMeet = live.some(
    (l) =>
      l.item.type === 'part' &&
      !!(l.item as ReminderItem).with?.length &&
      (l.daysLeft === 7 ||
        (l.tone === 'new' && l.daysLeft >= 2 && l.daysLeft < 7)),
  );

  return { title, body: pairToMeet ? `${body}\n${w.pair.prepare}` : body };
}
