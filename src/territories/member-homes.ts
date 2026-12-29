import { metresToOutline } from './geometry';
import type { TerritoryGeometry } from '../entities/territory.entity';
import { dist, type Pt } from './split';

/**
 * Where a person's written address stands on the congregation's map
 * (25 December 2026). The official registry (`map_addresses`) gives street,
 * number and point but NO town, and one street name stands in several towns:
 * «Hauptstr. 5» of a far town must never land on ours.
 *
 * So the rule is certainty, and everything else is «not found»:
 *  - the whole address is understood; one word left over and it is not;
 *  - it names a town, and its postcode is of that town's region;
 *  - the house stands in (or at the very edge of) a territory of that town;
 *  - street and number are spelled as in the registry, and lead to one place.
 */

/** Two entries this close are one house (12, 12a, a corner house). */
const SAME_PLACE_M = 150;
/** Outside every territory (a street of shops): this near to the town's own. */
export const EDGE_M = 300;

export interface ParsedAddress {
  street: string;
  /** The street as it stands on the card, for its shortened words. */
  written: string;
  /** The registry's own keys it may mean (`streetsOf`); not set — the key itself. */
  streets?: string[];
  number: string;
  /** Null: a street and a number, but no town written. */
  town: string | null;
  code: string | null;
}

/**
 * Why a home is not on the map, for whoever can put the card right:
 * `address` — not understood; `town` — no town written; `house` — the
 * registry has no such street and number; `place` — there is one, but in no
 * territory of that town (or in two places, or the postcode is another's).
 */
export type NotPlaced = 'address' | 'town' | 'house' | 'place';

export interface RegistryAddress {
  lon: number;
  lat: number;
  number: string;
  street: string;
}

export interface TownOutline {
  /** «Hamm - Heessen», «Ahlen». */
  label: string;
  geometry: TerritoryGeometry;
}

/** ä and ae are one spelling, ä and a are not: Buchenweg is not Büchenweg. */
const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFC')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss');

/** «Haupt-Str.», «Hauptstraße», «Hauptstrasse» — one key; digits stay in it. */
export const streetName = (s: string) =>
  plain(s)
    .replace(/str(?:\.|(?=\s|$))/g, 'strasse')
    .replace(/[^\p{L}\d]/gu, '');

const houseNumber = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** «Hamm (Westf.)» → «hamm»; «Hamm - Heessen» → «hamm-heessen». */
const townName = (s: string) =>
  plain(s)
    .replace(/\s*\(?\s*westf(?:\.|alen)?\s*\)?\s*$/, '')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

const CODE = String.raw`(?:DE?\s?-\s?)?(\d{5})`;
const TOWN = String.raw`(\p{L}[\p{L}\s.()-]*)`;
// The number whole: «59071» is no house 9071 of a street «… 5».
const STREET = String.raw`(\p{L}.*?)(?<!\d)\s*(\d{1,4}(?:\s?[a-z])?)`;
const forms = {
  codeTown: new RegExp(`^${CODE}\\s+${TOWN}$`, 'iu'),
  /** «Hamm 59071», and «Hamm 59071 Musterweg 6»: the code parts them. */
  townCode: new RegExp(`^${TOWN}\\s+${CODE}$`, 'iu'),
  townCodeStreet: new RegExp(`^${TOWN}\\s+${CODE}\\s+${STREET}$`, 'iu'),
  code: new RegExp(`^${CODE}$`, 'iu'),
  street: new RegExp(`^${STREET}$`, 'iu'),
  streetCodeTown: new RegExp(`^${STREET}\\s+${CODE}\\s+${TOWN}$`, 'iu'),
  streetTown: new RegExp(`^${STREET}\\s+${TOWN}$`, 'iu'),
  town: new RegExp(`^${TOWN}$`, 'iu'),
  /** Says which door, not which house. */
  door: /^(?:(?:\d{1,2}\.\s?)?(?:og|eg|dg|ug|etage|stock)|(?:whg|wohnung|app|apartment)\.?\s?\d+|hinterhaus|deutschland|germany)$/i,
};

/**
 * A letter after a house number typed on the Russian keyboard: «27А» looks
 * like «27A» and is not (R-78, 27 December 2026). Only those that look alike.
 */
const LOOKALIKE: Record<string, string> = {
  А: 'A',
  а: 'a',
  В: 'B',
  С: 'C',
  с: 'c',
  Е: 'E',
  е: 'e',
  Н: 'H',
  К: 'K',
  к: 'k',
  М: 'M',
  Т: 'T',
};

