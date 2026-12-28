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
const SAME_PLACE_M = 150;
/** On the line itself still belongs to the territory. */
const ON_LINE_M = 2;

const MORE = String.raw`(?:\s*(?:,|\/|\+|&|\bund\b|\bи\b)\s*\d{1,4}\s?[a-z]?)+`;
const SEVERAL = new RegExp(
  String.raw`^(\D*?\p{L}[^\d,;]*?)\s*(\d{1,4}\s?[a-z]?)(${MORE})$`,
  'iu',
);

/**
 * «Musterstr. 12, 14, 16» is three houses. A range («12–16») is not taken
 * apart: whether it means the even ones only is anybody's guess.
 */
export function doorsOf(address: string): string[] {
  const m = SEVERAL.exec(address.normalize('NFC').trim());
  if (!m) return [address];
  const numbers = [m[2], ...(m[3].match(/\d{1,4}\s?[a-z]?/gi) ?? [])];
  return numbers.map((n) => `${m[1].trim()} ${n.replace(/\s+/g, '')}`);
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
  // Written with a town that is not this territory's: another place.
  if (a.town && territory.locality && !isOf(territory.locality, a.town)) {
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
  territory: { locality: string | null; geometry: TerritoryGeometry },
): NoCallPlace[] {
  const official = [...new Set(rows.map((r) => r.street))];
  const registry = registryIndex(rows);
  return addresses.map((address) => {
    const doors = doorsOf(address).map((d) =>
      doorAt(d, official, registry, territory),
    );
    return {
      at: doors.filter((p): p is Pt => !!p),
      missing: doors.some((p) => !p),
    };
  });
}
