import { Harness, startHarness } from './harness';

/**
 * A brother taken off the list keeps his place on a task while he is gone
 * (4 December 2026, review of the TypeORM 1.x upgrade): «Удалить» on a card
 * is undone with «Отменить», and he must come back to his tasks. TypeORM 1.x
 * compares a many-to-many with its soft-deleted rows on save, so an edit of
 * the title alone dropped his link — 0.3 never saw it.
 */
describe('a removed brother keeps his place on a task (real database)', () => {
  let h: Harness;
  const card: Record<string, string> = {};
  const links = async (taskId: string) =>
    (
      await h.sql<{ id: string }>(
        `SELECT publisher_id AS id FROM elder_task_assignees WHERE task_id = $1 ORDER BY 1`,
        [taskId],
      )
    ).map((r) => r.id);

  beforeAll(async () => {
    h = await startHarness();
    for (const name of ['stays', 'leaves', 'added']) {
      card[name] = await h.addPublisher({
        firstName: name,
        lastName: 'Тест',
        baptismDate: '2001-01-01',
        appointment: 'ministerial_servant',
      });
    }
  });
  afterAll(async () => {
    await h?.close();
  });

  it('an edit of the words, and one of the brothers, keep his link; «Отменить» brings him back to it', async () => {
    const made = await h.as('admin').post('/tasks', {
      title: 'Задача',
      assigneeKind: 'people',
      assigneePublisherIds: [card.stays, card.leaves],
    });
    expect(made.status).toBe(201);
    const id = made.body.id as string;

    const gone = await h
      .as('admin')
      .post(`/publishers/${card.leaves}/remove`, { reason: 'moved' });
    expect([200, 201]).toContain(gone.status);
    const [{ deleted }] = await h.sql<{ deleted: string | null }>(
      `SELECT deleted_at AS deleted FROM publishers WHERE id = $1`,
      [card.leaves],
    );
    expect(deleted).not.toBeNull();

    // The words alone.
    const words = await h
      .as('admin')
      .patch(`/tasks/${id}`, { title: 'Задача, правка' });
    expect(words.status).toBe(200);
    expect(await links(id)).toEqual([card.stays, card.leaves].sort());

    // The brothers the form can see: one added. The one it cannot see stays.
    const names = await h.as('admin').patch(`/tasks/${id}`, {
      assigneeKind: 'people',
      assigneePublisherIds: [card.stays, card.added],
    });
    expect(names.status).toBe(200);
    expect(await links(id)).toEqual(
      [card.stays, card.leaves, card.added].sort(),
    );

    const back = await h.as('admin').post(`/publishers/${card.leaves}/restore`);
    expect([200, 201]).toContain(back.status);
    const view = await h.as('admin').get('/tasks?status=open');
    const task = (
      view.body as { id: string; members: { id: string }[] }[]
    ).find((t) => t.id === id)!;
    expect(task.members.map((m) => m.id).sort()).toEqual(
      [card.stays, card.leaves, card.added].sort(),
    );
  });
  it('switching the task to a body clears the names, the removed brother with them', async () => {
    const made = await h.as('admin').post('/tasks', {
      title: 'Задача 2',
      assigneeKind: 'people',
      assigneePublisherIds: [card.stays, card.added],
    });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    const gone = await h
      .as('admin')
      .post(`/publishers/${card.added}/remove`, { reason: 'moved' });
    expect([200, 201]).toContain(gone.status);

    const later = await h
      .as('admin')
      .patch(`/tasks/${id}`, { dueDate: '2030-01-15' });
    expect(later.status).toBe(200);
    expect(await links(id)).toEqual([card.stays, card.added].sort());

    const body = await h
      .as('admin')
      .patch(`/tasks/${id}`, { assigneeKind: 'service_committee' });
    expect(body.status).toBe(200);
    expect(await links(id)).toEqual([]);
  });
  it('moved from names to an office, with no names left, the task is no longer his', async () => {
    const one = await h.addPublisher({
      firstName: 'once',
      lastName: 'Тест',
      baptismDate: '2001-01-01',
      appointment: 'ministerial_servant',
    });
    const made = await h.as('admin').post('/tasks', {
      title: 'Задача 3',
      assigneeKind: 'people',
      assigneePublisherIds: [card.stays, one],
    });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    const gone = await h
      .as('admin')
      .post(`/publishers/${one}/remove`, { reason: 'moved' });
    expect([200, 201]).toContain(gone.status);

    const moved = await h.as('admin').patch(`/tasks/${id}`, {
      recipients: [{ kind: 'responsibility', responsibility: 'secretary' }],
    });
    expect(moved.status).toBe(200);
    expect(await links(id)).toEqual([]);
  });
});