/** «Musterstr. 5a, 59227 Ahlen», «59071 Hamm, Musterweg 6», «Musterstr. 5 Hamm». */
export function parseAddress(raw: string): ParsedAddress | null {
  const split = raw
    .normalize('NFC')
    .replace(
      /(\d\s?)([АаВСсЕеНКкМТ])(?![\p{L}\d])/gu,
      (_, n: string, l: string) => n + LOOKALIKE[l],
    )
    .split(/[,;\n]|\s\/\s/)
    .map((p) =>
      p
        .replace(/\s+/g, ' ')
        .replace(/\bnr\.?\s*(?=\d)/i, '')
        .trim(),
    )
    .filter(Boolean);
  // «Musterstraße, 141, …»: a number of its own belongs to the street before it.
  const pieces: string[] = [];
  for (const p of split) {
    const before = pieces[pieces.length - 1];
    if (/^\d{1,4}\s?[a-z]?$/i.test(p) && before && !/\d/.test(before)) {
      pieces[pieces.length - 1] = `${before} ${p}`;
    } else pieces.push(p);
  }
  const streets: [string, string][] = [];
  const towns: string[] = [];
  const codes: string[] = [];
  for (const p of pieces) {
    let m: RegExpExecArray | null;
    if (forms.door.test(p)) continue;
    if ((m = forms.codeTown.exec(p))) {
      codes.push(m[1]);
      towns.push(m[2]);
    } else if ((m = forms.townCode.exec(p))) {
      towns.push(m[1]);
      codes.push(m[2]);
    } else if ((m = forms.townCodeStreet.exec(p))) {
      towns.push(m[1]);
      codes.push(m[2]);
      streets.push([m[3], m[4]]);
    } else if ((m = forms.code.exec(p))) {
      codes.push(m[1]);
    } else if ((m = forms.streetCodeTown.exec(p))) {
      streets.push([m[1], m[2]]);
      codes.push(m[3]);
      towns.push(m[4]);
    } else if ((m = forms.street.exec(p))) {
      streets.push([m[1], m[2]]);
    } else if ((m = forms.streetTown.exec(p))) {
      streets.push([m[1], m[2]]);
      towns.push(m[3]);
    } else if ((m = forms.town.exec(p))) {
      towns.push(m[1]);
    } else return null;
  }
  if (streets.length !== 1 || towns.length > 1 || codes.length > 1) return null;
  const [street, number] = streets[0];
  return {
    street: streetName(street),
    written: street,
    number: houseNumber(number),
    town: towns.length ? townName(towns[0]) : null,
    code: codes[0] ?? null,
  };
}

/** Is the territory of that town: «Hamm», «Hamm-Heessen» and «Heessen» are all «Hamm - Heessen». */
export function isOf(label: string, town: string): boolean {
  const parts = label.split(/\s+-\s+/).map(townName);
  return (
    parts.includes(town) ||
    // «Hamm-Süd» is a part of Hamm; «Hamm Sieg» is another town.
    town.startsWith(`${parts[0]}-`)
  );
}

/** The registry by street and number, for a list of addresses. */
export function registryIndex(
  rows: RegistryAddress[],
): Map<string, RegistryAddress[]> {
  const out = new Map<string, RegistryAddress[]>();
  for (const r of rows) {
    const key = `${streetName(r.street)}|${houseNumber(r.number)}`;
    const list = out.get(key);
    if (list) list.push(r);
    else out.set(key, [r]);
  }
  return out;
}

/** Written as a town of ours is. */
export const isOurTown = (town: string, outlines: TownOutline[]) =>
  outlines.some((o) => isOf(o.label, town));

/** A town of ours, or a slip of the pen away from one. */
const anyOf = (outlines: TownOutline[], town: string) =>
  outlines.some((o) => {
    if (isOf(o.label, town)) return true;
    const name = townName(o.label.split(/\s+-\s+/)[0]);
    return apart(town, name, allowedTown(name)) <= allowedTown(name);
  });

/**
 * Addresses whose postcode is not of the region the others of the same town
 * have («57577 Hamm» among «59…»): another town of that name.
 */
export function strangers(addresses: ParsedAddress[]): Set<ParsedAddress> {
  const byTown = new Map<string, Map<string, ParsedAddress[]>>();
  for (const a of addresses) {
    if (!a.code || !a.town) continue;
    const town = a.town.split('-')[0];
    const regions = byTown.get(town) ?? new Map<string, ParsedAddress[]>();
    byTown.set(town, regions);
    const region = a.code.slice(0, 2);
    regions.set(region, [...(regions.get(region) ?? []), a]);
  }
  const out = new Set<ParsedAddress>();
  for (const regions of byTown.values()) {
    const all = [...regions.values()].reduce((n, l) => n + l.length, 0);
    for (const list of regions.values()) {
      if (list.length * 2 <= all) list.forEach((a) => out.add(a));
    }
  }
  return out;
}

/** People enough for what they have in common to tell of none of them. */
const MANY = 5;

