/**
 * The Memorial programme, in the order it happens.
 *
 * Nine lines, and the order is not decoration: the two prayers fall INSIDE the
 * talk — one before the bread, one before the wine — and the announcements
 * come after it. A sheet that lists them in any other order describes a
 * different evening.
 *
 * The defaults below are used ONCE, for a congregation's first Memorial. Every
 * one after that is filled from the previous year instead — theme, songs,
 * labels and all — so when the theme changes, it is typed once and carries
 * forward on its own. Neither the theme nor the song numbers should ever need
 * a release to change, which is why they live here only as a starting point
 * and never as a rule.
 */

export const MEMORIAL_SECTION = {
  PROGRAMME: 'programme',
  EMBLEMS: 'emblems',
  DUTY: 'duty',
} as const;

export type MemorialSection =
  (typeof MEMORIAL_SECTION)[keyof typeof MEMORIAL_SECTION];

/** The fixed parts, by the key the app uses to know what a line is. */
export const MEMORIAL_PART = {
  CHAIRMAN: 'chairman',
  SONG_OPENING: 'song_opening',
  PRAYER_OPENING: 'prayer_opening',
  TALK: 'talk',
  PRAYER_BREAD: 'prayer_bread',
  PRAYER_WINE: 'prayer_wine',
  ANNOUNCEMENTS: 'announcements',
  SONG_CLOSING: 'song_closing',
  PRAYER_CLOSING: 'prayer_closing',
} as const;

export type MemorialPart = (typeof MEMORIAL_PART)[keyof typeof MEMORIAL_PART];

export interface MemorialTemplateLine {
  partKey: MemorialPart;
  /** Fallback label, in case the caller supplies no translation. */
  label: string;
  songNumber?: number;
}

/**
 * The starting sheet: order, parts and the songs a congregation begins from.
 *
 * Songs 20 and 18 are what this congregation has used; they are a suggestion
 * the first time and are then carried from last year like everything else.
 */
export const MEMORIAL_TEMPLATE: MemorialTemplateLine[] = [
  { partKey: MEMORIAL_PART.CHAIRMAN, label: 'Председатель' },
  { partKey: MEMORIAL_PART.SONG_OPENING, label: 'Песня', songNumber: 20 },
  { partKey: MEMORIAL_PART.PRAYER_OPENING, label: 'Вступительная молитва' },
  { partKey: MEMORIAL_PART.TALK, label: 'Докладчик' },
  { partKey: MEMORIAL_PART.PRAYER_BREAD, label: 'Молитва за хлеб' },
  { partKey: MEMORIAL_PART.PRAYER_WINE, label: 'Молитва за вино' },
  { partKey: MEMORIAL_PART.ANNOUNCEMENTS, label: 'Объявления' },
  { partKey: MEMORIAL_PART.SONG_CLOSING, label: 'Песня', songNumber: 18 },
  { partKey: MEMORIAL_PART.PRAYER_CLOSING, label: 'Заключительная молитва' },
];

/**
 * The places brothers stand to pass the emblems, and the duties of the
 * evening — a STARTING POINT, used once and never again.
 *
 * Neither list is a rule. Lionel put it plainly: how many brothers, what the
 * place is called and how many places there are «может быть всегда разной» —
 * the Memorial may be held in a rented room whose layout nobody here knows.
 * So these are the names one congregation uses, offered the first time so that
 * nobody starts from a blank sheet, and carried from last year ever after.
 * Rename them, delete them, add your own: the code will not look again.
 *
 * The counts come from a real sheet: two brothers to a row, three at the
 * parking. A place with several people is several LINES with the same label,
 * not one line holding a list — that is how the microphones already work, and
 * it means replacing one of the three is ordinary work on a line rather than
 * editing inside a field.
 */
export interface MemorialPlaceLine {
  label: string;
  /** How many brothers stand there. */
  count: number;
  note?: string;
}

export const MEMORIAL_EMBLEM_TEMPLATE: MemorialPlaceLine[] = [
  { label: 'Левый ряд', count: 2 },
  { label: 'Средний ряд', count: 2 },
  { label: 'Правый ряд', count: 2 },
  { label: 'Маленький зал', count: 2 },
];

