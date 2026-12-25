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
    const user = async (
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
    await user('elder', 'elder');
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

  it('is the servant’s and the admins’, nobody else’s', async () => {
    const may: Record<string, boolean> = {
      servant: true,
      admin: true,
      overseer: false,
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
    for (const login of ['overseer', 'assistant', 'elder', 'plain']) {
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
    await h.sql(
      `UPDATE territory_settings SET verified_at = now() WHERE congregation_id = $1`,
      [congregationId],
    );
    const feed = await h.as('assistant').get('/territories/history');
    expect(feed.status).toBe(200);
    expect(JSON.stringify(feed.body)).not.toMatch(
      /member-homes|territory-homes/,
    );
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
