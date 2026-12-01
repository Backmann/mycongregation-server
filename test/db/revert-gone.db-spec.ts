import { Harness, startHarness } from './harness';

/**
 * «Вернуть» in the journal is offered only while the row is there (29
 * November 2026): a deleted row, or one the retention rules erased (R-20),
 * has nothing to put a value back into — pressed, it only answered «not
 * found».
 */
describe('journal: no «Вернуть» for a row that is gone (real database)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  const lastEdit = async (id: string) =>
    (
      await h.sql<{ id: string }>(
        `SELECT id FROM audit_logs WHERE entity_id = $1 AND action = 'UPDATE'
          ORDER BY created_at DESC LIMIT 1`,
        [id],
      )
    )[0].id;

  it('offers it while the row is there, and not once it is deleted or erased', async () => {
    const publisherId = await h.addPublisher({
      firstName: 'Откат',
      lastName: 'Тест',
    });
    const made = await h.as('admin').post('/absences', {
      publisherId,
      startDate: '2099-03-01',
      endDate: '2099-03-05',
    });
    expect(made.status).toBe(201);
    const id = (made.body as { id: string }).id;
    const edited = await h
      .as('admin')
      .patch(`/absences/${id}`, { endDate: '2099-03-09' });
    expect(edited.status).toBe(200);
    const log = await lastEdit(id);
    const plan = async () =>
      (await h.as('admin').get(`/journal/${log}/revert`)).body as {
        supported: boolean;
        reason?: string;
      };

    expect(await plan()).toMatchObject({ supported: true });

    expect((await h.as('admin').delete(`/absences/${id}`)).status).toBe(204);
    expect(await plan()).toMatchObject({ supported: false, reason: 'gone' });

    await h.sql(`DELETE FROM absences WHERE id = $1`, [id]);
    expect(await plan()).toMatchObject({ supported: false, reason: 'gone' });
  });
});
