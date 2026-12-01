import { Harness, startHarness } from './harness';

/**
 * The elders' agenda left the application (Lionel, 1 December 2026): the
 * questions are written by the coordinator outside it. The meeting stays as
 * an appointment, the tasks stay, and the area «care» is gone with it.
 */
describe('the elders agenda is gone; the meeting and the tasks stay (real database)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('no table keeps a question', async () => {
    const [{ t }] = await h.sql<{ t: string | null }>(
      `SELECT to_regclass('public.elders_meeting_items')::text AS t`,
    );
    expect(t).toBeNull();
    const cols = await h.sql(
      `SELECT 1 FROM information_schema.columns
        WHERE table_name = 'elders_meetings' AND column_name = 'minute_taker_publisher_id'`,
    );
    expect(cols).toHaveLength(0);
  });

  it('a meeting is still arranged and announced — day, hour, place', async () => {
    const made = await h.as('admin').post('/tasks/meetings', {
      date: '2083-05-12',
      startTime: '19:00',
      placeText: 'У координатора',
    });
    expect(made.status).toBe(201);
    const id = (made.body as { id: string }).id;
    expect(made.body).not.toHaveProperty('minuteTakerPublisherId');
    expect(
      (await h.as('admin').post(`/tasks/meetings/${id}/approve`)).status,
    ).toBeLessThan(300);
    const rights = await h.as('admin').get(`/tasks/meetings/${id}/rights`);
    expect(rights.body).toEqual({ mayBuild: true });
  });

  it('a phone not yet updated, still sending a minute-taker, can save its meeting', async () => {
    const r = await h.as('admin').post('/tasks/meetings', {
      date: '2083-07-14',
      minuteTakerPublisherId: '0f2b4c62-1f7d-4a1e-9d33-2b9b3c5d7e11',
    });
    expect(r.status).toBe(201);
    expect(r.body).not.toHaveProperty('minuteTakerPublisherId');
  });

  it('nothing answers for questions any more', async () => {
    const m = await h
      .as('admin')
      .post('/tasks/meetings', { date: '2083-06-09' });
    const id = (m.body as { id: string }).id;
    for (const r of [
      await h.as('admin').get(`/tasks/meetings/${id}/items`),
      await h.as('admin').post(`/tasks/meetings/${id}/items`, { title: 'x' }),
      await h.as('admin').post(`/tasks/meetings/${id}/close`, {}),
    ]) {
      expect(r.status).toBe(404);
    }
  });

  it('a task in «care» is refused; the other areas are taken', async () => {
    const refused = await h
      .as('admin')
      .post('/tasks', { title: 'Навестить', area: 'care' });
    expect(refused.status).toBe(400);
    const taken = await h
      .as('admin')
      .post('/tasks', { title: 'Проверить счета', area: 'accounts' });
    expect(taken.status).toBe(201);
  });
});