/**
 * The postcode region («59») of a town, by most of the addresses in it — for
 * the check anybody may ask, so only from many: what one card says must not
 * change the answer to somebody else.
 */
export function regionOf(
  /** Left out: of the congregation's addresses altogether. */
  town: string | null | undefined,
  addresses: ParsedAddress[],
): string | null {
  const count = new Map<string, number>();
  let all = 0;
  for (const a of addresses) {
    if (!a.code || town === null) continue;
    if (town && a.town?.split('-')[0] !== town.split('-')[0]) continue;
    all++;
    const region = a.code.slice(0, 2);
    count.set(region, (count.get(region) ?? 0) + 1);
  }
  const most = [...count].sort((a, b) => b[1] - a[1])[0];
  return most && most[1] >= MANY && most[1] * 2 > all ? most[0] : null;
}

export function locate(
  address: ParsedAddress,
  registry: Map<string, RegistryAddress[]>,
  outlines: TownOutline[],
): Pt | NotPlaced {
  const town = address.town;
  if (!town) return 'town';
  const known = (address.streets ?? [address.street]).flatMap(
    (s) => registry.get(`${s}|${address.number}`) ?? [],
  );
  // In a town of ours a house that is not there is a slip; in any other it is
  // only somewhere else.
  if (!known.length) return anyOf(outlines, town) ? 'house' : 'place';
  const ours = known.filter((r) => {
    const p: Pt = [r.lon, r.lat];
    const near = outlines.map((o) => ({
      of: isOf(o.label, town),
      m: metresToOutline(p, o.geometry),
    }));
    const least = Math.min(...near.map((n) => n.m));
    return (
      least <= EDGE_M && near.filter((n) => n.m === least).every((n) => n.of)
    );
  });
  if (!ours.length) return 'place';
  // A shortened street that may be two of them is neither.
  if (new Set(ours.map((r) => streetName(r.street))).size > 1) return 'house';
  const own = ours.map((r): Pt => [r.lon, r.lat]);
  return own.every((p) => dist(p, own[0]) <= SAME_PLACE_M) ? own[0] : 'place';
}

const KIND = /(?:strasse|weg|platz|ring|allee|gasse|hof|damm|ufer)$/;

/** «Auf d. Berg» → auf, d., berg: the words, a dot kept where one is shortened. */
const streetWords = (s: string) =>
  plain(s)
    .replace(/str(?:\.|(?=\s|$))/g, 'strasse')
    .split(/[\s-]+/)
    .filter(Boolean);

/**
 * Do the words, run together, spell this key — anything standing where a dot
 * is? By searching on from place to place, not by a regular expression: ten
 * lone dots made one of those think for a second.
 */
export function mayBe(words: string[], key: string): boolean {
  // What stands between the dots, in one piece.
  const parts = [''];
  for (const w of words) {
    parts[parts.length - 1] += w.replace(/\./g, '');
    if (w.endsWith('.')) parts.push('');
  }
  const last = parts.pop()!;
  if (!parts.length) return key === last;
  if (!key.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (const part of parts.slice(1)) {
    const found = key.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return key.length - last.length >= at && key.endsWith(last);
}

/** The small words of street names; one letter is enough to know them by. */
const SMALL =
  /^(?:am|an|auf|aus|bei|beim|dem|den|der|des|die|im|in|vom|von|vor|zu|zum|zur)$/;

/**
 * Which of the registry's streets a written one means: the same key, or — if
 * a word is shortened with a dot («Auf d. Berg») — the one that says the same
 * word for word. None when another could be meant as well, whichever has a
 * house of that number, or when the word that tells the street has not even
 * three letters («Im H.», «Am Alten H.»).
 */
export function streetsOf(
  address: ParsedAddress,
  official: string[],
): string[] {
  const own = [address.street];
  const words = streetWords(address.written)
    // «Bergweg.» is whole, and a dot by itself is nothing.
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
    .map((w, n, all) =>
      n === all.length - 1 && KIND.test(w.slice(0, -1))
        ? w.replace(/\.$/, '')
        : w,
    );
  if (!words.some((w) => w.endsWith('.'))) return own;
  const exact = official.filter((s) => streetName(s) === address.street);
  // «Dr.-Muster-Straße» is spelled with its dot.
  const dots = words.filter((w) => w.endsWith('.'));
  if (exact.some((s) => dots.every((w) => streetWords(s).includes(w)))) {
    return own;
  }
  // However the words are run together: «Ham. Str.» may be Hammonstraße too.
  const may = new Set(official.map(streetName).filter((k) => mayBe(words, k)));
  if (may.size > 1) return [];
  if (exact.length) return own;
  const telling = (words.filter((w) => !KIND.test(w)).at(-1) ?? '').replace(
    /\./g,
    '',
  ).length;
  if (telling < 3) return own;
  const same = official.filter((s) => {
    const o = streetWords(s);
    return (
      o.length === words.length &&
      words.every((w, n) =>
        w.endsWith('.')
          ? o[n].startsWith(w.slice(0, -1)) &&
            // «A. Schweitzer» is a name, «N. Markt» may be any market.
            (w.length > 2 || SMALL.test(o[n]) || telling >= 7)
          : o[n] === w,
      )
    );
  });
  const keys = [...new Set(same.map(streetName))];
  return keys.length === 1 ? keys : own;
}

/** «Мюллер» and «Мюллера», «Лесной» and «Лесная», «Ковальский» and «Ковальская». */
export const surnameStem = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFC')
    .replace(/ё/g, 'е')
    .replace(/[\s-]+/g, '-')
    .replace(/(?<=..)(?:ий|ый|ой|ая|яя|а|я)$/u, '');

/** How many letters to change, add, drop or swap; stops counting past `most`. */
function apart(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let above: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        next[j] = Math.min(next[j], above[j - 2] + 1);
      }
    }
    if (Math.min(...next, ...row) > most) return most + 1;
    above = row;
    row = next;
  }
  return row[b.length];
}

