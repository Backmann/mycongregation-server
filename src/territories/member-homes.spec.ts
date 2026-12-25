import { locate, parseAddress, registryIndex, strangers } from './member-homes';
import type { TerritoryGeometry } from '../entities/territory.entity';

const square = (lon: number, lat: number, size = 0.02): TerritoryGeometry => ({
  type: 'Polygon',
  coordinates: [
    [
      [lon, lat],
      [lon + size, lat],
      [lon + size, lat + size],
      [lon, lat + size],
      [lon, lat],
    ],
  ],
});
const outlines = [
  { label: 'Nordheim - Mitte', geometry: square(7.8, 51.7) },
  { label: 'Südstadt', geometry: square(7.8, 51.5) },
  { label: 'Dorf', geometry: square(7.83, 51.5) },
  { label: 'Bad Nord', geometry: square(7.9, 51.7) },
];
const at = (street: string, number: string, lon: number, lat: number) => ({
  street,
  number,
  lon,
  lat,
});

describe('parseAddress', () => {
  it.each([
    ['Musterstr. 5a, 59000 Nordheim', 'musterstrasse', '5a', 'nordheim'],
    ['Musterstraße 5 A 59000 Nordheim', 'musterstrasse', '5a', 'nordheim'],
    ['59000 Nordheim, Am Weg 6', 'amweg', '6', 'nordheim'],
    ['D-59000 Nordheim (Westf.), Am Weg Nr. 6', 'amweg', '6', 'nordheim'],
    ['Am Weg 6\n59000\nNordheim', 'amweg', '6', 'nordheim'],
    ['Am Weg 12 Südstadt', 'amweg', '12', 'suedstadt'],
    ['Am Weg 12, 2. OG, Südstadt', 'amweg', '12', 'suedstadt'],
    ['Am Weg 12, Nordheim 59000', 'amweg', '12', 'nordheim'],
    ['Nordheim 59000 Am Weg 12', 'amweg', '12', 'nordheim'],
    ['59000 Nordheim / Am Weg 12', 'amweg', '12', 'nordheim'],
    ['Am Weg 12', 'amweg', '12', null],
    ['Straße des 17. Juni 5, Dorf', 'strassedes17juni', '5', 'dorf'],
  ])('%s', (raw, street, number, town) => {
    expect(parseAddress(raw)).toMatchObject({ street, number, town });
  });

  it('gives nothing unless a street and a number are there, and nothing else is left over', () => {
    for (const raw of [
      '',
      'Nordheim',
      '59000 Nordheim',
      'Am Weg',
      '12',
      'Weg 59000',
      'Am Weg 12, 59000 Nordheim, 44000 Weitweg',
    ]) {
      expect([raw, parseAddress(raw)]).toEqual([raw, null]);
    }
  });
});

