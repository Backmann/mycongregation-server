import type { TerritoryGeometry } from '../entities/territory.entity';
import { doorsOf, placesOf } from './no-call-places';

// Invented streets. The territory: 7.80–7.82 east, 51.70–51.72 north.
const geometry = {
  type: 'Polygon',
  coordinates: [
    [
      [7.8, 51.7],
      [7.82, 51.7],
      [7.82, 51.72],
      [7.8, 51.72],
      [7.8, 51.7],
    ],
  ],
} as TerritoryGeometry;
const t = { locality: 'Nordheim - Mitte', geometry };
const row = (street: string, number: string, lon: number, lat: number) => ({
  street,
  number,
  lon,
  lat,
});
const registry = [
  row('Hauptstraße', '5', 7.81, 51.71),
  row('Hauptstraße', '7', 7.811, 51.711),
  row('Hauptstraße', '9 a', 7.812, 51.712),
  // The other side of the line: another territory's.
  row('Hauptstraße', '40', 7.8204, 51.71),
  row('Am Alten Markt', '3', 7.805, 51.705),
  row('Berliner Straße', '5', 7.806, 51.706),
  row('Hauptstraße', '3', 7.809, 51.709),
  // One name and number twice, far apart.
  row('Ringweg', '1', 7.801, 51.701),
  row('Ringweg', '1', 7.819, 51.719),
];
const streets = [...registry.map((r) => r.street), 'Berliner Straße'];
const one = (
  address: string,
  official = streets,
  territory: { locality: string | null; geometry: TerritoryGeometry } = t,
) => placesOf([address], registry, official, territory)[0];

describe('where a «не посещать» address stands', () => {
  it('a house of the registry, however the street is written', () => {
    for (const a of [
      'Hauptstr. 5',
      'Hauptstrasse 5',
      'Hauptstraße 5, Nordheim',
      '59000 Nordheim, Hauptstr. 5',
    ]) {
      expect(one(a)).toEqual({ at: [[7.81, 51.71]], missing: false });
    }
    expect(one('Hauptstr. 9a').at).toEqual([[7.812, 51.712]]);
  });

  it('several numbers are several houses; one of them unknown is said', () => {
    expect(doorsOf('Hauptstr. 5, 7, 9a')).toEqual([
      'Hauptstr. 5',
      'Hauptstr. 7',
      'Hauptstr. 9a',
    ]);
    expect(one('Hauptstr. 5, 7, 9a').at).toHaveLength(3);
    expect(doorsOf('Hauptstr. 12 и 14')).toHaveLength(2);
    expect(one('Hauptstr. 5, 77')).toEqual({
      at: [[7.81, 51.71]],
      missing: true,
    });
  });

  it('a flat or a floor is not a second house', () => {
    for (const a of [
      'Hauptstr. 5/3',
      'Hauptstr. 5 / 7',
      'Hauptstr. 5, 3',
      'Hauptstr. 5, 6',
      'Hauptstr. 7, 5, 9',
    ]) {
      expect([a, one(a)]).toEqual([a, { at: [], missing: true }]);
    }
  });

  it('a shortened street is certain only among all the streets of the map', () => {
    expect(one('Berl. Str. 5').at).toEqual([[7.806, 51.706]]);
    expect(one('Berl. Str. 5', [...streets, 'Berlichinger Straße']).at).toEqual(
      [],
    );
  });

  it('a town written, and the territory’s own not known: not certain', () => {
    const nowhere = { locality: null, geometry };
    expect(one('Hauptstr. 5', streets, nowhere).at).toHaveLength(1);
    expect(one('Hauptstr. 5, 20000 Weitweg', streets, nowhere).at).toEqual([]);
  });

  it('a range, a postcode and one house stay as they are', () => {
    for (const a of ['Hauptstr. 5-9', 'Hauptstr. 5, 59000 Nordheim', 'Weg 1'])
      expect(doorsOf(a)).toEqual([a]);
    expect(one('Hauptstr. 5-9')).toEqual({ at: [], missing: true });
  });

  it('never a guess: other territory, other town, two places, no such number', () => {
    for (const a of [
      'Hauptstr. 40',
      'Hauptstr. 5, Weitweg',
      'Ringweg 1',
      'Hauptstr. 6',
      'Hauptweg 5',
      'am Supermarkt',
    ]) {
      expect([a, one(a)]).toEqual([a, { at: [], missing: true }]);
    }
  });
});
