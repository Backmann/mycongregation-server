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

/** «Musterstr. 5a, 59227 Ahlen», «59071 Hamm, Musterweg 6», «Musterstr. 5 Hamm». */
export function parseAddress(raw: string): ParsedAddress | null {
  const pieces = raw
    .normalize('NFC')
    .split(/[,;\n]|\s\/\s/)
    .map((p) =>
      p
        .replace(/\s+/g, ' ')
        .replace(/\bnr\.?\s*(?=\d)/i, '')
        .trim(),
    )
    .filter(Boolean);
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
    number: houseNumber(number),
    town: towns.length ? townName(towns[0]) : null,
    code: codes[0] ?? null,
  };
}

/** Is the territory of that town: «Hamm», «Hamm-Heessen» and «Heessen» are all «Hamm - Heessen». */
function isOf(label: string, town: string): boolean {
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

export function locate(
  address: ParsedAddress,
  registry: Map<string, RegistryAddress[]>,
  outlines: TownOutline[],
): Pt | NotPlaced {
  const town = address.town;
  if (!town) return 'town';
  const known = registry.get(`${address.street}|${address.number}`) ?? [];
  if (!known.length) return 'house';
  const own = known
    .map((r): Pt => [r.lon, r.lat])
    .filter((p) => {
      const near = outlines.map((o) => ({
        of: isOf(o.label, town),
        m: metresToOutline(p, o.geometry),
      }));
      const least = Math.min(...near.map((n) => n.m));
      return (
        least <= EDGE_M && near.filter((n) => n.m === least).every((n) => n.of)
      );
    });
  if (!own.length) return 'place';
  return own.every((p) => dist(p, own[0]) <= SAME_PLACE_M) ? own[0] : 'place';
}
