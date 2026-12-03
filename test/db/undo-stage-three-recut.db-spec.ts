import { Harness, startHarness } from './harness';

/**
 * Undo stage 3 (3 December 2026, R-11), on the real database: a proposal
 * of the re-cutting draft and a business of a business territory, removed,
 * come back as the very rows — the brothers' remarks with the proposal, the
 * marks with the business — and are refused where they no longer fit.
 */
describe('undo stage 3: re-cutting proposals and businesses (real database)', () => {
  let h: Harness;
  let congregationId = '';
  const ids: Record<string, string> = {};

  const rect = (x0: number, x1: number) => ({
    type: 'Polygon',
    coordinates: [
      [
        [x0, 51],
        [x1, 51],
        [x1, 51.009],
        [x0, 51.009],
        [x0, 51],
      ],
    ],
  });
  const view = async () =>
    (await h.as('keeper').get('/territory-recut')).body as {
      proposals: { id: string; remarks?: unknown[] }[];
    };
  /** The territory section's journal entries whose facts carry `key`. */
  const journal = async (key: string, value?: string) =>
    (
      (await h.as('admin').get('/journal?entityType=territory&limit=200'))
        .body as {
        items: { action: string; detail: Record<string, unknown> | null }[];
      }
    ).items.filter(
      (i) =>
        i.detail &&
        key in i.detail &&
        (value === undefined || i.detail[key] === value),
    );

  beforeAll(async () => {
    h = await startHarness();
    const [c] = await h.sql<{ id: string }>(`SELECT id FROM congregations`);
    congregationId = c.id;
    const card = (firstName: string, appointment: string) =>
      h.addPublisher({
        firstName,
        lastName: 'Тест',
        gender: 'brother',
        appointment,
        baptismDate: '2001-01-01',
      });
    const keeper = await h.addUser({
      login: 'keeper',
      role: 'ministerial_servant',
      publisherId: await card('Хранитель', 'ministerial_servant'),
    });
    const overseer = await h.addUser({
      login: 'overseer',
      role: 'elder',
      publisherId: await card('Служебный', 'elder'),
    });
    await h.addUser({
      login: 'plain',
      role: 'publisher',
      publisherId: await card('Простой', 'publisher'),
    });
    await h.sql(
      `INSERT INTO responsibilities (congregation_id, type, user_id)
       VALUES ($1, 'territory_servant', $2), ($1, 'secretary', $3)`,
      [congregationId, keeper, overseer],
    );
    const r = await h.as('keeper').post('/territories/import/territories', {
      items: [
        { number: 'S1', locality: 'Hamm', geometry: rect(7.03, 7.04) },
        { number: 'S2', locality: 'Hamm', geometry: rect(7.04, 7.05) },
        { number: 'S3', locality: 'Hamm', geometry: rect(7.05, 7.06) },
        { number: 'Shop', locality: 'Hamm', geometry: rect(7.3, 7.31) },
      ],
    });
    expect(r.status).toBe(201);
    expect((await h.as('keeper').post('/territories/verify')).status).toBe(200);
    for (const row of await h.sql<{ id: string; number: string }>(
      `SELECT id, number FROM territories`,
    ))
      ids[row.number] = row.id;
    await h.sql(`UPDATE territories SET category = 'business' WHERE id = $1`, [
      ids.Shop,
    ]);
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a removed proposal comes back with its remarks; journalled; twice is once', async () => {
    const made = await h.as('keeper').post('/territory-recut/proposals', {
      kind: 'merge',
      territoryIds: [ids.S1, ids.S2],
      keepId: ids.S1,
    });
    expect([made.status, made.body.code]).toEqual([201, undefined]);
    const [{ id }] = (await view()).proposals;
    expect(
      (
        await h.as('overseer').put(`/territory-recut/proposals/${id}/remark`, {
          ok: false,
          text: 'Граница по реке',
        })
      ).status,
    ).toBeLessThan(300);

    expect(
      (await h.as('keeper').delete(`/territory-recut/proposals/${id}`)).status,
    ).toBe(200);
    expect((await view()).proposals).toEqual([]);
    // Gone from the view, the hold-back and the history alike.
    const back = await h
      .as('keeper')
      .post(`/territory-recut/proposals/${id}/restore`);
    expect(back.status).toBeLessThan(300);
    expect((await view()).proposals.map((p) => p.id)).toEqual([id]);
    const [remark] = await h.sql<{ text: string }>(
      `SELECT text FROM territory_recut_remarks WHERE proposal_id = $1`,
      [id],
    );
    expect(remark.text).toBe('Граница по реке');
    expect(
      (await h.as('keeper').post(`/territory-recut/proposals/${id}/restore`))
        .status,
    ).toBeLessThan(300);
    const lines = (await journal('recut', 'proposal')).map((r) => r.action);
    expect(lines.filter((a) => a === 'RESTORE')).toHaveLength(1);
    await h.as('keeper').delete(`/territory-recut/proposals/${id}`);
  });

  it('refused: its territory taken into another proposal since, or put away; not for a publisher', async () => {
    const made = await h.as('keeper').post('/territory-recut/proposals', {
      kind: 'merge',
      territoryIds: [ids.S2, ids.S3],
      keepId: ids.S2,
    });
    expect([made.status, made.body.code]).toEqual([201, undefined]);
    const [{ id }] = (await view()).proposals;
    await h.as('keeper').delete(`/territory-recut/proposals/${id}`);
    expect(
      (await h.as('plain').post(`/territory-recut/proposals/${id}/restore`))
        .status,
    ).toBe(403);

    const other = await h.as('keeper').post('/territory-recut/proposals', {
      kind: 'merge',
      territoryIds: [ids.S3, ids.S2],
      keepId: ids.S3,
    });
    expect(other.status).toBe(201);
    const taken = await h
      .as('keeper')
      .post(`/territory-recut/proposals/${id}/restore`);
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('TERRITORY_IN_PROPOSAL');
    const [{ id: otherId }] = (await view()).proposals;
    await h.as('keeper').delete(`/territory-recut/proposals/${otherId}`);

    await h.sql(`UPDATE territories SET archived_at = now() WHERE id = $1`, [
      ids.S3,
    ]);
    const gone = await h
      .as('keeper')
      .post(`/territory-recut/proposals/${id}/restore`);
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe('TERRITORY_RECUT_GONE');
    await h.sql(`UPDATE territories SET archived_at = NULL WHERE id = $1`, [
      ids.S3,
    ]);
  });

  it('a kept approved join holds nothing back', async () => {
    const made = await h.as('keeper').post('/territory-recut/proposals', {
      kind: 'merge',
      territoryIds: [ids.S1, ids.S2],
      keepId: ids.S1,
    });
    expect([made.status, made.body.code]).toEqual([201, undefined]);
    const [{ id }] = (await view()).proposals;
    await h.sql(
      `UPDATE territory_recut_proposals SET approved_at = now(), hold_ids = $2 WHERE id = $1`,
      [id, [ids.S2]],
    );
    const pub = await h.addPublisher({
      firstName: 'Берущий',
      lastName: 'Тест',
    });
    await h.as('keeper').delete(`/territory-recut/proposals/${id}`);
    const given = await h
      .as('keeper')
      .post(`/territories/${ids.S2}/assign`, { publisherId: pub });
    expect(given.status).toBe(201);
    await h.sql(`DELETE FROM territory_assignments WHERE territory_id = $1`, [
      ids.S2,
    ]);
  });

  it('a decision taken while it was removed does not come back with it; nor a hold on a territory given out since', async () => {
    const made = await h.as('keeper').post('/territory-recut/proposals', {
      kind: 'merge',
      territoryIds: [ids.S1, ids.S2],
      keepId: ids.S1,
    });
    expect([made.status, made.body.code]).toEqual([201, undefined]);
    const [{ id }] = (await view()).proposals;
    await h.as('keeper').delete(`/territory-recut/proposals/${id}`);
    expect(
      (await h.as('overseer').post('/territory-recut/approve', { queue: 1 }))
        .status,
    ).toBeLessThan(300);
    const [kept] = await h.sql<{ approved_at: Date | null }>(
      `SELECT approved_at FROM territory_recut_proposals WHERE id = $1`,
      [id],
    );
    expect(kept.approved_at).toBeNull();

    // Approved and holding S2; S2 given out while it is removed.
    await h.sql(
      `UPDATE territory_recut_proposals SET approved_at = now(), hold_ids = $2 WHERE id = $1`,
      [id, [ids.S2]],
    );
    const pub = await h.addPublisher({ firstName: 'Второй', lastName: 'Тест' });
    expect(
      (
        await h
          .as('keeper')
          .post(`/territories/${ids.S2}/assign`, { publisherId: pub })
      ).status,
    ).toBe(201);
    expect(
      (await h.as('keeper').post(`/territory-recut/proposals/${id}/restore`))
        .status,
    ).toBeLessThan(300);
    const [back] = await h.sql<{ hold_ids: string[] }>(
      `SELECT hold_ids FROM territory_recut_proposals WHERE id = $1`,
      [id],
    );
    expect(back.hold_ids).toEqual([]);
    await h.sql(`DELETE FROM territory_assignments WHERE territory_id = $1`, [
      ids.S2,
    ]);
    await h.as('keeper').delete(`/territory-recut/proposals/${id}`);
  });

  it('a cut whose new number another proposal took meanwhile stays removed; and only right after the removal', async () => {
    const cut = await h.as('keeper').post('/territory-recut/proposals', {
      kind: 'cut',
      territoryIds: [ids.S1],
      lines: [
        {
          points: [
            [7.035, 50.99],
            [7.035, 51.02],
          ],
        },
      ],
      keep: 0,
      numbers: ['S1a'],
    });
    expect([cut.status, cut.body.code]).toEqual([201, undefined]);
    const [{ id }] = (await view()).proposals;
    await h.as('keeper').delete(`/territory-recut/proposals/${id}`);
    const other = await h.as('keeper').post('/territory-recut/proposals', {
      kind: 'cut',
      territoryIds: [ids.S3],
      lines: [
        {
          points: [
            [7.055, 50.99],
            [7.055, 51.02],
          ],
        },
      ],
      keep: 0,
      numbers: ['S1a'],
    });
    expect([other.status, other.body.code]).toEqual([201, undefined]);
    const taken = await h
      .as('keeper')
      .post(`/territory-recut/proposals/${id}/restore`);
    expect([taken.status, taken.body.code]).toEqual([
      409,
      'TERRITORY_NUMBER_TWICE',
    ]);
    const [{ id: otherId }] = (await view()).proposals;
    await h.as('keeper').delete(`/territory-recut/proposals/${otherId}`);

    await h.sql(
      `UPDATE territory_recut_proposals SET deleted_at = now() - interval '11 minutes' WHERE id = $1`,
      [id],
    );
    const late = await h
      .as('keeper')
      .post(`/territory-recut/proposals/${id}/restore`);
    expect([late.status, late.body.code]).toEqual([
      409,
      'TERRITORY_RECUT_UNDO_EXPIRED',
    ]);
  });

  it('a business taken off the list comes back; refused when the place is listed again', async () => {
    const add = await h
      .as('keeper')
      .post(`/territories/${ids.Shop}/businesses`, {
        items: [{ name: 'Bäckerei', kind: 'bakery' }],
      });
    expect(add.status).toBeLessThan(300);
    const [b] = await h.sql<{ id: string }>(
      `SELECT id FROM territory_businesses WHERE name = 'Bäckerei'`,
    );
    const list = async () =>
      (
        (await h.as('keeper').get(`/territories/${ids.Shop}/businesses`))
          .body as { items: { id: string }[] }
      ).items.map((i) => i.id);
    expect(
      (await h.as('keeper').delete(`/territories/businesses/${b.id}`)).status,
    ).toBe(200);
    expect(await list()).not.toContain(b.id);
    const back = await h
      .as('keeper')
      .post(`/territories/businesses/${b.id}/restore`);
    expect(back.status).toBeLessThan(300);
    expect(back.body).toEqual({ restored: true });
    expect(await list()).toContain(b.id);
    expect(
      (await h.as('keeper').post(`/territories/businesses/${b.id}/restore`))
        .body,
    ).toEqual({ restored: false });
    expect((await journal('businessRestored')).length).toBe(1);

    // From the map: the same place listed again since — the new one stands.
    await h.sql(`UPDATE territory_businesses SET osm_id = 4242 WHERE id = $1`, [
      b.id,
    ]);
    await h.as('keeper').delete(`/territories/businesses/${b.id}`);
    await h.sql(
      `INSERT INTO territory_businesses (congregation_id, territory_id, osm_id, name, kind)
       VALUES ($1, $2, 4242, 'Bäckerei', 'bakery')`,
      [congregationId, ids.Shop],
    );
    const again = await h
      .as('keeper')
      .post(`/territories/businesses/${b.id}/restore`);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('TERRITORY_BUSINESS_BACK_ALREADY');
    expect(
      (await h.as('plain').post(`/territories/businesses/${b.id}/restore`))
        .status,
    ).toBe(403);
  });
});
