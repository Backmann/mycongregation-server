import {
  likelyStreets,
  locate,
  mayBe,
  parseAddress,
  regionOf,
  registryIndex,
  strangers,
  streetsOf,
  suggestAddresses,
  surnameStem,
} from './member-homes';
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
    // The letter on the Russian keyboard; the number between commas.
    ['Am Weg 27А, 59000 Nordheim', 'amweg', '27a', 'nordheim'],
    ['Am Weg 27 а, 59000 Nordheim', 'amweg', '27a', 'nordheim'],
    ['Lange Straße, 141, Nordheim 59000', 'langestrasse', '141', 'nordheim'],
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

describe('a shortened street (R-78)', () => {
  const official = [
    'Auf dem Berg',
    'An der Kirche',
    'An den Kirchen',
    'Am Bach',
    'Albert-Schweitzer-Straße',
  ];
  const rows = [
    at('Auf dem Berg', '3', 7.81, 51.71),
    at('An der Kirche', '3', 7.81, 51.71),
    at('An den Kirchen', '3', 7.8101, 51.71),
    at('Albert-Schweitzer-Straße', '18', 7.812, 51.712),
  ];
  const where = (raw: string) => {
    const a = parseAddress(raw)!;
    a.streets = streetsOf(a, official);
    return locate(a, registryIndex(rows), outlines);
  };
  it('is read word for word, when only one street says it', () => {
    expect(where('Auf d. Berg 3, 59000 Nordheim')).toEqual([7.81, 51.71]);
    expect(where('A.-Schweitzer-Str. 18, 59000 Nordheim')).toEqual([
      7.812, 51.712,
    ]);
  });
  it('reads dots as «anything» would be read', () => {
    let x = 7;
    const any = (n: number) => (x = (x * 48271) % 2147483647) % n;
    const word = (n: number) =>
      Array.from({ length: 1 + any(n) }, () => 'ab'[any(2)]).join('');
    let yes = 0;
    for (let i = 0; i < 20000; i++) {
      const words = Array.from(
        { length: 1 + any(4) },
        () => word(2) + (any(2) ? '.' : ''),
      );
      const key = word(8);
      const want = new RegExp(`^${words.join('').replace(/\./g, '.*')}$`).test(
        key,
      );
      if (want) yes++;
      expect([words, key, mayBe(words, key)]).toEqual([words, key, want]);
    }
    expect(yes).toBeGreaterThan(500);
  });
  it('takes no longer for a line of dots', () => {
    const many = Array.from(
      { length: 4000 },
      (_, i) => `Straße am langen Aaaaaaaaaaaaa ${i}q`,
    );
    for (const raw of [
      `A${' .'.repeat(140)} q 5, Nordheim`,
      `${'a. '.repeat(90)}q 5, Nordheim`,
    ]) {
      const a = parseAddress(raw);
      if (!a) continue;
      const from = performance.now();
      streetsOf(a, many);
      expect(performance.now() - from).toBeLessThan(500);
    }
    const stray = parseAddress('Bergweg. 5, Nordheim')!;
    expect(streetsOf(stray, ['Bergweg', 'Bergwegsiedlung'])).toEqual([
      'bergweg',
    ]);
  });
  it('is nothing when it may be two, or in no town of ours', () => {
    expect(where('An d. K. 3, 59000 Nordheim')).toBe('house');
    expect(where('Auf d. Berg 3, 44135 Weitweg')).toBe('place');
    // Two streets say it, though only one has that house.
    const only = (raw: string, streets: string[]) => {
      const a = parseAddress(raw)!;
      a.streets = streetsOf(a, streets);
      return locate(
        a,
        registryIndex([at(streets[0], '8', 7.81, 51.71)]),
        outlines,
      );
    };
    expect(only('Hoh. Weg 8, Nordheim', ['Hoher Weg', 'Hohler Weg'])).toBe(
      'house',
    );
    expect(only('Kirchw. 8, Nordheim', ['Kirchwiese', 'Kirchweg'])).toBe(
      'house',
    );
    // Run together or not, two may be meant.
    expect(
      only('Ham. Str. 8, Nordheim', ['Hammer Straße', 'Hammonstraße']),
    ).toBe('house');
    expect(
      only('Berg. Str. 8, Nordheim', ['Bergstraße', 'Bergische Straße']),
    ).toBe('house');
    expect(only('Berg. Str. 8, Nordheim', ['Bergstraße'])).toEqual([
      7.81, 51.71,
    ]);
    expect(
      only('Dr. Muster Str. 8, Nordheim', [
        'Dr.-Muster-Straße',
        'Dr.-A.-Muster-Straße',
      ]),
    ).toEqual([7.81, 51.71]);
    expect(
      only('Hof. Str. 8, Nordheim', ['Hofstraße', 'Hofheimer Straße']),
    ).toBe('house');
    expect(
      only('Gr. Markt Weg 8, Nordheim', [
        'Großer Markt Weg',
        'Große-Markthallen-Markt-Weg',
      ]),
    ).toBe('house');
    // Too little to go by, even for one.
    for (const [raw, street] of [
      ['Im H. 8', 'Im Hagen'],
      ['In d. A. 8', 'In der Aue'],
      ['Auf d. B. 8', 'Auf dem Berg'],
      ['Unter d. L. 8', 'Unter den Linden'],
      ['Unterm B. 8', 'Unterm Berg'],
      ['N. Markt 8', 'Neuer Markt'],
      ['K. Str. Nord 8', 'Kölner Straße Nord'],
      ['Am Alten H. 8', 'Am Alten Hafen'],
      ['Große H. 8', 'Große Heide'],
    ]) {
      expect([raw, only(`${raw}, Nordheim`, [street])]).toEqual([raw, 'house']);
    }
    expect(only('St. 8, Nordheim', ['Steinweg'])).toBe('house');
    expect(only('H. Weg 8, Nordheim', ['Hoher Weg'])).toBe('house');
    expect(where('Auf d. Berg 3')).toBe('town');
    // No such street here, and the town is another: no slip of anybody's.
    expect(where('Fremde Gasse 3, 44135 Weitweg')).toBe('place');
    expect(where('Fremde Gasse 3, 59000 Nordhiem')).toBe('house');
    // Without a dot a word is a word.
    expect(where('Auf d Berg 3, 59000 Nordheim')).toBe('house');
    expect(where('Auf d. hohen Berg 3, 59000 Nordheim')).toBe('house');
  });
});

