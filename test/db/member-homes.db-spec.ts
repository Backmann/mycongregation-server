import { Harness, startHarness } from './harness';

/**
 * «Где живут» on the territory servant's map (R-75, 25 December 2026): who
 * gets it, who is on it, and what the answer does not carry. Real database,
 * real guards, invented people.
 */
describe('member homes (real database)', () => {
  let h: Harness;
  let congregationId = '';
  let quiet = '';
  let user: (
    login: string,
    role: 'publisher' | 'ministerial_servant' | 'elder',
    duty?: string,
  ) => Promise<void>;

  const square = (x: number, y: number) =>
    JSON.stringify({
      type: 'Polygon',
      coordinates: [
        [
          [x, y],
          [x + 0.02, y],
          [x + 0.02, y + 0.02],
          [x, y + 0.02],
          [x, y],
        ],
      ],
    });

  beforeAll(async () => {
    h = await startHarness();
    [{ id: congregationId }] = await h.sql<{ id: string }>(
      `SELECT id FROM congregations`,
    );
    const person = async (
      firstName: string,
      address?: string,
      appointment = 'publisher',
    ) => {
      const id = await h.addPublisher({
        firstName,
        lastName: 'Тест',
        gender: 'brother',
        appointment,
        baptismDate: '2001-01-01',
      });
      if (address) {
        // Through the door, so that it is written encrypted.
        const r = await h.as('admin').patch(`/publishers/${id}`, { address });
        expect(r.status).toBe(200);
      }
      return id;
    };
    user = async (
      login: string,
      role: 'publisher' | 'ministerial_servant' | 'elder',
      duty?: string,
    ) => {
      const id = await h.addUser({
        login,
        role,
        publisherId: await person(login, undefined, role),
      });
      if (duty) {
        await h.sql(
          `INSERT INTO responsibilities (congregation_id, type, user_id) VALUES ($1, $2, $3)`,
          [congregationId, duty, id],
        );
      }
    };
    await user('servant', 'ministerial_servant', 'territory_servant');
    await user(
      'assistant',
      'ministerial_servant',
      'territory_servant_assistant',
    );
    await user('overseer', 'elder', 'service_overseer');
    await user('coordinator', 'elder', 'body_coordinator');
    await user('secretary', 'elder', 'secretary');
    await user('overseerassistant', 'elder', 'service_overseer_assistant');
    await user('elder', 'elder');
    await user('helper', 'ministerial_servant');
    await user('holder', 'publisher');
    await user('elderassistant', 'elder', 'territory_servant_assistant');
    await user('plain', 'publisher');

    await person('Муж', 'Hauptstr. 5, 59000 Nordheim');
    await person('Жена', 'Hauptstraße 5, 59000 Nordheim');
    await person('Южный', '59001 Südstadt, Hauptstr. 5');
    await person('Далёкий', 'Hauptstr. 5, 44000 Weitweg');
    quiet = await person('Тихий', 'Hauptstr. 7, 59000 Nordheim');
    const idle = await person('Неактивный', 'Hauptstr. 7, 59000 Nordheim');
    await h.sql(`UPDATE publishers SET status = 'inactive' WHERE id = $1`, [
      idle,
    ]);
    await h.sql(
      `INSERT INTO territories (congregation_id, number, locality, geometry)
       VALUES ($1, 'N1', 'Nordheim - Mitte', $2), ($1, 'S1', 'Südstadt', $3)`,
      [congregationId, square(7.8, 51.7), square(7.8, 51.5)],
    );
    await h.sql(
      `INSERT INTO map_addresses (congregation_id, oid, lon, lat, number, street)
       VALUES ($1, 'a', 7.81, 51.71, '5', 'Hauptstraße'),
              ($1, 'b', 7.81, 51.51, '5', 'Hauptstraße'),
              ($1, 'c', 7.812, 51.712, '7', 'Hauptstraße')`,
      [congregationId],
    );
  });

  afterAll(async () => {
    await h?.close();
  });

  const names = (body: { homes: { people: { name: string }[] }[] }) =>
    body.homes.flatMap((x) => x.people.map((p) => p.name));

  it('is for the servant, the service committee and the admins, nobody else', async () => {
    const may: Record<string, boolean> = {
      servant: true,
      admin: true,
      overseer: true,
      coordinator: true,
      secretary: true,
      overseerassistant: false,
      helper: false,
      holder: false,
      assistant: false,
      elder: false,
      elderassistant: false,
      plain: false,
    };
    for (const [login, yes] of Object.entries(may)) {
      const r = await h.as(login).get('/territories/member-homes');
      expect([login, r.status]).toEqual([login, yes ? 200 : 403]);
      const a = await h.as(login).get('/territories/access');
      expect([login, a.body.homes]).toEqual([login, yes]);
    }
  });

  it('puts a family on one point, each town on its own, nobody by guess', async () => {
    const { body } = await h.as('servant').get('/territories/member-homes');
    const family = body.homes.find(
      (x: { people: unknown[] }) => x.people.length === 2,
    );
    expect(family).toMatchObject({ lon: 7.81, lat: 51.71 });
    expect(names({ homes: [family] }).sort()).toEqual([
      'Жена Тест',
      'Муж Тест',
    ]);
    const south = body.homes.find(
      (x: { people: { name: string }[] }) => x.people[0].name === 'Южный Тест',
    );
    expect(south).toMatchObject({ lon: 7.81, lat: 51.51 });
    expect(body.notFound[0].why).toBe('place');
    expect(body.notFound.map((p: { name: string }) => p.name)).toEqual([
      'Далёкий Тест',
    ]);
    // The inactive are not in a ministerial servant's roster either.
    expect(JSON.stringify(body)).not.toMatch(/Неактивный/);
  });

  it('carries no address, and keeps no copy', async () => {
    const r = await h.as('servant').get('/territories/member-homes');
    expect(JSON.stringify(r.body)).not.toMatch(/Haupt|59000|Weitweg/);
  });

  it('leaves out whoever does not want it, name and all', async () => {
    const seen = async () =>
      JSON.stringify(
        (await h.as('servant').get('/territories/member-homes')).body,
      ).includes('Тихий');
    const without = async () =>
      (await h.as('servant').get('/territories/member-homes')).body
        .withoutAddress;
    expect(await seen()).toBe(true);
    const before = await without();
    const r = await h
      .as('admin')
      .patch(`/publishers/${quiet}`, { homeOffMap: true });
    expect(r.status).toBe(200);
    expect(await seen()).toBe(false);
    // The count does not tell who asked.
    expect(await without()).toBe(before + 1);
    const lines = await h.sql<{ detail: unknown }>(
      `SELECT * FROM audit_logs WHERE entity_type = 'publisher' AND entity_id = $1`,
      [quiet],
    );
    expect(JSON.stringify(lines)).toMatch(/homeOffMap/);
  });

  it('shows on a territory’s card who lives inside it, and to the same readers', async () => {
    const [{ id: south }] = await h.sql<{ id: string }>(
      `SELECT id FROM territories WHERE number = 'S1'`,
    );
    const url = `/territories/${south}/member-homes`;
    for (const login of ['overseerassistant', 'assistant', 'elder', 'plain']) {
      expect([login, (await h.as(login).get(url)).status]).toEqual([
        login,
        403,
      ]);
    }
    const r = await h.as('servant').get(url);
    expect(r.status).toBe(200);
    expect(names(r.body)).toEqual(['Южный Тест']);
    expect(r.body.unknown).toBeGreaterThan(0);
    expect(JSON.stringify(r.body)).not.toMatch(/Haupt|59001|Далёкий/);
    // Opened again: no second line; another reader: his own line.
    const lines = async () =>
      (
        await h.sql(
          `SELECT 1 FROM audit_logs WHERE action = 'VIEW' AND entity_type = 'territory'`,
        )
      ).length;
    const before = await lines();
    await h.as('servant').get(url);
    expect(await lines()).toBe(before);
    await h.as('admin').get(url);
    expect(await lines()).toBe(before + 1);
    expect(
      (
        await h
          .as('servant')
          .get('/territories/00000000-0000-4000-8000-000000000000/member-homes')
      ).status,
    ).toBe(404);
  });

  it('tells whoever gives it out how far the homes are, and nobody else', async () => {
    const id = async (n: string) =>
      (
        await h.sql<{ id: string }>(
          `SELECT id FROM territories WHERE number = $1`,
          [n],
        )
      )[0].id;
    const south = await id('S1');
    const url = `/territories/${south}/near`;
    // Giving out begins once the brought-over records are confirmed.
    await h.sql(
      `INSERT INTO territory_settings (congregation_id, verified_at) VALUES ($1, now())
       ON CONFLICT (congregation_id) DO UPDATE SET verified_at = now()`,
      [congregationId],
    );
    // The assistant gives out territories, but sees no homes and no distances.
    for (const login of ['assistant', 'elderassistant', 'elder', 'plain']) {
      expect([login, (await h.as(login).get(url)).status]).toEqual([
        login,
        403,
      ]);
    }
    const list = await h
      .as('assistant')
      .get(`/territories/${south}/candidates`);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toMatch(/"km"|"lon"|address/);

    const r = await h.as('servant').get(url);
    expect(r.status).toBe(200);
    const idOf = async (firstName: string) =>
      (
        await h.sql<{ id: string }>(
          `SELECT id FROM publishers WHERE first_name = $1`,
          [firstName],
        )
      )[0].id;
    const km = async (firstName: string) => {
      const who = await idOf(firstName);
      return r.body.people.find(
        (p: { publisherId: string }) => p.publisherId === who,
      )?.km;
    };
    expect(await km('Южный')).toBe(0);
    // 51.71 to the upper edge at 51.52: 0.19 of a degree, some 21 km.
    expect(await km('Муж')).toBeGreaterThan(20.5);
    expect(await km('Муж')).toBeLessThan(21.5);
    expect(await km('Жена')).toBe(await km('Муж'));
    // Not placed, inactive, or off the map by his own wish: not «far», absent.
    for (const n of ['Далёкий', 'Неактивный', 'Тихий']) {
      expect([n, await km(n)]).toEqual([n, undefined]);
    }
    expect(JSON.stringify(r.body)).not.toMatch(/Haupt|59001|name|lon|lat/);
    // Another congregation's territory is not there for him at all.
    const [{ id: foreign }] = await h.sql<{ id: string }>(
      `INSERT INTO congregations (name, country, language) VALUES ('Чужое', 'DE', 'de') RETURNING id`,
    );
    const [{ id: theirs }] = await h.sql<{ id: string }>(
      `INSERT INTO territories (congregation_id, number, geometry)
       VALUES ($1, 'X1', $2) RETURNING id`,
      [foreign, square(7.8, 51.7)],
    );
    for (const door of ['near', 'member-homes']) {
      const x = await h.as('servant').get(`/territories/${theirs}/${door}`);
      expect([door, x.status]).toEqual([door, 404]);
    }
    await h.sql(`DELETE FROM territories WHERE id = $1`, [theirs]);
    await h.sql(`DELETE FROM congregations WHERE id = $1`, [foreign]);
    // Opened again: no second line; another reader: his own line.
    const lines = async () =>
      (
        await h.sql(
          `SELECT 1 FROM audit_logs
            WHERE action = 'VIEW' AND entity_type = 'territory' AND entity_id = $1`,
          [south],
        )
      ).length;
    const before = await lines();
    await h.as('servant').get(url);
    expect(await lines()).toBe(before);
    await h.as('coordinator').get(url);
    expect(await lines()).toBe(before + 1);
  });

  it('reads an address with no town by the family in the same house (R-78)', async () => {
    const add = async (
      firstName: string,
      lastName: string,
      address: string,
    ) => {
      const id = await h.addPublisher({ firstName, lastName });
      const r = await h.as('admin').patch(`/publishers/${id}`, { address });
      expect(r.status).toBe(200);
      return id;
    };
    const ids = [
      await add('Отец', 'Лесной', 'Hauptstr. 7, 59000 Nordheim'),
      await add('Дочь', 'Лесная', 'Hauptstraße 7'),
      await add('Сосед', 'Другой', 'Hauptstr. 7'),
      await add('Однофамилец', 'Лесной', 'Hauptstr. 5'),
    ];
    const { body } = await h.as('servant').get('/territories/member-homes');
    const together = body.homes.find((x: { people: { name: string }[] }) =>
      x.people.some((p) => p.name === 'Отец Лесной'),
    );
    expect(together.people.map((p: { name: string }) => p.name).sort()).toEqual(
      expect.arrayContaining(['Дочь Лесная', 'Отец Лесной']),
    );
    const why = (name: string) =>
      body.notFound.find((x: { name: string }) => x.name === name)?.why;
    expect(why('Дочь Лесная')).toBeUndefined();
    expect(why('Сосед Другой')).toBe('town');
    expect(why('Однофамилец Лесной')).toBe('town');
    // One of the name in another «Hauptstr. 7»: nobody knows which is hers.
    const far = await add('Другой', 'Лесной', 'Hauptstr. 7, 44135 Weitweg');
    const open = await h.as('servant').get('/territories/member-homes');
    expect(
      open.body.notFound.find((x: { name: string }) => x.name === 'Дочь Лесная')
        ?.why,
    ).toBe('town');
    await h.sql(`DELETE FROM publishers WHERE id = $1`, [far]);
    // However he wrote the street, and whether or not it can be read.
    for (const a of ['Hauptst. 7, 44135 Weitweg', 'Weitweg, bei Meier']) {
      const odd = await add('Другой', 'Лесной', a);
      const again = await h.as('servant').get('/territories/member-homes');
      expect([
        a,
        again.body.notFound.find(
          (x: { name: string }) => x.name === 'Дочь Лесная',
        )?.why,
      ]).toEqual([a, 'town']);
      await h.sql(`DELETE FROM publishers WHERE id = $1`, [odd]);
    }
    // Nor is one placed who has written another postcode, and no town.
    const code = await add('Дальний', 'Лесной', '44135, Hauptstr. 7');
    const third = await h.as('servant').get('/territories/member-homes');
    expect(
      third.body.notFound.find(
        (x: { name: string }) => x.name === 'Дальний Лесной',
      )?.why,
    ).toBe('town');
    await h.sql(`DELETE FROM publishers WHERE id = $1`, [code]);
    // The father off the map: she is not placed by what he does not show.
    await h.sql(`UPDATE publishers SET home_off_map = true WHERE id = $1`, [
      ids[0],
    ]);
    const after = await h.as('servant').get('/territories/member-homes');
    expect(
      after.body.notFound.find(
        (x: { name: string }) => x.name === 'Дочь Лесная',
      )?.why,
    ).toBe('town');
    await h.sql(`DELETE FROM publishers WHERE id = ANY($1)`, [ids]);
  });

  it('answers whoever types his address, and says nothing of anybody (R-78)', async () => {
    const ask = (login: string, address: unknown) =>
      h.as(login).post('/territories/address-check', { address });
    const journal = async () =>
      (
        await h.sql<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs`)
      )[0].n;
    const before = await journal();
    // Anybody signed in: it is his own address he types.
    const ok = await ask('plain', 'Hauptstr. 5, 59000 Nordheim');
    expect([ok.status, ok.body]).toEqual([200, { state: 'found' }]);
    const noTown = await ask('plain', 'Hauptstr. 5');
    expect(noTown.body.why).toBe('town');
    expect(noTown.body.suggestions.length).toBe(2);
    expect((await ask('plain', 'Hauptsrtaße 5, 59000 Nordheim')).body).toEqual({
      state: 'unknown',
      why: 'house',
      suggestions: ['Hauptstraße 5, 59000 Nordheim'],
    });
    expect((await ask('plain', 'c/o Meier')).body).toEqual({
      state: 'unknown',
      why: 'address',
      suggestions: [],
    });
    expect((await ask('plain', 'x'.repeat(301))).status).toBe(400);
    expect((await ask('plain', undefined)).status).toBe(400);
    expect(await journal()).toBe(before);
    // What somebody else's card says changes nothing in the answer.
    const probe = 'Hauptstr. 5, 99999 Südstadt';
    const first = (await ask('plain', probe)).body;
    expect(first).toEqual({ state: 'found' });
    const id = await h.addPublisher({ firstName: 'Тайный', lastName: 'Сосед' });
    await h
      .as('admin')
      .patch(`/publishers/${id}`, { address: 'Hauptstr. 5, 59001 Südstadt' });
    expect((await ask('plain', probe)).body).toEqual(first);
    await h.sql(`UPDATE publishers SET home_off_map = true WHERE id = $1`, [
      id,
    ]);
    expect((await ask('plain', probe)).body).toEqual(first);
    await h.sql(`DELETE FROM publishers WHERE id = $1`, [id]);
  });

  it('tells how far the territories are from one home, and nobody else', async () => {
    const idOf = async (firstName: string) =>
      (
        await h.sql<{ id: string }>(
          `SELECT id FROM publishers WHERE first_name = $1`,
          [firstName],
        )
      )[0].id;
    const url = async (n: string) => `/territories/near-home/${await idOf(n)}`;
    const feed = async () => {
      const f = await h.as('elder').get('/activity-feed?limit=100');
      expect(f.status).toBe(200);
      return f.body.items.map((x: { id: string }) => x.id);
    };
    const feedBefore = await feed();
    for (const login of ['assistant', 'elderassistant', 'elder', 'plain']) {
      expect([
        login,
        (await h.as(login).get(await url('Южный'))).status,
      ]).toEqual([login, 403]);
    }
    await h.sql(
      `INSERT INTO territories (congregation_id, number, geometry, archived_at)
       VALUES ($1, 'GONE', $2, now())`,
      [congregationId, square(7.8, 51.5)],
    );
    const r = await h.as('servant').get(await url('Южный'));
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/Haupt|59001|name|lon|lat/);
    // Both directions say the same, and an archived territory is not offered.
    const rows = await h.sql<{ id: string; number: string; gone: boolean }>(
      `SELECT id, number, archived_at IS NOT NULL AS gone FROM territories`,
    );
    const got = new Map(
      r.body.territories.map((x: { territoryId: string; km: number }) => [
        x.territoryId,
        x.km,
      ]),
    );
    expect(got.size).toBe(rows.filter((x) => !x.gone).length);
    await h.sql(`DELETE FROM territories WHERE number = 'GONE'`);
    const me = await idOf('Южный');
    for (const t of rows.filter((x) => !x.gone)) {
      const back = await h.as('servant').get(`/territories/${t.id}/near`);
      expect([t.number, got.get(t.id)]).toEqual([
        t.number,
        back.body.people.find(
          (p: { publisherId: string }) => p.publisherId === me,
        ).km,
      ]);
    }
    expect(got.get(rows.find((x) => x.number === 'S1')!.id)).toBe(0);
    // Not placed, inactive, off the map by his own wish: one and the same
    // answer — and a line in the journal for each.
    const views = async (n: string) =>
      (
        await h.sql(
          `SELECT 1 FROM audit_logs
            WHERE action = 'VIEW' AND entity_type = 'publisher' AND entity_id = $1`,
          [await idOf(n)],
        )
      ).length;
    for (const n of ['Далёкий', 'Неактивный', 'Тихий']) {
      const x = await h.as('servant').get(await url(n));
      expect([n, x.status, x.body]).toEqual([n, 200, { territories: [] }]);
      await h.as('servant').get(await url(n));
      expect([n, await views(n)]).toEqual([n, 1]);
    }
    // The elders' feed of changes says nothing of all these looks: a look is
    // no change, and most of its readers may not know what was looked at.
    expect(await feed()).toEqual(feedBefore);

    // Somebody of another congregation is not there at all.
    const [{ id: foreign }] = await h.sql<{ id: string }>(
      `INSERT INTO congregations (name, country, language) VALUES ('Чужое', 'DE', 'de') RETURNING id`,
    );
    await h.sql(`UPDATE publishers SET congregation_id = $1 WHERE id = $2`, [
      foreign,
      me,
    ]);
    const away = await h.as('servant').get(`/territories/near-home/${me}`);
    await h.sql(`UPDATE publishers SET congregation_id = $1 WHERE id = $2`, [
      congregationId,
      me,
    ]);
    await h.sql(`DELETE FROM congregations WHERE id = $1`, [foreign]);
    expect(away.status).toBe(404);
  });

  it('says who lives by the edge, once, and tells the feed nothing', async () => {
    await h.sql(
      `INSERT INTO map_addresses (congregation_id, oid, lon, lat, number, street)
       VALUES ($1, 'e', 7.8215, 51.71, '1', 'Randweg')`,
      [congregationId],
    );
    const edge = await h.addPublisher({
      firstName: 'Крайний',
      lastName: 'Тест',
    });
    await h
      .as('admin')
      .patch(`/publishers/${edge}`, { address: 'Randweg 1, 59000 Nordheim' });
    const [{ id: north }] = await h.sql<{ id: string }>(
      `SELECT id FROM territories WHERE number = 'N1'`,
    );
    const { body } = await h
      .as('servant')
      .get(`/territories/${north}/member-homes`);
    expect(
      body.homes.map((x: { near?: true; people: { name: string }[] }) => [
        x.people[0].name,
        !!x.near,
      ]),
    ).toContainEqual(['Крайний Тест', true]);
    const feed = await h.as('assistant').get('/territories/history');
    expect(feed.status).toBe(200);
    expect(JSON.stringify(feed.body)).not.toMatch(
      /member-homes|territory-homes|territory-near/,
    );
  });

  it('an ordinary publisher finds no name by any door of the section', async () => {
    const [{ id: north }] = await h.sql<{ id: string }>(
      `SELECT id FROM territories WHERE number = 'N1'`,
    );
    await h.sql(
      `INSERT INTO territory_settings (congregation_id, verified_at) VALUES ($1, now())
       ON CONFLICT (congregation_id) DO UPDATE SET verified_at = now()`,
      [congregationId],
    );
    // He even holds that territory: his own page must not name who lives there.
    const [{ publisher_id: holder }] = await h.sql<{ publisher_id: string }>(
      `SELECT p.id AS publisher_id FROM publishers p WHERE p.first_name = 'holder'`,
    );
    const given = await h.as('admin').post(`/territories/${north}/assign`, {
      publisherId: holder,
      assignedOn: new Date().toISOString().slice(0, 10),
    });
    expect([given.status, given.body?.code]).toEqual([201, undefined]);
    const mine = await h.as('holder').get('/territories/mine');
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.body)).toMatch(/N1/);
    const doors = [
      '/territories/mine',
      '/territories/access',
      '/territories/member-homes',
      `/territories/${north}/member-homes`,
      '/territories',
      `/territories/${north}`,
      '/territories/history',
      '/territories/checks',
      '/territories/gaps',
      '/territories/houses',
      `/territories/${north}/candidates`,
      `/territories/${north}/near`,
      `/territories/${north}/homes`,
    ];
    for (const login of ['holder', 'plain', 'helper', 'elder']) {
      for (const url of doors) {
        const r = await h.as(login).get(url);
        expect([login, url, r.status < 500]).toEqual([login, url, true]);
        expect([
          login,
          url,
          /Муж|Жена|Южный|Далёкий|Тихий|Крайний/.test(JSON.stringify(r.body)),
        ]).toEqual([login, url, false]);
      }
      for (const url of doors.slice(2, 4)) {
        expect((await h.as(login).get(url)).status).toBe(403);
      }
    }
  });

  it('a person takes his own home off the map, and puts it back', async () => {
    await user('himself', 'publisher');
    const me = async () => (await h.as('himself').get('/me/publisher')).body;
    const { publisher } = await me();
    expect(publisher.homeOffMap).toBe(false);
    await h.as('himself').patch('/me/publisher/contacts', {
      address: 'Hauptstr. 7, 59000 Nordheim',
    });
    const seen = async () =>
      JSON.stringify(
        (await h.as('servant').get('/territories/member-homes')).body,
      ).includes('himself');
    expect(await seen()).toBe(true);
    const set = (homeOffMap: unknown) =>
      h.as('himself').patch('/me/publisher/contacts', { homeOffMap });
    const off = await set(true);
    expect([off.status, off.body.publisher.homeOffMap]).toEqual([200, true]);
    // Nothing else of the card moved.
    expect(off.body.publisher.address).toBe('Hauptstr. 7, 59000 Nordheim');
    expect(await seen()).toBe(false);
    // Contacts saved by an app that does not know the wish leave it alone.
    await h.as('himself').patch('/me/publisher/contacts', { mobilePhone: '1' });
    expect((await me()).publisher.homeOffMap).toBe(true);
    expect((await set(null)).status).toBe(400);
    expect((await set('no')).status).toBe(400);
    expect((await set(false)).status).toBe(200);
    expect(await seen()).toBe(true);
    const lines = await h.sql(
      `SELECT 1 FROM audit_logs WHERE entity_type = 'publisher' AND entity_id = $1
         AND 'homeOffMap' = ANY(changed_fields)`,
      [publisher.id],
    );
    expect(lines).toHaveLength(2);
  });

  it('writes every look in the journal', async () => {
    const count = async () =>
      Number(
        (
          await h.sql<{ n: string }>(
            `SELECT count(*) AS n FROM audit_logs WHERE action = 'VIEW' AND entity_type = 'territory'`,
          )
        )[0].n,
      );
    const before = await count();
    await h.as('servant').get('/territories/member-homes');
    await h.as('plain').get('/territories/member-homes');
    expect(await count()).toBe(before + 1);
  });
});