const allowed = (s: string) => (s.length >= 10 ? 2 : s.length >= 5 ? 1 : 0);
/** A slip in a town's name: one, or two in a long one; Hagen is not Ahlen. */
const allowedTown = (s: string) => (s.length >= 8 ? 2 : 1);

/**
 * Streets a mistyped one may mean, the likeliest first: the word «Straße»
 * left out, another kind of street, a letter or two off. For a question to
 * the person — never for the map.
 */
export function likelyStreets(
  address: ParsedAddress,
  official: string[],
): string[] {
  const exact = streetsOf(address, official);
  const key = address.street;
  const stem = key.replace(KIND, '');
  const scored: { street: string; off: number }[] = [];
  for (const street of official) {
    const k = streetName(street);
    let off = 9;
    if (exact.includes(k)) off = 0;
    else if (k !== key && k.replace(KIND, '') === key) off = 1;
    else {
      const n = apart(key, k, allowed(key));
      if (n <= allowed(key)) off = n;
      else if (stem.length >= 5 && k.replace(KIND, '') === stem) off = 3;
    }
    if (off < 9) scored.push({ street, off });
  }
  return scored
    .sort((a, b) => a.off - b.off)
    .slice(0, 12)
    .map((s) => s.street);
}

/**
 * What to ask back when an address is not found: official houses with that
 * number, in the town written — or, if none is written or it is a letter or
 * two off, in ours. A town that is not ours at all gets no question: people
 * do live elsewhere, and theirs is not a mistake.
 */
export function suggestAddresses(
  address: ParsedAddress,
  /** By likelihood of the street (`likelyStreets`). */
  rows: RegistryAddress[],
  outlines: TownOutline[],
): string[] {
  const placed = rows.flatMap((r) => {
    let least = Infinity;
    let label = '';
    for (const o of outlines) {
      const m = metresToOutline([r.lon, r.lat], o.geometry);
      if (m < least) {
        least = m;
        label = o.label;
      }
    }
    return least <= EDGE_M
      ? [{ r, label, town: label.split(/\s+-\s+/)[0] }]
      : [];
  });
  const { town } = address;
  const known = !!town && outlines.some((o) => isOf(o.label, town));
  let fits = placed;
  if (town && known) {
    const own = placed.filter((p) => isOf(p.label, town));
    if (own.length) fits = own;
  } else if (town) {
    fits = placed.filter((p) => {
      const name = townName(p.town);
      return apart(town, name, allowedTown(name)) <= allowedTown(name);
    });
  }
  // Only what is found when taken; the same house once, however its letter
  // is written.
  const registry = registryIndex(rows);
  const out = new Map<string, { text: string; exact: boolean }>();
  const written = address.streets ?? [address.street];
  for (const p of fits) {
    const number = p.r.number.replace(/\s+/g, '');
    const code =
      address.code && town && isOf(p.label, town) ? `${address.code} ` : '';
    const text = `${p.r.street} ${number}, ${code}${p.town}`;
    const again = parseAddress(text);
    if (again && typeof locate(again, registry, outlines) !== 'string') {
      const street = streetName(p.r.street);
      const key = `${street}|${number.toLowerCase()}|${p.town}`;
      if (!out.has(key)) {
        out.set(key, { text, exact: written.includes(street) });
      }
    }
  }
  // Where the street as written has such a house, one that only sounds like
  // it is no question.
  const all = [...out.values()];
  const exact = all.filter((s) => s.exact);
  return (exact.length ? exact : all).slice(0, 3).map((s) => s.text);
}
