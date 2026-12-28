import type { TerritoryGeometry } from '../entities/territory.entity';
import { metresToOutline } from './geometry';
import {
  isOf,
  parseAddress,
  registryIndex,
  streetsOf,
  type RegistryAddress,
} from './member-homes';
import { dist, type Pt } from './split';

/**
 * Where the «не посещать» addresses of a territory stand on its map (29
 * December 2026). The territory is known, so unlike a home of the
 * congregation no town is needed — but the mark tells people which door to
 * pass by, and a mark on the wrong house is worse than none: only a house of
 * the official registry with that very street and number, inside this
 * territory. Everything else stays in the list and says so.
 */

/** Two entries this close are one house (a corner, 12 and its back door). */
const SAME_PLACE_M = 30;
/** On the line itself still belongs to the territory. */
const ON_LINE_M = 2;

const MORE = String.raw`(?:\s*(?:,|\+|&|\bund\b|(?<!\p{L})и(?!\p{L}))\s*\d{1,4}\s?[a-z]?)+`;
const SEVERAL = new RegExp(
  String.raw`^(\D*?\p{L}[^\d,;]*?)\s*(\d{1,4}\s?[a-z]?)(${MORE})$`,
  'iu',
);

/**
 * «Musterstr. 12, 14, 16» is three houses — and «Musterstr. 12, 3» may well be
 * house 12, flat 3. So only numbers that go up one side of the street, all
 * odd or all even, are taken for houses; null: not certain which they are.
 * «12/3» and a range («12–16») are never taken apart.
 */
export function doorsOf(address: string): string[] | null {
  const m = SEVERAL.exec(address.normalize('NFC').trim());
  if (!m) return [address];
  const numbers = [m[2], ...(m[3].match(/\d{1,4}\s?[a-z]?/gi) ?? [])];
  const n = numbers.map((x) => parseInt(x, 10));
  const oneSide = n.every(
    (x, i) => i === 0 || (x > n[i - 1] && x % 2 === n[0] % 2),
  );
  return oneSide
    ? numbers.map((x) => `${m[1].trim()} ${x.replace(/\s+/g, '')}`)
    : null;
}

export interface NoCallPlace {
  /** One point a house; empty — not found. */
  at: Pt[];
  /** Some of its houses, or all, are not on the map. */
  missing: boolean;
}

/** One house, or null when it is not certain. */
function doorAt(
  door: string,
  official: string[],
  registry: Map<string, RegistryAddress[]>,
  territory: { locality: string | null; geometry: TerritoryGeometry },
): Pt | null {
  const a = parseAddress(door);
  if (!a) return null;
  // Written with a town that is not this territory's, or that cannot be
  // compared with it: another place.
  if (a.town && !(territory.locality && isOf(territory.locality, a.town))) {
    return null;
  }
  const rows = streetsOf(a, official)
    .flatMap((s) => registry.get(`${s}|${a.number}`) ?? [])
    .filter(
      (r) => metresToOutline([r.lon, r.lat], territory.geometry) <= ON_LINE_M,
    );
  if (!rows.length) return null;
  const points = rows.map((r): Pt => [r.lon, r.lat]);
  return points.every((p) => dist(p, points[0]) <= SAME_PLACE_M)
    ? points[0]
    : null;
}

export function placesOf(
  addresses: string[],
  /** The registry round the territory. */
  rows: RegistryAddress[],
  /**
   * Every street of the registry, not only those round here: «Berl. Str.»
   * is certain only when no other street of the map may be meant.
   */
  official: string[],
  territory: { locality: string | null; geometry: TerritoryGeometry },
): NoCallPlace[] {
  const registry = registryIndex(rows);
  return addresses.map((address) => {
    const doors = (doorsOf(address) ?? ['']).map((d) =>
      doorAt(d, official, registry, territory),
    );
    return {
      at: doors.filter((p): p is Pt => !!p),
      missing: doors.some((p) => !p),
    };
  });
}
