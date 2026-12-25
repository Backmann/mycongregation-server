import { locate, parseAddress, registryIndex } from './member-homes';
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
    ['59000 Nordheim-Mitte, Am Weg 6-8', 'amweg', '6', 'nordheim'],
    ['Am Weg 12 Südstadt', 'amweg', '12', 'sudstadt'],
    ['Am Weg 12, Südstadt', 'amweg', '12', 'sudstadt'],
    ['Am Weg 12/3', 'amweg', '12', null],
    ['Am Weg 12', 'amweg', '12', null],
  ])('%s', (raw, street, number, town) => {
    expect(parseAddress(raw)).toEqual({ street, number, town });
  });

  it('gives nothing without a street and a number', () => {
    for (const raw of ['', 'Nordheim', '59000 Nordheim', 'Am Weg', '12']) {
      expect(parseAddress(raw)).toBeNull();
    }
  });
});

describe('locate', () => {
  const registry = registryIndex([
    at('Hauptstraße', '5', 7.81, 51.71),
    at('Hauptstraße', '5', 7.81, 51.51),
    at('Einzige Str.', '7', 7.81, 51.71),
    at('Dorfweg', '1', 7.84, 51.51),
    at('Fern', '9', 9.5, 50),
  ]);
  const where = (raw: string) => locate(parseAddress(raw)!, registry, outlines);

  it('takes the house of the town written', () => {
    expect(where('Hauptstr. 5, 59000 Nordheim')).toEqual([7.81, 51.71]);
    expect(where('Hauptstr. 5, 59001 Südstadt')).toEqual([7.81, 51.51]);
  });

  it('a street of ours never stands in for a far town', () => {
    expect(where('Einzige Str. 7, 44135 Weitweg')).toBeNull();
  });

  it('without a town: only what stands in one place', () => {
    expect(where('Einzige Str. 7')).toEqual([7.81, 51.71]);
    expect(where('Hauptstr. 5')).toBeNull();
  });

  it('a village of the town is found by nearness', () => {
    expect(where('Dorfweg 1, 59001 Südstadt')).toEqual([7.84, 51.51]);
    expect(where('Dorfweg 1, 59000 Nordheim')).toBeNull();
  });

  it('nothing for a house the registry does not know', () => {
    expect(where('Hauptstr. 6, 59000 Nordheim')).toBeNull();
  });
});
