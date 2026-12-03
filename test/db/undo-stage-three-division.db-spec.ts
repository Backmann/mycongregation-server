import { createHmac } from 'crypto';
import { Harness, startHarness } from './harness';
import { dbEnv } from './env';

/**
 * Undo stage 3 (3 December 2026, R-11): a day's division taken away comes
 * back as the very division — its parts and the streets taken from one part
 * into another — while it is still that day, that assignment, and nobody
 * divided the territory again. Real database, real guards. (Set-up as in
 * territory-divisions.db-spec.)
 */
describe("undo stage 3: a day's division (real database)", () => {
  let h: Harness;
  let congregationId = '';
  const card: Record<string, string> = {};
  let groupOne = '';
  let territoryId = '';

  // About 700 m east-west, 1.1 km north-south at 51° N.
  const square = (x: number, y: number) => ({
    type: 'Polygon',
    coordinates: [
      [
        [x, y],
        [x + 0.01, y],
        [x + 0.01, y + 0.01],
        [x, y + 0.01],
        [x, y],
      ],
    ],
  });

  // Three streets across the territory, ten houses along each (north side).
  const STREETS: [string, number][] = [
    ['Ahornweg', 51.002],
    ['Birkenweg', 51.005],
    ['Kastanienallee', 51.008],
  ];

  beforeAll(async () => {
    h = await startHarness();
    const [c] = await h.sql<{ id: string }>(`SELECT id FROM congregations`);
    congregationId = c.id;
    const user = async (
      login: string,
      role: 'publisher' | 'elder' | 'ministerial_servant',
      firstName: string,
    ) => {
      card[login] = await h.addPublisher({
        firstName,
        lastName: 'Тест',
        gender: 'brother',
        appointment: role,
        baptismDate: '2001-01-01',
      });
      return h.addUser({ login, role, publisherId: card[login] });
    };
    const keeper = await user('dkeeper', 'ministerial_servant', 'Хранитель');
    await user('dholder', 'publisher', 'Держатель');
    await user('dmember', 'publisher', 'Участник');
    await user('dstranger', 'publisher', 'Чужой');
    await h.sql(
      `INSERT INTO responsibilities (congregation_id, type, user_id) VALUES ($1, 'territory_servant', $2)`,
      [congregationId, keeper],
    );
    const [g1] = await h.sql<{ id: string }>(
      `INSERT INTO service_groups (congregation_id, name) VALUES ($1, 'Группа Д') RETURNING id`,
      [congregationId],
    );
    groupOne = g1.id;
    await h.sql(
      `UPDATE publishers SET service_group_id = $1 WHERE id = ANY($2::uuid[])`,
      [g1.id, [card.dholder, card.dmember]],
    );
    let no = 0;
    for (const [name, y] of STREETS) {
      no += 1;
      await h.sql(
        `INSERT INTO map_streets (congregation_id, street_no, name, kind, west, south, east, north, lines)
         VALUES ($1, $2, $3, 'minor_road', 7.0, $4, 7.01, $4, $5)`,
        [
          congregationId,
          no,
          name,
          y,
          JSON.stringify([
            [
              [7.0, y],
              [7.01, y],
            ],
          ]),
        ],
      );
      for (let i = 0; i < 10; i++) {
        await h.sql(
          `INSERT INTO map_houses (congregation_id, osm_id, lon, lat, area_m2) VALUES ($1, $2, $3, $4, 120)`,
          [congregationId, no * 100 + i, 7.0005 + i * 0.0009, y + 0.0002],
        );
      }
    }
    // A street and a house of the next territory: never in this one.
    await h.sql(
      `INSERT INTO map_houses (congregation_id, osm_id, lon, lat, area_m2) VALUES ($1, 999, 7.5, 51.5, 120)`,
      [congregationId],
    );
  });

  afterAll(async () => {
    await h.sql(`DELETE FROM map_houses`);
    await h.sql(`DELETE FROM map_streets`);
    await h?.close();
  });

  beforeEach(async () => {
    const r = await h.as('dkeeper').post('/territories/import/territories', {
      items: [{ number: 'D01', geometry: square(7, 51) }],
    });
    expect(r.status).toBe(201);
    await h.as('dkeeper').post('/territories/import/no-calls', {
      items: [
        { number: 'D01', address: 'Birkenweg 4', notedOn: '2026-01-10' },
        { number: 'D01', address: 'Musterstraße 1', notedOn: '2026-01-10' },
      ],
    });
    const [t] = await h.sql<{ id: string }>(
      `SELECT id FROM territories WHERE number = 'D01'`,
    );
    territoryId = t.id;
    expect((await h.as('dkeeper').post('/territories/verify')).status).toBe(
      200,
    );
  });

  afterEach(async () => {
    await h.sql(`DELETE FROM territory_street_marks`);
    await h.sql(`DELETE FROM territory_splits`);
    await h.sql(`DELETE FROM territory_settings`);
    await h.sql(`DELETE FROM territory_assignments`);
    await h.sql(`DELETE FROM territory_no_calls`);
    await h.sql(`DELETE FROM territory_shapes`);
    await h.sql(`DELETE FROM territories`);
  });

  type Street = {
    key: string;
    name: string;
    houses: number;
    walkedAt: string | null;
  };
  type Part = {
    n: number;
    houses: number;
    streets: Street[];
    noCalls?: { address: string }[];
  };
  type Division = {
    houses: number;
    walked: number;
    mayRedo: boolean;
    mayComplete: boolean;
    split: null | { id: string; parts: Part[]; byMe: boolean };
  };

  const give = async () => {
    const r = await h.as('dkeeper').post(`/territories/${territoryId}/assign`, {
      publisherId: card.dholder,
      forGroupId: groupOne,
    });
    expect(r.status).toBe(201);
    return r.body.id as string;
  };
  const division = async (who: string) =>
    (await h.as(who).get(`/territories/${territoryId}/division`))
      .body as Division;
  // «Own» unless asked: the first tests read the parts north to south.
  const divide = (
    who: string,
    parts: number,
    again = false,
    mode: 'own' | 'near' = 'own',
  ) =>
    h.as(who).post(`/territories/${territoryId}/division`, {
      parts,
      mode,
      ...(again ? { again } : {}),
    });

  it('comes back as the very division; journalled; twice is once', async () => {
    await give();
    expect((await divide('dholder', 2)).status).toBe(201);
    const made = (await division('dholder')).split!;
    const removed = await h
      .as('dholder')
      .delete(`/territories/divisions/${made.id}`);
    expect(removed.status).toBe(200);
    expect((removed.body as Division).split).toBeNull();
    const back = await h
      .as('dholder')
      .post(`/territories/divisions/${made.id}/restore`);
    expect(back.status).toBe(201);
    expect((back.body as Division).split).toMatchObject({
      id: made.id,
      parts: made.parts,
    });
    expect(
      (await h.as('dholder').post(`/territories/divisions/${made.id}/restore`))
        .status,
    ).toBe(201);
    const restored = (
      (await h.as('admin').get('/journal?entityType=territory&limit=200'))
        .body as { items: { detail: Record<string, unknown> | null }[] }
    ).items.filter((i) => i.detail?.split === 'restored');
    expect(restored).toHaveLength(1);
  });

  it('refused once divided again, and for someone who does not see it', async () => {
    await give();
    expect((await divide('dholder', 2)).status).toBe(201);
    const first = (await division('dholder')).split!;
    await h.as('dholder').delete(`/territories/divisions/${first.id}`);
    expect(
      (
        await h
          .as('dstranger')
          .post(`/territories/divisions/${first.id}/restore`)
      ).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await divide('dholder', 3)).status).toBe(201);
    const again = await h
      .as('dholder')
      .post(`/territories/divisions/${first.id}/restore`);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('TERRITORY_SPLIT_EXISTS');
    expect((await division('dholder')).split!.parts).toHaveLength(3);
  });

  it('a kept division does not stop dividing again', async () => {
    await give();
    expect((await divide('dholder', 2)).status).toBe(201);
    const first = (await division('dholder')).split!;
    await h.as('dholder').delete(`/territories/divisions/${first.id}`);
    expect((await divide('dholder', 2)).status).toBe(201);
  });
});