describe('locate', () => {
  const registry = registryIndex([
    at('Hauptstraße', '5', 7.81, 51.71),
    at('Hauptstraße', '5', 7.81, 51.51),
    at('Einzige Str.', '7', 7.81, 51.71),
    at('Dorfweg', '1', 7.84, 51.51),
    at('Randweg', '3', 7.81, 51.7215),
    at('Feldweg', '3', 7.81, 51.76),
    at('Kurweg', '2', 7.91, 51.71),
    at('Büchenweg', '9', 7.81, 51.71),
    at('Straße des 17. Juni', '5', 7.81, 51.71),
    at('Straße des', '17', 7.812, 51.712),
    at('Lange Str.', '5c', 7.81, 51.71),
    at('Lange Str.', '5b', 7.81, 51.71),
    at('Doppelweg', '1', 7.801, 51.701),
    at('Doppelweg', '1', 7.819, 51.719),
  ]);
  const where = (raw: string) => {
    const a = parseAddress(raw);
    const at = a && locate(a, registry, outlines);
    return typeof at === 'string' ? null : at;
  };

  it('takes the house of the town written', () => {
    expect(where('Hauptstr. 5, 59000 Nordheim')).toEqual([7.81, 51.71]);
    expect(where('Hauptstr. 5, 59001 Südstadt')).toEqual([7.81, 51.51]);
    expect(where('Haupt-Straße 5, 59000 Nordheim-Mitte')).toEqual([
      7.81, 51.71,
    ]);
    expect(where('Randweg 3, Nordheim')).toEqual([7.81, 51.7215]);
    expect(where('Buechenweg 9, Nordheim')).toEqual([7.81, 51.71]);
    expect(where('Straße des 17. Juni 5, Nordheim')).toEqual([7.81, 51.71]);
  });

  // Every one of these stood on OUR «Einzige Str. 7» before the review of
  // 25 December 2026: a town that was not understood counted as none written.
  it.each([
    'Einzige Str. 7',
    'Einzige Str. 7, 44135 Weitweg',
    'Weitweg, Einzige Str. 7',
    'Дортмунд, Einzige Str. 7',
    'Weitweg-Süd, Einzige Str. 7',
    '44135, Weitweg, Einzige Str. 7',
    'Weitweg 44135, Einzige Str. 7',
    'Einzige Str. 7, D44135 Weitweg',
    'Einzige Str. 7, 44135Weitweg',
    'Einzige Str. 7, 44 135 Weitweg',
    'Einzige Str. 7, 4413 Weitweg',
    'Einzige Str. 7, 44135',
    'Einzige Str. 7 (Weitweg)',
    'Einzige Str. 7 / Weitweg',
    'Einzige Str. 7. Weitweg',
    'Einzige Str. 7: Weitweg',
    'Einzige Str. 7 in Weitweg',
    'Einzige Str. 7 EG Weitweg',
    'Einzige Str. 7, 2. OG Weitweg',
    'Einzige Str. 7-9 Weitweg',
    'Einzige Str. 7/3 Weitweg',
    'Einzige Str. 7 кв. 3 Weitweg',
    'Einzige Str. 7, г. Дортмунд',
    'Einzige Str. 7, Nordheim (Sieg)',
    'Einzige Str. 7, Nordheim Sieg',
  ])('never ours for: %s', (raw) => {
    expect(where(raw)).toBeNull();
  });

  it('says why there is none', () => {
    const why = (raw: string) => locate(parseAddress(raw)!, registry, outlines);
    expect(why('Einzige Str. 7')).toBe('town');
    expect(why('Hauptstr. 6, 59000 Nordheim')).toBe('house');
    expect(why('Einzige Str. 7, 44135 Weitweg')).toBe('place');
    expect(why('Doppelweg 1, Nordheim')).toBe('place');
  });

  it('a house in or by another town is not this town’s', () => {
    expect(where('Dorfweg 1, 59001 Südstadt')).toBeNull();
    expect(where('Feldweg 3, 59000 Nordheim')).toBeNull();
    expect(where('Kurweg 2, 59000 Bad Süd')).toBeNull();
    expect(where('Kurweg 2, 59000 Bad Nord')).toEqual([7.91, 51.71]);
  });

  it('street and number as written, or none', () => {
    expect(where('Hauptstr. 6, 59000 Nordheim')).toBeNull();
    expect(where('Buchenweg 9, Nordheim')).toBeNull();
    expect(where('Lange Str. 5 c/o Meier, Nordheim')).toBeNull();
    expect(where('Lange Str. 5 b. Meier, Nordheim')).toBeNull();
    expect(where('Doppelweg 1, Nordheim')).toBeNull();
  });
});

it('a town of the same name in another postcode region is a stranger', () => {
  const a = [
    'Weg 1, 59000 Nordheim',
    'Weg 2, 59001 Nordheim-Mitte',
    'Weg 3, 57577 Nordheim',
    'Weg 4, Nordheim',
  ].map((x) => parseAddress(x)!);
  expect([...strangers(a)]).toEqual([a[2]]);
});
