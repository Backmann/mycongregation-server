import { Harness, startHarness } from './harness';

/**
 * The repertoire of our own speakers, kept by the talk coordinator
 * (1 December 2026): one narrow route that writes only that list, for the
 * same people who keep the guest speakers; journalled; a brother removed
 * from the congregation has none to keep.
 */
describe('our speakers: the repertoire the coordinator keeps (real database)', () => {
  let h: Harness;
  let brother = '';
  let coordinatorUser = '';

  beforeAll(async () => {
    h = await startHarness();
    brother = await h.addPublisher({
      firstName: 'Йонас',
      lastName: 'Вебер',
      gender: 'brother',
      capabilities: { public_talk_speaker: true },
    });
    coordinatorUser = await h.addUser({
      login: 'talks.coordinator',
      role: 'elder',
    });
    await h.addUser({ login: 'plain.elder', role: 'elder' });
    await h.addUser({ login: 'plain.publisher', role: 'publisher' });
    const [{ congregation_id: tenant }] = await h.sql<{
      congregation_id: string;
    }>(`SELECT congregation_id FROM publishers WHERE id = $1`, [brother]);
    await h.sql(
      `INSERT INTO responsibilities (congregation_id, type, user_id) VALUES ($1, 'public_talk_coordinator', $2)`,
      [tenant, coordinatorUser],
    );
  });
  afterAll(async () => {
    await h?.close();
  });

  const stored = async () =>
    (
      await h.sql<{ n: number[] }>(
        `SELECT public_talk_numbers AS n FROM publishers WHERE id = $1`,
        [brother],
      )
    )[0].n;

  it('the coordinator sets the whole list: once each, in order — and it is journalled', async () => {
    const r = await h
      .as('talks.coordinator')
      .put(`/our-speakers/${brother}/talks`, {
        talkNumbers: [103, 12, 48, 12],
      });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      publisherId: brother,
      talkNumbers: [12, 48, 103],
    });
    expect(await stored()).toEqual([12, 48, 103]);
    const journal = await h.sql<{ fields: string[] }>(
      `SELECT changed_fields AS fields FROM audit_logs
        WHERE entity_type = 'publisher' AND entity_id = $1 AND action = 'UPDATE'`,
      [brother],
    );
    expect(journal.map((j) => j.fields)).toContainEqual(['publicTalkNumbers']);
    // The same list again changes nothing and writes no second entry.
    await h.as('talks.coordinator').put(`/our-speakers/${brother}/talks`, {
      talkNumbers: [48, 12, 103],
    });
    const again = await h.sql(
      `SELECT 1 FROM audit_logs WHERE entity_type = 'publisher' AND entity_id = $1 AND action = 'UPDATE'`,
      [brother],
    );
    expect(again).toHaveLength(journal.length);
  });

  it('it writes the list and nothing else of the card', async () => {
    const before = await h.sql<{ first_name: string; capabilities: unknown }>(
      `SELECT first_name, capabilities FROM publishers WHERE id = $1`,
      [brother],
    );
    const r = await h
      .as('talks.coordinator')
      .put(`/our-speakers/${brother}/talks`, {
        talkNumbers: [7],
        firstName: 'Другое',
        capabilities: {},
      });
    expect(r.status).toBe(400);
    const after = await h.sql(
      `SELECT first_name, capabilities FROM publishers WHERE id = $1`,
      [brother],
    );
    expect(after).toEqual(before);
  });

  it('an empty list empties it; numbers outside the catalogue range (1..999) are refused', async () => {
    expect(
      (
        await h
          .as('admin')
          .put(`/our-speakers/${brother}/talks`, { talkNumbers: [] })
      ).status,
    ).toBe(200);
    expect(await stored()).toEqual([]);
    for (const bad of [[0], [1000], [1.5], ['12']]) {
      const r = await h
        .as('admin')
        .put(`/our-speakers/${brother}/talks`, { talkNumbers: bad });
      expect(r.status).toBe(400);
    }
  });

  it('a talk numbered above 300 is kept, as the catalogue allows up to 999', async () => {
    const r = await h
      .as('admin')
      .put(`/our-speakers/${brother}/talks`, { talkNumbers: [12, 512] });
    expect(r.status).toBe(200);
    expect(await stored()).toEqual([12, 512]);
  });

  it('a save from a list that changed meanwhile is refused, not laid over it', async () => {
    await h
      .as('admin')
      .put(`/our-speakers/${brother}/talks`, { talkNumbers: [12, 48] });
    // Another phone removed №48 a moment ago.
    await h.as('talks.coordinator').put(`/our-speakers/${brother}/talks`, {
      talkNumbers: [12],
      previous: [48, 12],
    });
    expect(await stored()).toEqual([12]);
    // This phone still started from [12, 48] and adds №103.
    const late = await h.as('admin').put(`/our-speakers/${brother}/talks`, {
      talkNumbers: [12, 48, 103],
      previous: [12, 48],
    });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('REPERTOIRE_CHANGED');
    expect(await stored()).toEqual([12]);
  });

  it('nobody else keeps it: an elder without the responsibility, a publisher', async () => {
    for (const login of ['plain.elder', 'plain.publisher']) {
      const r = await h
        .as(login)
        .put(`/our-speakers/${brother}/talks`, { talkNumbers: [12] });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('NEEDS_RESPONSIBILITY');
    }
  });

  it('a brother no longer in the congregation has no repertoire to keep', async () => {
    const gone = await h.addPublisher({
      firstName: 'Ушёл',
      lastName: 'Давно',
      gender: 'brother',
    });
    await h.sql(`UPDATE publishers SET removed_at = now() WHERE id = $1`, [
      gone,
    ]);
    const r = await h
      .as('admin')
      .put(`/our-speakers/${gone}/talks`, { talkNumbers: [12] });
    expect(r.status).toBe(404);
  });
});
