import { metresToOutline } from './geometry';
import type { TerritoryGeometry } from '../entities/territory.entity';
import { addressNumber, dist, streetKey, type Pt } from './split';

/**
 * Where a person's written address stands on the congregation's map
 * (25 December 2026). The official registry (`map_addresses`) gives street,
 * number and point but NO town, and one street name stands in several towns:
 * «Hauptstr. 5» of a far town must never land on ours. So a point is taken
 * only when its town is confirmed by the territories around it, or when the
 * address names no town and the registry knows it in one place alone.
 * Rather no point than a wrong one.
 */

/** Two entries this close are one house (12, 12a, a corner house). */
const SAME_PLACE_M = 150;
/** A place of the town: a village of it may bear its own territory name. */
const NEAR_TOWN_M = 6000;

export interface ParsedAddress {
  street: string;
  number: string;
  /** The first word of the town, compared; null when not written. */
  town: string | null;
}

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

const word = (s: string) =>
  streetKey(s.trim().split(/[\s,/]+|-/)[0] ?? '') || null;

/** «Musterstr. 5a, 59227 Ahlen», «59071 Hamm, Musterweg 6», «Musterstr. 5 Hamm». */
export function parseAddress(raw: string): ParsedAddress | null {
  let text = raw.replace(/\s+/g, ' ').trim();
  let town: string | null = null;
  const withCode = /(?:\bD-?)?\b\d{5}\b\s*([^\d,;]*)/i.exec(text);
  if (withCode) {
    town = word(withCode[1]);
    text = `${text.slice(0, withCode.index)},${text.slice(withCode.index + withCode[0].length)}`;
  }
  const pieces = text
    .split(/[,;\n]/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const [i, piece] of pieces.entries()) {
    // Street, number, and perhaps a letter, a range, a flat or the town after.
    const m = /^(\D*?\p{L}[^\d]*?)\s*(\d+\s?[a-z]?)(?![\p{L}\d])(.*)$/iu.exec(
      piece,
    );
    if (!m) continue;
    const number = addressNumber(`x ${m[2]}`);
    const street = streetKey(m[1]);
    if (!number || !street) continue;
    if (!town) {
      const rest = /^[\s-]*(\p{L}{3,})/u.exec(m[3])?.[1];
      const next = pieces.slice(i + 1).find((p) => /^\p{L}{3,}/u.test(p));
      town = word(rest ?? next ?? '');
    }
    return { street, number, town };
  }
  return null;
}

/** The registry by street and number, for a list of addresses. */
export function registryIndex(
  rows: RegistryAddress[],
): Map<string, RegistryAddress[]> {
  const out = new Map<string, RegistryAddress[]>();
  for (const r of rows) {
    const key = `${streetKey(r.street)}|${r.number.replace(/\s+/g, '').toLowerCase()}`;
    const list = out.get(key);
    if (list) list.push(r);
    else out.set(key, [r]);
  }
  return out;
}

/** All of them within one place? Then that place. */
function onePlace(points: Pt[]): Pt | null {
  if (!points.length) return null;
  return points.every((p) => dist(p, points[0]) <= SAME_PLACE_M)
    ? points[0]
    : null;
}

export function locate(
  address: ParsedAddress,
  registry: Map<string, RegistryAddress[]>,
  outlines: TownOutline[],
): Pt | null {
  const points = (
    registry.get(`${address.street}|${address.number}`) ?? []
  ).map((r): Pt => [r.lon, r.lat]);
  if (!points.length) return null;
  if (!address.town) return onePlace(points);
  const ofTown = outlines.filter((o) => word(o.label) === address.town);
  // First: the territory round (or nearest to) the point is that town's own.
  const own = points.filter((p) => {
    let best = Infinity;
    let label: string | null = null;
    for (const o of outlines) {
      const m = metresToOutline(p, o.geometry);
      if (m < best) {
        best = m;
        label = word(o.label);
      }
      if (best === 0) break;
    }
    return label === address.town && best <= NEAR_TOWN_M;
  });
  if (own.length) return onePlace(own);
  // Then: near that town, and in one place only.
  return onePlace(
    points.filter((p) =>
      ofTown.some((o) => metresToOutline(p, o.geometry) <= NEAR_TOWN_M),
    ),
  );
}
