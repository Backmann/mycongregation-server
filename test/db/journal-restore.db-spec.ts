import { Harness, startHarness } from './harness';

/**
 * «Вернуть» for a deletion in the journal (3 December 2026, undo R-03):
 * offered on the last deletion of a row the database still keeps; the
 * restore's own rules are asked in a dry run, so the sheet says «нельзя,
 * потому что…» before the button is pressed; a deletion taken back is
 * marked with when.
 */
describe('journal: bringing back a deletion (real database)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  type Entry = {
    id: string;
    action: string;
    entityId: string;
    canRevert: boolean;
    restoredAt: string | null;
    restoreRefusal?: { reason: string };
  };
  const deletionsOf = async (id: string): Promise<string[]> =>
    (
      await h.sql<{ id: string }>(
        `SELECT id FROM audit_logs WHERE entity_id = $1 AND action = 'DELETE'
          ORDER BY created_at`,
        [id],
      )
    ).map((r) => r.id);
  const page = async (query = ''): Promise<Entry[]> => {
    const res = await h.as('admin').get(`/journal?limit=200${query}`);
    expect(res.status).toBe(200);
    return (res.body as { items: Entry[] }).items;
  };
  const plan = async (log: string) =>
    (await h.as('admin').get(`/journal/${log}/revert`)).body as {
      supported: boolean;
      reason?: string;
    };
  const absence = async () => {
    const publisherId = await h.addPublisher({
      firstName: 'Возврат',
      lastName: 'Журнал',
    });
    const made = await h.as('admin').post('/absences', {
      publisherId,
      startDate: '2099-04-01',
      endDate: '2099-04-05',
    });
    expect(made.status).toBe(201);
    return (made.body as { id: string }).id;
  };

  it('brings a deleted absence back, marks the deletion, and offers the next one only', async () => {
    const id = await absence();
    expect((await h.as('admin').delete(`/absences/${id}`)).status).toBe(204);
    const [first] = await deletionsOf(id);

    const offered = await page('&restorable=1');
    expect(offered.map((e) => e.id)).toContain(first);
    expect(offered.every((e) => e.action === 'DELETE' && e.canRevert)).toBe(
      true,
    );
    expect(await plan(first)).toMatchObject({ supported: true });

    const done = await h.as('admin').post(`/journal/${first}/revert`, {});
    expect(done.status).toBeLessThan(300);
    const [row] = await h.sql<{ deleted_at: Date | null }>(
      `SELECT deleted_at FROM absences WHERE id = $1`,
      [id],
    );
    expect(row.deleted_at).toBeNull();

    // Back: the deletion is marked, no longer offered, and says why.
    const after = (await page()).find((e) => e.id === first);
    expect(after).toMatchObject({ canRevert: false });
    expect(after?.restoredAt).toEqual(expect.any(String));
    expect((await page('&restorable=1')).map((e) => e.id)).not.toContain(first);
    expect(await plan(first)).toMatchObject({
      supported: false,
      reason: 'notLatest',
    });

    // Deleted again: only the newer deletion brings it back.
    expect((await h.as('admin').delete(`/absences/${id}`)).status).toBe(204);
    const [, second] = await deletionsOf(id);
    expect(await plan(first)).toMatchObject({ reason: 'notLatest' });
    expect(await plan(second)).toMatchObject({ supported: true });
    const ids = (await page('&restorable=1')).map((e) => e.id);
    expect(ids).toContain(second);
    expect(ids).not.toContain(first);
  });

  it('says «gone» once the row lives again or is erased, and nothing is offered', async () => {
    const id = await absence();
    expect((await h.as('admin').delete(`/absences/${id}`)).status).toBe(204);
    const [log] = await deletionsOf(id);
    // Back by some other way that left no line: living, so nothing to offer.
    await h.sql(`UPDATE absences SET deleted_at = NULL WHERE id = $1`, [id]);
    expect(await plan(log)).toMatchObject({ supported: false, reason: 'gone' });
    expect((await page('&restorable=1')).map((e) => e.id)).not.toContain(log);
    await h.sql(`DELETE FROM absences WHERE id = $1`, [id]);
    expect(await plan(log)).toMatchObject({ supported: false, reason: 'gone' });
    expect((await page('&restorable=1')).map((e) => e.id)).not.toContain(log);
    expect(
      (await h.as('admin').post(`/journal/${log}/revert`, {})).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it("gives the restore's own refusal before anything is written: a reminder raised again", async () => {
    const [{ congregation_id: cong }] = await h.sql<{
      congregation_id: string;
    }>(`SELECT congregation_id FROM users LIMIT 1`);
    const [{ id }] = await h.sql<{ id: string }>(
      `INSERT INTO elder_tasks (congregation_id, title, kind, kind_period)
       VALUES ($1, 'Напоминание', 'probe_kind', '2099-01') RETURNING id`,
      [cong],
    );
    expect((await h.as('admin').delete(`/tasks/${id}`)).status).toBeLessThan(
      300,
    );
    const [log] = await deletionsOf(id);
    expect(await plan(log)).toMatchObject({ supported: true });

    // The app raises the same turn again: the old one may not come back.
    await h.sql(
      `INSERT INTO elder_tasks (congregation_id, title, kind, kind_period)
       VALUES ($1, 'Напоминание', 'probe_kind', '2099-01')`,
      [cong],
    );
    expect(await plan(log)).toMatchObject({
      supported: false,
      reason: 'TASK_RAISED_AGAIN',
      refusal: { status: 409, body: { code: 'TASK_RAISED_AGAIN' } },
    });
    // Not offered, and the entry says why instead of a button.
    expect((await page('&restorable=1')).map((e) => e.id)).not.toContain(log);
    expect((await page()).find((e) => e.id === log)).toMatchObject({
      canRevert: false,
      restoreRefusal: { reason: 'TASK_RAISED_AGAIN' },
    });
    expect(
      (await h.as('admin').post(`/journal/${log}/revert`, {})).status,
    ).toBeGreaterThanOrEqual(400);
    const [row] = await h.sql<{ deleted_at: Date | null }>(
      `SELECT deleted_at FROM elder_tasks WHERE id = $1`,
      [id],
    );
    expect(row.deleted_at).not.toBeNull();
  });

  it('is for the administrator only', async () => {
    const id = await absence();
    expect((await h.as('admin').delete(`/absences/${id}`)).status).toBe(204);
    const [log] = await deletionsOf(id);
    await h.addUser({ login: 'journal.elder', role: 'elder' });
    const res = await h.as('journal.elder').post(`/journal/${log}/revert`, {});
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
