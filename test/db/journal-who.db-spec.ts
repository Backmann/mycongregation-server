import { Harness, startHarness } from './harness';

/**
 * The journal says whom, what and by whose hand (R-03, 28 December 2026).
 * Each case is a finding of that day's audit of the live journal: 190
 * changed cards named nobody, a person's history stood under two ids and
 * showed one, and a status the app worked out read as the secretary's choice.
 */
describe('journal: whom an entry is about (real database)', () => {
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
    entityType: string;
    entityId: string;
    source: string;
    changedFields: string[];
    actor: { name: string | null } | null;
    subject: { id: string; name: string | null } | null;
    context: { title?: string; month?: string; date?: string } | null;
  };
  const list = async (query = ''): Promise<Entry[]> => {
    const res = await h.as('admin').get(`/journal?limit=200${query}`);
    expect(res.status).toBe(200);
    return (res.body as { items: Entry[] }).items;
  };
  const card = (firstName: string, lastName: string) =>
    h.addPublisher({ firstName, lastName });
  const row = async (over: Record<string, unknown>): Promise<string> => {
    const [{ id: tenant }] = await h.sql<{ id: string }>(
      `SELECT congregation_id AS id FROM publishers LIMIT 1`,
    );
    const v = {
      type: 'publisher',
      entity: null,
      action: 'UPDATE',
      actor: null,
      fields: ['status'],
      at: '2026-10-01T10:00:00Z',
      after: null,
      ...over,
    } as Record<string, unknown>;
    const [{ id }] = await h.sql<{ id: string }>(
      `INSERT INTO audit_logs (congregation_id, entity_type, entity_id, action,
         actor_user_id, source, changed_fields, created_at, after_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [
        tenant,
        v.type,
        v.entity,
        v.action,
        v.actor,
        v.actor ? 'user' : 'system',
        v.fields,
        v.at,
        v.after,
      ],
    );
    return id;
  };
  const adminId = async () =>
    (
      await h.sql<{ id: string }>(
        `SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1`,
      )
    )[0].id;

  it('names whose card and whose account it was, with a login or without', async () => {
    const without = await card('Анна', 'Безвхода');
    expect(
      (
        await h
          .as('admin')
          .patch(`/publishers/${without}`, { homeOffMap: true })
      ).status,
    ).toBe(200);
    const withOne = await card('Пётр', 'Совходом');
    await h.addUser({
      login: 'petr.journal',
      role: 'publisher',
      publisherId: withOne,
    });
    const items = await list();
    expect(
      items.find((e) => e.entityId === without && e.action === 'UPDATE')
        ?.subject?.name,
    ).toBe('Безвхода Анна');
    const account = items.find(
      (e) => e.entityType === 'user' && e.action === 'CREATE',
    );
    expect(account?.subject?.name).toBe('Совходом Пётр');
  });

  it('still names someone whose card was removed since', async () => {
    const id = await card('Мария', 'Уехавшая');
    await h.as('admin').patch(`/publishers/${id}`, { homeOffMap: true });
    await h.sql(`UPDATE publishers SET deleted_at = now() WHERE id = $1`, [id]);
    expect((await list()).find((e) => e.entityId === id)?.subject?.name).toBe(
      'Уехавшая Мария',
    );
  });

  it('says nobody anew where the person asked to be erased', async () => {
    const id = await card('Стёртый', 'Человек');
    const log = await row({ entity: id });
    await h.sql(`UPDATE audit_logs SET redacted_at = now() WHERE id = $1`, [
      log,
    ]);
    const seen = (await list()).find((e) => e.id === log);
    expect(seen).toMatchObject({ subject: null, context: null });
  });

  it('says which event, absence and hall, deleted ones too', async () => {
    const made = await h.as('admin').post('/halls', {
      name: 'Зал Проба',
      address: 'Musterstraße 1',
    });
    expect(made.status).toBe(201);
    const id = (made.body as { id: string }).id;
    await h.as('admin').patch(`/halls/${id}`, { address: 'Musterstraße 2' });
    await h.sql(`UPDATE halls SET deleted_at = now() WHERE id = $1`, [id]);
    expect(
      (await list()).find((e) => e.entityId === id && e.action === 'UPDATE')
        ?.context,
    ).toMatchObject({ title: 'Зал Проба' });

    const who = await card('Отпуск', 'Длинный');
    await h.as('admin').post('/absences', {
      publisherId: who,
      startDate: '2099-05-01',
      endDate: '2099-05-05',
    });
    expect((await list('&entityType=absence'))[0]).toMatchObject({
      subject: { name: 'Длинный Отпуск' },
      context: { date: '2099-05-01' },
    });
  });

  it('shows one history under the card and the account, replaced places too', async () => {
    const his = await card('Иван', 'Цельный');
    const next = await card('Олег', 'Сменщик');
    await h.addUser({
      login: 'ivan.journal',
      role: 'publisher',
      publisherId: his,
    });
    const [{ id: account }] = await h.sql<{ id: string }>(
      `SELECT user_id AS id FROM publishers WHERE id = $1`,
      [his],
    );
    const made = await h.as('admin').post('/assignments', {
      weekStartDate: '2099-06-01',
      eventType: 'midweek',
      partKey: 'bible_reading',
      publisherId: his,
    });
    expect(made.status).toBe(201);
    const part = (made.body as { id: string }).id;
    expect(
      (await h.as('admin').patch(`/assignments/${part}`, { publisherId: next }))
        .status,
    ).toBe(200);
    const byCard = await list(`&personId=${his}`);
    const byAccount = await list(`&personId=${account}`);
    expect(byAccount.map((e) => e.id)).toEqual(byCard.map((e) => e.id));
    expect(byCard.some((e) => e.entityType === 'user')).toBe(true);
    // Taken off the part: written about the one who came, and his all the same.
    const taken = byCard.find(
      (e) => e.entityId === part && e.action === 'UPDATE',
    );
    expect(taken?.subject?.name).toBe('Сменщик Олег');
    // Nobody else's.
    const stranger = await card('Посторонний', 'Никто');
    expect(
      (await list(`&personId=${stranger}`)).every(
        (e) => e.entityId === stranger || e.subject?.id === stranger,
      ),
    ).toBe(true);
    // What he did himself is asked separately.
    expect(await list(`&doneBy=${his}`)).toEqual([]);
    expect((await list(`&doneBy=${await adminId()}`)).length).toBeGreaterThan(
      3,
    );
  });

  it('tells a worked-out status from one set by hand', async () => {
    const actor = await adminId();
    const id = await card('Статус', 'Проба');
    const at = (d: number) => `2026-10-${String(d).padStart(2, '0')}T10:00:00Z`;
    const before = await row({ entity: id, actor, at: at(1) });
    const byHand = await row({
      entity: id,
      actor,
      at: at(2),
      fields: ['status', 'statusManuallyOverridden'],
      after: '{"status":"inactive","statusManuallyOverridden":true}',
    });
    // The mark stands: set by hand again, though only the status changed.
    const again = await row({ entity: id, actor, at: at(3) });
    await row({
      entity: id,
      actor,
      at: at(4),
      fields: ['statusManuallyOverridden'],
      after: '{"statusManuallyOverridden":false}',
    });
    const released = await row({ entity: id, actor, at: at(5) });
    const items = await list(`&personId=${id}`);
    const source = (x: string) => items.find((e) => e.id === x)?.source;
    expect([before, byHand, again, released].map(source)).toEqual([
      'computed',
      'user',
      'user',
      'computed',
    ]);
  });

  it('is for administrators only', async () => {
    expect((await h.as('petr.journal').get('/journal?limit=1')).status).toBe(
      403,
    );
  });
});