describe('what is asked back (R-78)', () => {
  const rows = [
    at('Hauptstraße', '5', 7.81, 51.71),
    at('Hauptstraße', '5', 7.81, 51.51),
    at('Albert-Schweitzer-Straße', '18', 7.81, 51.71),
    at('Feldweg', '3', 7.81, 51.76),
    at('Musterweg', '9', 7.81, 51.71),
  ];
  const official = [...new Set(rows.map((r) => r.street))];
  const asked = (raw: string) => {
    const a = parseAddress(raw)!;
    const likely = likelyStreets(a, official);
    return suggestAddresses(
      a,
      rows.filter((r) => likely.includes(r.street) && r.number === a.number),
      outlines,
    );
  };
  it.each([
    [
      'no town: every one of ours',
      'Hauptstr. 5',
      ['Hauptstraße 5, Nordheim', 'Hauptstraße 5, Südstadt'],
    ],
    [
      '«Straße» left out',
      'Albert-Schweitzer 18, 59000 Nordheim',
      ['Albert-Schweitzer-Straße 18, 59000 Nordheim'],
    ],
    [
      'a letter off',
      'Hauptsrtaße 5, 59001 Südstadt',
      ['Hauptstraße 5, 59001 Südstadt'],
    ],
    [
      'another kind of street',
      'Musterstr. 9, Nordheim',
      ['Musterweg 9, Nordheim'],
    ],
    [
      'the town a letter off, its code not trusted',
      'Hauptstr. 5, 59000 Nordhiem',
      ['Hauptstraße 5, Nordheim'],
    ],
    [
      'the town of ours, the house in the other',
      'Musterweg 9, 59001 Südstadt',
      ['Musterweg 9, Nordheim'],
    ],
    ['a town that is not ours: no question', 'Hauptstr. 5, 44135 Weitweg', []],
    ['a house far from any territory', 'Feldweg 3', []],
    ['nothing like it', 'Kurze Gasse 5, Nordheim', []],
  ])('%s', (_, raw, want) => {
    expect(asked(raw)).toEqual(want);
  });
  it('asks after a street that sounds like it only when there is no such one', () => {
    const near = at('Bahnhofstraße', '5', 7.81, 51.71);
    const sounds = at('Baumhofstraße', '5', 7.812, 51.712);
    const ask = (raw: string, list: typeof rows) =>
      suggestAddresses(parseAddress(raw)!, list, outlines);
    expect(ask('Bahnhofstr. 5', [near, sounds])).toEqual([
      'Bahnhofstraße 5, Nordheim',
    ]);
    // The street as written has no such house, or none that would be found.
    expect(ask('Bahnhofstr. 5', [sounds])).toEqual([
      'Baumhofstraße 5, Nordheim',
    ]);
    const far = { ...near, lat: 51.9 };
    expect(ask('Bahnhofstr. 5', [far, sounds])).toEqual([
      'Baumhofstraße 5, Nordheim',
    ]);
  });
  it('asks back nothing that is not found when taken, and no house twice', () => {
    const ask = (raw: string, list: typeof rows, o = outlines) => {
      const a = parseAddress(raw)!;
      return suggestAddresses(a, list, o);
    };
    // One number twice in a town, far apart.
    const twice = [
      at('Doppelweg', '1', 7.81, 51.71),
      at('Doppelweg', '1', 7.812, 51.713),
    ];
    expect(ask('Doppelweg 1', twice)).toEqual([]);
    const letters = [
      at('Hauptstraße', '27a', 7.81, 51.71),
      at('Hauptstraße', '27 A', 7.81, 51.71),
    ];
    expect(ask('Hauptstr. 27a', letters)).toEqual([
      'Hauptstraße 27a, Nordheim',
    ]);
    const spelt = [
      at('Hauptstraße', '5', 7.81, 51.71),
      at('Hauptstrasse', '5', 7.81, 51.71),
    ];
    expect(ask('Hauptstr. 5', spelt)).toHaveLength(1);
    // A territory with no town, only its number.
    const numbered = [{ ...outlines[0], label: 'N-12' }];
    expect(ask('Hauptstr. 5', [rows[0]], numbered)).toEqual([]);
  });
  it('knows the postcodes of a town by many of them only', () => {
    const many = (n: number, code = '59000') =>
      Array.from(
        { length: n },
        (_, i) => parseAddress(`Weg ${i + 1}, ${code} Nordheim`)!,
      );
    expect(regionOf('nordheim', many(4))).toBeNull();
    expect(regionOf('nordheim', many(5))).toBe('59');
    expect(regionOf('nordheim', [...many(5), ...many(5, '44000')])).toBeNull();
    expect(regionOf('suedstadt', many(9))).toBeNull();
  });
  it('what it asks back is found when taken', () => {
    for (const s of [
      'Hauptstraße 5, Nordheim',
      'Albert-Schweitzer-Straße 18, 59000 Nordheim',
    ]) {
      expect(
        typeof locate(parseAddress(s)!, registryIndex(rows), outlines),
      ).not.toBe('string');
    }
  });
});

it('one family by its surname, in both its forms', () => {
  for (const [a, b] of [
    ['Лесной', 'Лесная'],
    ['Ковальский', 'Ковальская'],
    ['Петров', 'Петрова'],
    ['Мюллер', 'мюллер'],
    ['Семёнов', 'Семенова'],
  ]) {
    expect([a, surnameStem(a)]).toEqual([a, surnameStem(b)]);
  }
  expect(surnameStem('Петров')).not.toBe(surnameStem('Петренко'));
});
