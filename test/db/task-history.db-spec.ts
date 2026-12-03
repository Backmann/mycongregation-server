import { Harness, startHarness } from './harness';

/**
 * «История» under a task on the wide screen (3 December 2026): who set it and
 * what changed, from the journal — for every elder, not only the
 * administrators who may open the journal; never a word of the task.
 */
describe('a task’s own history (real database)', () => {
  let h: Harness;
  let taskId = '';

  beforeAll(async () => {
    h = await startHarness();
    const card = await h.addPublisher({
      firstName: 'Ист',
      lastName: 'Старейшина',
      appointment: 'elder',
    });
    await h.addUser({ login: 'hist.elder', role: 'elder', publisherId: card });
    await h.addUser({ login: 'hist.pub', role: 'publisher' });
    const made = await h
      .as('admin')
      .post('/tasks', { title: 'Секретное слово', area: 'other' });
    expect(made.status).toBe(201);
    taskId = made.body.id;
    expect(
      (
        await h
          .as('hist.elder')
          .patch(`/tasks/${taskId}`, { dueDate: '2031-01-15' })
      ).status,
    ).toBe(200);
  });
  afterAll(async () => {
    await h?.close();
  });

  it('newest first: the change with its field and who made it, then the setting', async () => {
    const res = await h.as('hist.elder').get(`/tasks/${taskId}/history`);
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({
      action: 'UPDATE',
      fields: ['dueDate'],
      byApp: false,
    });
    expect(res.body[0].by).toContain('Старейшина');
    expect(res.body[res.body.length - 1]).toMatchObject({ action: 'CREATE' });
    // The words of the task are nowhere in it.
    expect(JSON.stringify(res.body)).not.toContain('Секретное');
  });

  it('a publisher may not; a task of nobody here is not found', async () => {
    expect(
      (await h.as('hist.pub').get(`/tasks/${taskId}/history`)).status,
    ).toBe(403);
    expect(
      (
        await h
          .as('hist.elder')
          .get('/tasks/00000000-0000-4000-8000-000000000001/history')
      ).status,
    ).toBe(404);
  });

  it('the setting stays after many changes; no login name for an account with no card', async () => {
    await h.addUser({ login: 'hist.nocard', role: 'elder' });
    for (let i = 0; i < 13; i++) {
      await h
        .as('hist.elder')
        .patch(`/tasks/${taskId}`, { dueTime: `1${i % 10}:00` });
    }
    const moved = await h
      .as('hist.nocard')
      .patch(`/tasks/${taskId}`, { dueTime: '09:30' });
    expect(moved.status).toBe(200);
    const res = await h.as('hist.elder').get(`/tasks/${taskId}/history`);
    expect(res.body).toHaveLength(12);
    expect(res.body[res.body.length - 1].action).toBe('CREATE');
    expect(res.body[0]).toMatchObject({ action: 'UPDATE', by: null });
    expect(JSON.stringify(res.body)).not.toContain('hist.nocard');
  });
});