export const MEMORIAL_DUTY_TEMPLATE: MemorialPlaceLine[] = [
  { label: 'Главный зал', count: 1 },
  { label: 'Фойе', count: 1 },
  { label: 'Микрофон', count: 1 },
  { label: 'Аппаратура', count: 1 },
  { label: 'Zoom', count: 1 },
  { label: 'Стоянка', count: 3, note: 'Светоотражающие жилетки' },
];

/** Which parts carry a song rather than a person. */
export const MEMORIAL_SONG_PARTS: MemorialPart[] = [
  MEMORIAL_PART.SONG_OPENING,
  MEMORIAL_PART.SONG_CLOSING,
];

/**
 * The talk's theme, as the yearly letter gives it.
 *
 * A starting value, nothing more: it changes when the letter changes, and it
 * is carried from last year's Memorial rather than read from here.
 */
export const MEMORIAL_DEFAULT_THEME =
  'Цените всё, что Бог и Христос сделали для вас!';

/**
 * A special meeting of a visit (special-events R-12, 10 December 2026): the
 * first sheet. Most often a 45-minute talk, but «it varies» (Lionel) — every
 * line can be renamed, removed or added, and every length changed; the hours
 * follow from the lengths. The interpreter's line is there only when the talk
 * is interpreted.
 */
export const SPECIAL_PART = {
  CHAIRMAN: 'chairman',
  SONG_OPENING: 'song_opening',
  PRAYER_OPENING: 'prayer_opening',
  TALK: 'talk',
  INTERPRETER: 'interpreter',
  ANNOUNCEMENTS: 'announcements',
  SONG_CLOSING: 'song_closing',
  PRAYER_CLOSING: 'prayer_closing',
} as const;

export const SPECIAL_SONG_PARTS: string[] = [
  SPECIAL_PART.SONG_OPENING,
  SPECIAL_PART.SONG_CLOSING,
];

export interface SpecialTemplateLine {
  partKey: string;
  label: { ru: string; en: string; de: string };
  minutes: number | null;
}

export const SPECIAL_TEMPLATE: SpecialTemplateLine[] = [
  {
    partKey: SPECIAL_PART.CHAIRMAN,
    label: { ru: 'Председатель', en: 'Chairman', de: 'Vorsitzender' },
    minutes: null,
  },
  {
    partKey: SPECIAL_PART.SONG_OPENING,
    // Named apart: two lines «Песня» read as one on the printed sheet.
    label: { ru: 'Вступительная песня', en: 'Opening song', de: 'Anfangslied' },
    minutes: 4,
  },
  {
    partKey: SPECIAL_PART.PRAYER_OPENING,
    label: {
      ru: 'Вступительная молитва',
      en: 'Opening prayer',
      de: 'Eröffnungsgebet',
    },
    minutes: 1,
  },
  {
    partKey: SPECIAL_PART.TALK,
    label: { ru: 'Доклад', en: 'Talk', de: 'Vortrag' },
    minutes: 45,
  },
  {
    partKey: SPECIAL_PART.INTERPRETER,
    label: { ru: 'Переводчик', en: 'Interpreter', de: 'Dolmetscher' },
    minutes: null,
  },
  {
    partKey: SPECIAL_PART.ANNOUNCEMENTS,
    label: { ru: 'Объявления', en: 'Announcements', de: 'Bekanntmachungen' },
    minutes: 3,
  },
  {
    partKey: SPECIAL_PART.SONG_CLOSING,
    label: {
      ru: 'Заключительная песня',
      en: 'Closing song',
      de: 'Schlusslied',
    },
    minutes: 4,
  },
  {
    partKey: SPECIAL_PART.PRAYER_CLOSING,
    label: {
      ru: 'Заключительная молитва',
      en: 'Concluding prayer',
      de: 'Schlussgebet',
    },
    minutes: 1,
  },
];

/**
 * The minutes a special meeting's programme takes — the lines that are timed
 * and not running alongside another (the interpreter stands beside the
 * speaker; the chairman leads the whole). The app shows the end from it.
 */
export function programmeMinutes(
  lines: { partKey: string | null; durationMinutes: number | null }[],
): number {
  return lines
    .filter(
      (l) =>
        l.partKey !== SPECIAL_PART.INTERPRETER &&
        l.partKey !== SPECIAL_PART.CHAIRMAN,
    )
    .reduce((sum, l) => sum + (l.durationMinutes ?? 0), 0);
}
