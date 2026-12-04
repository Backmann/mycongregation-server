import { Harness, startHarness } from './harness';

/**
 * Tasks for any work and anyone (R-12, 3 December 2026), against a real
 * database: recipients of five kinds, read from today's assignments; the doer
 * marks «Сделано» himself; one is enough, or each marks his own; the tasks
 * written before read exactly as they did.
 */
describe('task recipients and the doer’s «Сделано» (real database)', () => {
  let h: Harness;
  let cong: string;
  const card: Record<string, string> = {};
  let group: string;

  type View = {
    id: string;
    status: string;
    assigneeKind: string;
    completion: string;
    assignees: { id: string }[];
    members: { id: string }[];
    recipients: {
      kind: string;
      vacant?: boolean;
      members?: { id: string }[];
      publisher?: { id: string };
      name?: string | null;
      key: string;
      done: { by: string | null; at: string } | null;
    }[];
    progress: { done: number; of: number };
    myDone?: boolean;
    mine?: string[];
    doneById: string | null;
  };
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();
  const responsibility = (type: string, userId: string) =>
    h.sql(
      `INSERT INTO responsibilities (congregation_id, type, user_id) VALUES ($1, $2, $3)`,
      [cong, type, userId],
    );
  const person = async (
    login: string,
    over: Record<string, unknown> = {},
    role: 'elder' | 'ministerial_servant' | 'publisher' = 'ministerial_servant',
  ) => {
    card[login] = await h.addPublisher({
      firstName: login,
      lastName: 'Тест',
      baptismDate: '2001-01-01',
      appointment: role === 'publisher' ? undefined : role,
      ...over,
    });
    const user = await h.addUser({ login, role, publisherId: card[login] });
    return user;
  };
  const create = async (body: Record<string, unknown>): Promise<View> => {
    const r = await h.as('admin').post('/tasks', {
      title: 'Задача',
      area: 'other',
      ...body,
    });
    expect(r.status).toBe(201);
    return r.body as View;
  };
  const mine = async (who: string): Promise<View[]> => {
    const r = await h.as(who).get('/me/tasks');
    expect(r.status).toBe(200);
    return r.body as View[];
  };

  beforeAll(async () => {
    h = await startHarness();
    [{ cong }] = await h.sql<{ cong: string }>(
      `SELECT congregation_id AS cong FROM users LIMIT 1`,
    );
    // The committee: coordinator, secretary, service overseer.
    await responsibility(
      'body_coordinator',
      await person('coordinator', {}, 'elder'),
    );
    await responsibility('secretary', await person('secretary', {}, 'elder'));
    await responsibility(
      'service_overseer',
      await person('overseer', {}, 'elder'),
    );
    // An attendance recorder (a servant) and a sister holding the same office.
    await responsibility('attendance_recorder', await person('recorder'));
    await responsibility(
      'attendance_recorder',
      await person('sisterone', { gender: 'sister' }, 'publisher'),
    );
    // A group with an overseer and an assistant.
    await person('groupover', {}, 'elder');
    await person('groupassist');
    const g = await h.as('admin').post('/service-groups', { name: 'Группа Т' });
    expect(g.status).toBe(201);
    group = g.body.id;
    await h.sql(
      `UPDATE service_groups SET overseer_publisher_id = $1, assistant_publisher_id = $2 WHERE id = $3`,
      [card.groupover, card.groupassist, group],
    );
    await person('namedbro');
    await person('stranger');
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a task written the old way reads as before: no rows, the same people', async () => {
    const t = await create({
      assigneeKind: 'people',
      assigneePublisherIds: [card.namedbro],
    });
    expect(t.assigneeKind).toBe('people');
    expect(t.completion).toBe('any');
    expect(ids(t.members)).toEqual([card.namedbro]);
    expect(t.recipients).toEqual([
      {
        kind: 'publisher',
        publisher: expect.objectContaining({ id: card.namedbro }),
        key: `p:${card.namedbro}`,
        done: null,
      },
    ]);
    const rows = await h.sql(
      `SELECT 1 FROM elder_task_recipients WHERE task_id = $1`,
      [t.id],
    );
    expect(rows).toHaveLength(0);
  });

  it('five kinds at once, each read from today’s assignments; brothers only', async () => {
    const t = await create({
      recipients: [
        { kind: 'publisher', publisherId: card.namedbro },
        { kind: 'responsibility', responsibility: 'attendance_recorder' },
        { kind: 'service_group', serviceGroupId: group },
        { kind: 'service_committee' },
      ],
    });
    // The old fields still say what an old reader can understand.
    expect(t.assigneeKind).toBe('people');
    expect(ids(t.assignees)).toEqual([card.namedbro]);
    expect(t.recipients.map((r) => r.kind)).toEqual([
      'publisher',
      'responsibility',
      'service_group',
      'service_committee',
    ]);
    // The sister holding the same office is not reached through it (R-11).
    expect(ids(t.recipients[1].members!)).toEqual([card.recorder]);
    expect(t.recipients[2].name).toBe('Группа Т');
    expect(ids(t.recipients[2].members!)).toEqual(
      [card.groupover, card.groupassist].sort(),
    );
    expect(ids(t.members)).toEqual(
      [
        card.namedbro,
        card.recorder,
        card.groupover,
        card.groupassist,
        card.coordinator,
        card.secretary,
        card.overseer,
      ].sort(),
    );
    expect(ids(t.members)).not.toContain(card.sisterone);

    // The office changes hands: the task follows it, nobody edits it.
    await h.sql(
      `DELETE FROM responsibilities WHERE congregation_id = $1 AND type = 'attendance_recorder' AND user_id = (SELECT user_id FROM publishers WHERE id = $2)`,
      [cong, card.recorder],
    );
    const after = (await mine('coordinator')).find((x) => x.id === t.id)!;
    expect(after.recipients[1].vacant).toBe(true);
    // Vacant: the service committee stands in.
    expect(ids(after.recipients[1].members!)).toEqual(
      [card.coordinator, card.secretary, card.overseer].sort(),
    );
    expect((await mine('recorder')).some((x) => x.id === t.id)).toBe(false);
    await responsibility(
      'attendance_recorder',
      (
        await h.sql<{ u: string }>(
          `SELECT user_id AS u FROM publishers WHERE id = $1`,
          [card.recorder],
        )
      )[0].u,
    );
  });

  it('a lone committee is written the old way, so old readers see it', async () => {
    const t = await create({ recipients: [{ kind: 'service_committee' }] });
    expect(t.assigneeKind).toBe('service_committee');
    const rows = await h.sql(
      `SELECT 1 FROM elder_task_recipients WHERE task_id = $1`,
      [t.id],
    );
    expect(rows).toHaveLength(0);
  });

  it('refuses a sister by name and a group that is not here', async () => {
    const sister = await h.as('admin').post('/tasks', {
      title: 'Задача',
      recipients: [{ kind: 'publisher', publisherId: card.sisterone }],
    });
    expect(sister.status).toBe(400);
    expect(sister.body.code).toBe('PERSON_NOT_ASSIGNABLE');
    const nowhere = await h.as('admin').post('/tasks', {
      title: 'Задача',
      recipients: [
        {
          kind: 'service_group',
          serviceGroupId: '00000000-0000-4000-8000-000000000000',
        },
      ],
    });
    expect(nowhere.status).toBe(400);
    expect(nowhere.body.code).toBe('NO_SUCH_GROUP');
    const bad = await h.as('admin').post('/tasks', {
      title: 'Задача',
      recipients: [{ kind: 'responsibility', responsibility: 'pope' }],
    });
    expect(bad.status).toBe(400);
  });

  it('an app that sends only the old fields keeps the rows it cannot see', async () => {
    const t = await create({
      recipients: [
        { kind: 'publisher', publisherId: card.namedbro },
        { kind: 'responsibility', responsibility: 'attendance_recorder' },
      ],
    });
    // What the app on phones today sends with every save.
    const r = await h.as('admin').patch(`/tasks/${t.id}`, {
      title: 'Задача, правка',
      assigneeKind: 'people',
      assigneePublisherIds: [card.namedbro],
    });
    expect(r.status).toBe(200);
    expect((r.body as View).recipients.map((x) => x.kind)).toEqual([
      'publisher',
      'responsibility',
    ]);
  });

  it('one is enough: the doer closes it himself, and only he may take it back', async () => {
    const t = await create({
      recipients: [
        { kind: 'service_group', serviceGroupId: group },
        { kind: 'publisher', publisherId: card.namedbro },
      ],
    });
    const stranger = await h.as('stranger').post(`/me/tasks/${t.id}/done`);
    expect(stranger.status).toBe(403);
    expect(stranger.body.code).toBe('NOT_ON_TASK');

    const done = await h.as('groupassist').post(`/me/tasks/${t.id}/done`);
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('done');
    expect(done.body.myDone).toBe(true);

    const second = await h.as('namedbro').post(`/me/tasks/${t.id}/done`);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('TASK_CLOSED');

    // Somebody else's «Отменить» does not reopen what he did not close.
    const notHis = await h.as('namedbro').delete(`/me/tasks/${t.id}/done`);
    expect(notHis.status).toBe(200);
    expect(notHis.body.status).toBe('done');

    const back = await h.as('groupassist').delete(`/me/tasks/${t.id}/done`);
    expect(back.status).toBe(200);
    expect(back.body.status).toBe('open');
    expect(back.body.myDone).toBe(false);

    // The journal says a mark moved and the state with it — no words.
    const history = await h.as('admin').get(`/tasks/${t.id}/history`);
    const fields = (history.body as { fields: string[] }[]).flatMap(
      (e) => e.fields,
    );
    expect(fields).toEqual(expect.arrayContaining(['marks', 'status']));
  });

  it('each recipient marks its own: a group is one, either brother marks it', async () => {
    const t = await create({
      completion: 'each',
      dueDate: '2026-01-05',
      recipients: [
        { kind: 'service_group', serviceGroupId: group },
        { kind: 'publisher', publisherId: card.namedbro },
      ],
    });
    expect(t.progress).toEqual({ done: 0, of: 2 });
    const onHome = async (who: string) =>
      (
        (await h.as(who).get('/me/pending')).body.items as { id?: string }[]
      ).some((i) => i.id === t.id);
    expect(await onHome('groupassist')).toBe(true);

    const one = await h.as('groupover').post(`/me/tasks/${t.id}/done`);
    expect(one.status).toBe(200);
    expect(one.body.status).toBe('open');
    expect(one.body.myDone).toBe(true);
    expect(one.body.progress).toEqual({ done: 1, of: 2 });
    // Named brothers come first, then offices and groups.
    const of = (v: View, kind: string) =>
      v.recipients.find((r) => r.kind === kind)!;
    expect(of(one.body, 'service_group').done!.by).toBe('Тест groupover');
    expect(of(one.body, 'publisher').done).toBeNull();

    // The group's part is done for both its brothers; the other still waits.
    expect(await onHome('groupover')).toBe(false);
    expect(await onHome('groupassist')).toBe(false);
    expect(await onHome('namedbro')).toBe(true);
    const assist = (await mine('groupassist')).find((x) => x.id === t.id)!;
    expect(assist.myDone).toBe(true);
    // Nothing left of his to mark: twice is once.
    const again = await h.as('groupassist').post(`/me/tasks/${t.id}/done`);
    expect(again.body.progress).toEqual({ done: 1, of: 2 });

    const last = await h.as('namedbro').post(`/me/tasks/${t.id}/done`);
    expect(last.body.status).toBe('done');

    // The last one's «Отменить» opens it again; the group's mark stays.
    const undo = await h.as('namedbro').delete(`/me/tasks/${t.id}/done`);
    expect(undo.body.status).toBe('open');
    expect(undo.body.progress).toEqual({ done: 1, of: 2 });
  });

  it('a brother reached twice marks both of his parts at once', async () => {
    const t = await create({
      completion: 'each',
      recipients: [
        { kind: 'service_group', serviceGroupId: group },
        { kind: 'publisher', publisherId: card.groupover },
      ],
    });
    const r = await h.as('groupover').post(`/me/tasks/${t.id}/done`);
    expect(r.body.mine).toHaveLength(2);
    expect(r.body.progress).toEqual({ done: 2, of: 2 });
    expect(r.body.status).toBe('done');
  });

  it('two last marks at the same moment still close it', async () => {
    // Several tasks at once, so that without the lock the window is hit
    // rather than hoped for.
    const tasks = await Promise.all(
      Array.from({ length: 8 }, () =>
        create({
          completion: 'each',
          recipients: [
            { kind: 'service_group', serviceGroupId: group },
            { kind: 'publisher', publisherId: card.namedbro },
          ],
        }),
      ),
    );
    const srv = h.app.getHttpServer() as import('http').Server;
    if (!srv.listening) {
      await new Promise<void>((done) => srv.listen(0, '127.0.0.1', done));
    }
    const all = await Promise.all(
      tasks.flatMap((t) => [
        h.as('groupover').post(`/me/tasks/${t.id}/done`),
        h.as('namedbro').post(`/me/tasks/${t.id}/done`),
      ]),
    );
    expect(all.every((r) => r.status === 200)).toBe(true);
    const open = await h.sql(
      `SELECT id FROM elder_tasks WHERE id = ANY($1::uuid[]) AND status <> 'done'`,
      [tasks.map((t) => t.id)],
    );
    expect(open).toEqual([]);
  });

  it('a task the body closed stays closed when a doer takes his mark back', async () => {
    const t = await create({
      completion: 'each',
      recipients: [
        { kind: 'service_group', serviceGroupId: group },
        { kind: 'publisher', publisherId: card.namedbro },
      ],
    });
    await h.as('groupover').post(`/me/tasks/${t.id}/done`);
    const closed = await h
      .as('admin')
      .patch(`/tasks/${t.id}`, { status: 'done' });
    expect(closed.status).toBe(200);
    const undo = await h.as('groupover').delete(`/me/tasks/${t.id}/done`);
    expect(undo.status).toBe(200);
    expect(undo.body.status).toBe('done');
    expect(undo.body.myDone).toBe(false);
  });

  it('taking off the last one not yet marked closes it; the body’s reopen clears the marks', async () => {
    const t = await create({
      completion: 'each',
      recipients: [
        { kind: 'service_group', serviceGroupId: group },
        { kind: 'publisher', publisherId: card.namedbro },
      ],
    });
    await h.as('groupover').post(`/me/tasks/${t.id}/done`);
    const edited = await h.as('admin').patch(`/tasks/${t.id}`, {
      recipients: [{ kind: 'service_group', serviceGroupId: group }],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.status).toBe('done');

    const reopened = await h
      .as('admin')
      .patch(`/tasks/${t.id}`, { status: 'open' });
    expect(reopened.body.status).toBe('open');
    expect(reopened.body.progress).toEqual({ done: 0, of: 1 });
    const gov = (await mine('groupover')).find((x) => x.id === t.id)!;
    expect(gov.myDone).toBe(false);
  });

  it('an elder who marked his part and then closed the task from the list does not reopen it by «Отменить»', async () => {
    const t = await create({
      completion: 'each',
      recipients: [
        { kind: 'publisher', publisherId: card.coordinator },
        { kind: 'publisher', publisherId: card.namedbro },
      ],
    });
    await h.as('coordinator').post(`/me/tasks/${t.id}/done`);
    const closed = await h
      .as('coordinator')
      .patch(`/tasks/${t.id}`, { status: 'done' });
    expect(closed.body.status).toBe('done');
    const undo = await h.as('coordinator').delete(`/me/tasks/${t.id}/done`);
    expect(undo.status).toBe(200);
    expect(undo.body.status).toBe('done');
  });

  it('a group deleted since stays on the task, vacant and named, and the task can still be edited', async () => {
    const g = await h.as('admin').post('/service-groups', { name: 'Ушедшая' });
    const t = await create({
      recipients: [{ kind: 'service_group', serviceGroupId: g.body.id }],
    });
    const del = await h.as('admin').delete(`/service-groups/${g.body.id}`);
    expect([200, 204]).toContain(del.status);
    const r = await h.as('admin').patch(`/tasks/${t.id}`, {
      dueDate: '2026-01-07',
      recipients: [{ kind: 'service_group', serviceGroupId: g.body.id }],
    });
    expect(r.status).toBe(200);
    const rec = (r.body as View).recipients[0];
    expect(rec.name).toBe('Ушедшая');
    expect(rec.vacant).toBe(true);
  });

  it('an edit of the words at the moment of «Сделано» does not reopen the task', async () => {
    const t = await create({
      recipients: [{ kind: 'service_group', serviceGroupId: group }],
    });
    // Hold the row, as a «Сделано» in progress does; the edit reads the task,
    // then waits at the lock; the «Сделано» commits; the edit goes on.
    const q = h.db.createQueryRunner();
    await q.connect();
    await q.startTransaction();
    await q.query(`SELECT 1 FROM elder_tasks WHERE id = $1 FOR UPDATE`, [t.id]);
    const edit = h
      .as('admin')
      .patch(`/tasks/${t.id}`, { title: 'Задача, правка' })
      .then((r) => r);
    // Wait until the edit is really waiting at the lock, not merely sent.
    for (let i = 0; i < 100; i++) {
      const [w] = await h.sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`,
      );
      if (w.n > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const [waiting] = await h.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`,
    );
    expect(waiting.n).toBeGreaterThan(0);
    await q.query(
      `UPDATE elder_tasks SET status = 'done', done_at = now() WHERE id = $1`,
      [t.id],
    );
    await q.commitTransaction();
    await q.release();
    const r = await edit;
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('done');
  });

  it('the form sees whom «Кому» reaches now, and who of them is not an elder', async () => {
    const r = await h.as('admin').post('/tasks/recipients-preview', {
      recipients: [
        { kind: 'responsibility', responsibility: 'attendance_recorder' },
        { kind: 'service_group', serviceGroupId: group },
      ],
    });
    expect(r.status).toBe(200);
    const members = r.body.members as {
      id: string;
      elder: boolean;
    }[];
    expect(members.find((m) => m.id === card.recorder)?.elder).toBe(false);
    expect(members.find((m) => m.id === card.groupover)?.elder).toBe(true);
    expect(Object.keys(members[0]).sort()).toEqual([
      'elder',
      'firstName',
      'id',
      'lastName',
    ]);
    // Nothing is written by a preview.
    const none = await h.sql(
      `SELECT 1 FROM elder_task_recipients WHERE task_id = '00000000-0000-0000-0000-000000000000'`,
    );
    expect(none).toEqual([]);
    // Not for those who do not set tasks.
    const servant = await h.as('recorder').post('/tasks/recipients-preview', {
      recipients: [{ kind: 'service_committee' }],
    });
    expect(servant.status).toBe(403);
  });

  it('the strip’s «Отменить» takes back only what that «Сделано» marked', async () => {
    const t = await create({
      completion: 'each',
      recipients: [
        { kind: 'service_group', serviceGroupId: group },
        { kind: 'publisher', publisherId: card.groupover },
        { kind: 'publisher', publisherId: card.namedbro },
      ],
    });
    // The group marked earlier, by its other brother.
    await h.as('groupassist').post(`/me/tasks/${t.id}/done`);
    const mine = await h.as('groupover').post(`/me/tasks/${t.id}/done`);
    expect(mine.body.marked).toEqual([`p:${card.groupover}`]);
    const keys = (mine.body.marked as string[]).join(',');
    const undo = await h
      .as('groupover')
      .delete(`/me/tasks/${t.id}/done?keys=${encodeURIComponent(keys)}`);
    expect(undo.status).toBe(200);
    // His own name is open again; the group's mark stays.
    expect(undo.body.progress).toEqual({ done: 1, of: 3 });
    const bad = await h
      .as('groupover')
      .delete(`/me/tasks/${t.id}/done?keys=all`);
    expect(bad.status).toBe(400);
    // The card's «Отменить» (no keys) takes back his whole part.
    const whole = await h.as('groupover').delete(`/me/tasks/${t.id}/done`);
    expect(whole.body.progress).toEqual({ done: 0, of: 3 });
  });

  it('a sister is refused on the old path too', async () => {
    // She is an active card: the refusal is for being a sister, not inactive.
    const [card0] = await h.sql<{ status: string | null }>(
      `SELECT status FROM publishers WHERE id = $1`,
      [card.sisterone],
    );
    expect(card0.status).not.toBe('inactive');
    const t = await create({
      assigneeKind: 'people',
      assigneePublisherIds: [],
    });
    const patched = await h.as('admin').patch(`/tasks/${t.id}`, {
      assigneeKind: 'people',
      assigneePublisherIds: [card.sisterone],
    });
    expect(patched.status).toBe(400);
    expect(patched.body.code).toBe('PERSON_NOT_ASSIGNABLE');
    const r = await h.as('admin').post('/tasks', {
      title: 'Задача',
      assigneeKind: 'people',
      assigneePublisherIds: [card.sisterone],
    });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('PERSON_NOT_ASSIGNABLE');
  });

  it('the app on phones today taking off the last one not yet marked closes it too', async () => {
    const t = await create({
      completion: 'each',
      recipients: [
        { kind: 'publisher', publisherId: card.groupover },
        { kind: 'publisher', publisherId: card.namedbro },
      ],
    });
    await h.as('groupover').post(`/me/tasks/${t.id}/done`);
    // What today's form sends: the old fields, no `recipients`.
    const r = await h.as('admin').patch(`/tasks/${t.id}`, {
      assigneeKind: 'people',
      assigneePublisherIds: [card.groupover],
    });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('done');
  });

  it('the other brother of a group may take back the group’s «Сделано»', async () => {
    const t = await create({
      recipients: [{ kind: 'service_group', serviceGroupId: group }],
    });
    await h.as('groupover').post(`/me/tasks/${t.id}/done`);
    const assist = (await h.as('groupassist').get('/me/tasks')).body as View[];
    expect(assist.find((x) => x.id === t.id)).toBeUndefined();
    const back = await h.as('groupassist').delete(`/me/tasks/${t.id}/done`);
    expect(back.status).toBe(200);
    expect(back.body.status).toBe('open');
    expect(back.body.myDone).toBe(false);
  });

  it('a brother’s mark still counts after his card was merged (the old id stays in the key)', async () => {
    const t = await create({
      completion: 'each',
      recipients: [
        { kind: 'publisher', publisherId: card.namedbro },
        { kind: 'service_group', serviceGroupId: group },
      ],
    });
    await h.as('namedbro').post(`/me/tasks/${t.id}/done`);
    // As a merge leaves it: the mark moved to his card, the key not.
    await h.sql(
      `UPDATE elder_task_marks SET recipient_key = 'p:00000000-0000-4000-8000-0000000000aa' WHERE task_id = $1`,
      [t.id],
    );
    const mineNow = (await mine('namedbro')).find((x) => x.id === t.id)!;
    expect(mineNow.myDone).toBe(true);
    expect(mineNow.progress).toEqual({ done: 1, of: 2 });
    // And the close counts it too: the group's mark is the last one.
    const last = await h.as('groupover').post(`/me/tasks/${t.id}/done`);
    expect(last.body.status).toBe('done');
  });

  it('a recipient added while a «Сделано» waits at the lock is not closed over', async () => {
    const t = await create({
      completion: 'each',
      recipients: [{ kind: 'service_group', serviceGroupId: group }],
    });
    const q = h.db.createQueryRunner();
    await q.connect();
    await q.startTransaction();
    await q.query(`SELECT 1 FROM elder_tasks WHERE id = $1 FOR UPDATE`, [t.id]);
    const mark = h
      .as('groupover')
      .post(`/me/tasks/${t.id}/done`)
      .then((r) => r);
    for (let i = 0; i < 100; i++) {
      const [w] = await h.sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`,
      );
      if (w.n > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    // An edit commits a second recipient meanwhile.
    await q.query(
      `INSERT INTO elder_task_recipients (task_id, kind, responsibility_type, position)
       VALUES ($1, 'responsibility', 'attendance_recorder', 1)`,
      [t.id],
    );
    await q.commitTransaction();
    await q.release();
    const r = await mark;
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('open');
    expect(r.body.progress).toEqual({ done: 1, of: 2 });
  });

  it('somebody added later hears of it now; those already told are not told again', async () => {
    const t = await create({
      recipients: [{ kind: 'publisher', publisherId: card.groupover }],
    });
    const told = async () =>
      (
        await h.sql<{ login: string }>(
          `SELECT u.login_name AS login FROM notification_outbox o
             JOIN users u ON u.id = o.user_id
            WHERE o.dedupe_key = $1 ORDER BY 1`,
          [`task-assigned:${t.id}`],
        )
      ).map((r) => r.login);
    // The notice is sent after the answer; give it a moment.
    const settle = () => new Promise((r) => setTimeout(r, 300));
    await settle();
    expect(await told()).toEqual(['groupover']);
    const r = await h.as('admin').patch(`/tasks/${t.id}`, {
      recipients: [
        { kind: 'publisher', publisherId: card.groupover },
        { kind: 'responsibility', responsibility: 'attendance_recorder' },
      ],
    });
    expect(r.status).toBe(200);
    await settle();
    expect(await told()).toEqual(['groupover', 'recorder']);
  });

  it('the list to the meeting names whom each task reaches', async () => {
    const t = await create({
      dueDate: '2026-01-06',
      recipients: [{ kind: 'service_group', serviceGroupId: group }],
    });
    const r = await h.as('admin').get('/tasks/agenda');
    expect(r.status).toBe(200);
    const row = (r.body.overdue as View[]).find((x) => x.id === t.id);
    expect(row).toBeDefined();
    expect(row!.recipients.map((x) => x.kind)).toEqual(['service_group']);
    expect(ids(row!.members)).toEqual(
      [card.groupover, card.groupassist].sort(),
    );
  });

  it('a task nobody asked of you cannot be marked, and an unknown one is not found', async () => {
    const missing = await h
      .as('groupover')
      .post(`/me/tasks/00000000-0000-4000-8000-000000000000/done`);
    expect(missing.status).toBe(404);
    const notAnId = await h.as('groupover').post(`/me/tasks/nonsense/done`);
    expect(notAnId.status).toBe(400);
  });
});
