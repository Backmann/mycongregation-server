import { Harness, startHarness } from './harness';
import { CardMergeService } from '../../src/publishers/card-merge.service';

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
    context: {
      title?: string;
      month?: string;
      kind?: string;
      date?: string;
      day?: string;
    } | null;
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

  it('names no cause where the old journal wrote the man himself, nor lists it as his doing', async () => {
    const id = await card('Ночной', 'Пересчёт');
    await h.addUser({
      login: 'nochnoy.journal',
      role: 'publisher',
      publisherId: id,
    });
    const [{ id: own }] = await h.sql<{ id: string }>(
      `SELECT user_id AS id FROM publishers WHERE id = $1`,
      [id],
    );
    const old = await row({
      entity: id,
      actor: own,
      at: '2026-07-01T02:00:00Z',
    });
    const later = await row({
      entity: id,
      actor: own,
      at: '2026-09-01T10:00:00Z',
    });
    const items = await list(`&personId=${id}`);
    const seen = (x: string) => items.find((e) => e.id === x);
    expect(seen(old)).toMatchObject({ source: 'computed', actor: null });
    expect(seen(later)?.actor?.name).toBe('Пересчёт Ночной');
    const his = (await list(`&doneBy=${id}`)).map((e) => e.id);
    expect(his).not.toContain(old);
    expect(his).not.toContain(later);
  });

  it('answers for the duplicate a card took in, whichever is asked', async () => {
    const kept = await card('Двойник', 'Главный');
    const twin = await card('Двойник', 'Лишний');
    const [{ tenant }] = await h.sql<{ tenant: string }>(
      `SELECT congregation_id AS tenant FROM publishers WHERE id = $1`,
      [kept],
    );
    const a = await row({ entity: kept, fields: ['serviceGroupId'] });
    const b = await row({ entity: twin, fields: ['serviceGroupId'] });
    const closed = '99999999-9999-4999-8999-999999999999';
    const c = await row({ type: 'user', entity: closed, fields: ['isActive'] });
    await h.sql(
      `INSERT INTO publisher_merges (congregation_id, kept_id, merged_id, expires_at, summary, payload)
       VALUES ($1, $2, $3, now() + interval '1 day', '{}', $4)`,
      [
        tenant,
        kept,
        twin,
        JSON.stringify({ accounts: { closedUserId: closed } }),
      ],
    );
    for (const asked of [kept, twin, closed]) {
      const ids = (await list(`&personId=${asked}`)).map((e) => e.id);
      expect(ids).toEqual(expect.arrayContaining([a, b, c]));
    }
    await h.sql(`DELETE FROM publisher_merges WHERE kept_id = $1`, [kept]);
  });

  it('keeps the history of a duplicate after its merge is final', async () => {
    const kept = await card('Навсегда', 'Один');
    const twin = await card('Навсегда', 'Второй');
    const undone = await card('Навсегда', 'Разъединённый');
    const [{ tenant }] = await h.sql<{ tenant: string }>(
      `SELECT congregation_id AS tenant FROM publishers WHERE id = $1`,
      [kept],
    );
    const its = await row({ entity: twin, fields: ['serviceGroupId'] });
    const other = await row({ entity: undone, fields: ['serviceGroupId'] });
    for (const [id, back] of [
      [twin, null],
      [undone, '2026-12-01T00:00:00Z'],
    ]) {
      await h.sql(
        `INSERT INTO publisher_merges (congregation_id, kept_id, merged_id, expires_at, undone_at, summary, payload)
         VALUES ($1, $2, $3, now() - interval '1 day', $4, '{}', $5)`,
        [
          tenant,
          kept,
          id,
          back,
          JSON.stringify({
            mergedRow: { display_name: 'Второй Навсегда' },
            accounts: { closedUserId: null },
          }),
        ],
      );
    }
    expect(await h.app.get(CardMergeService).expire()).toBe(2);
    const [{ n }] = await h.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM publisher_merges WHERE kept_id = $1`,
      [kept],
    );
    expect(n).toBe(0);
    const ids = (await list(`&personId=${kept}`)).map((e) => e.id);
    expect(ids).toContain(its);
    expect(ids).not.toContain(other);
  });

  it('says the day the meeting is held, not the Monday of its week', async () => {
    const who = await card('День', 'Встречи');
    await h.sql(
      `INSERT INTO meeting_settings (congregation_id, effective_from, midweek_dow, midweek_time, weekend_dow, weekend_time, address, microphone_slots)
       SELECT congregation_id, '2020-01-01', 3, '19:00', 7, '10:00', 'Saal', 2 FROM publishers LIMIT 1`,
    );
    const made = await h.as('admin').post('/assignments', {
      weekStartDate: '2099-08-03',
      eventType: 'midweek',
      partKey: 'bible_reading',
      publisherId: who,
    });
    expect(made.status).toBe(201);
    const seen = (await list(`&personId=${who}`)).find(
      (e) => e.entityType === 'assignment',
    );
    expect(seen?.context).toMatchObject({
      date: '2099-08-03',
      day: '2099-08-05',
    });
  });

  it('offers whoever changed something, and nobody to a publisher', async () => {
    const res = await h.as('admin').get('/journal/authors');
    expect(res.status).toBe(200);
    const people = res.body as { id: string; name: string }[];
    expect(people.map((p) => p.id)).toContain(await adminId());
    expect(people.every((p) => !!p.name)).toBe(true);
    expect((await h.as('petr.journal').get('/journal/authors')).status).toBe(
      403,
    );
  });

  it("keeps the places of the overseer's timetable out", async () => {
    const [{ tenant }] = await h.sql<{ tenant: string }>(
      `SELECT congregation_id AS tenant FROM publishers LIMIT 1`,
    );
    const [{ id: event }] = await h.sql<{ id: string }>(
      `INSERT INTO special_events (congregation_id, title, date) VALUES ($1, 'Визит', '2099-07-01') RETURNING id`,
      [tenant],
    );
    const item = async (kind: string) =>
      (
        await h.sql<{ id: string }>(
          `INSERT INTO co_visit_items (congregation_id, special_event_id, kind, item_date, place_text)
           VALUES ($1, $2, $3, '2099-07-02', 'Musterweg 7') RETURNING id`,
          [tenant, event, kind],
        )
      )[0].id;
    const at = async (kind: string) => {
      const log = await row({
        type: 'co_visit_item',
        entity: await item(kind),
        action: 'DELETE',
        fields: [],
      });
      return (await list()).find((e) => e.id === log);
    };
    // Of any line, not of a call alone: one turned into a lunch keeps its
    // address (R-05).
    for (const kind of ['field_service', 'pastoral']) {
      const entry = await at(kind);
      expect(entry?.context).toMatchObject({ date: '2099-07-02', kind });
      expect(JSON.stringify(entry)).not.toContain('Musterweg');
    }
  });

  it('turns the pages of one person without losing or repeating any', async () => {
    const id = await card('Листы', 'Много');
    const made: string[] = [];
    for (let i = 0; i < 7; i++) {
      made.push(
        await row({
          entity: id,
          fields: ['serviceGroupId'],
          at: `2026-09-1${i}T10:00:00Z`,
        }),
      );
    }
    const seen: string[] = [];
    let cursor = '';
    do {
      const res = await h
        .as('admin')
        .get(`/journal?limit=2&personId=${id}${cursor}`);
      const body = res.body as { items: Entry[]; nextCursor: string | null };
      seen.push(...body.items.map((e) => e.id));
      cursor = body.nextCursor
        ? `&before=${encodeURIComponent(body.nextCursor)}`
        : '';
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(expect.arrayContaining(made));
  });

  it('loses nothing written in one moment across pages', async () => {
    const id = await card('Один', 'Миг');
    const made: string[] = [];
    for (const us of ['100', '101', '101', '101', '999']) {
      made.push(
        await row({
          entity: id,
          fields: ['serviceGroupId'],
          at: `2026-09-20T10:00:00.123${us}Z`,
        }),
      );
    }
    for (const range of ['', '&from=2026-09-20T00:00:00Z']) {
      const seen: string[] = [];
      let cursor = '';
      do {
        const res = await h
          .as('admin')
          .get(`/journal?limit=2&personId=${id}${range}${cursor}`);
        expect(res.status).toBe(200);
        const body = res.body as { items: Entry[]; nextCursor: string | null };
        seen.push(...body.items.map((e) => e.id));
        cursor = body.nextCursor
          ? `&before=${encodeURIComponent(body.nextCursor)}`
          : '';
      } while (cursor && seen.length < 20);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual(expect.arrayContaining(made));
    }
    const wrong = await h.as('admin').get('/journal?before=yesterday');
    expect(wrong.status).toBe(400);
  });

  it('lets a merge go whose record cannot be read, and holds back no other', async () => {
    const kept = await card('Испорченный', 'Один');
    const [{ tenant }] = await h.sql<{ tenant: string }>(
      `SELECT congregation_id AS tenant FROM publishers WHERE id = $1`,
      [kept],
    );
    const twins = [
      await card('Испорченный', 'Второй'),
      await card('Испорченный', 'Третий'),
    ];
    const its = await row({ entity: twins[0], fields: ['serviceGroupId'] });
    for (const [i, payload] of ['{broken', '{}'].entries()) {
      await h.sql(
        `INSERT INTO publisher_merges (congregation_id, kept_id, merged_id, expires_at, summary, payload)
         VALUES ($1, $2, $3, now() - interval '1 day', '{}', $4)`,
        [tenant, kept, twins[i], payload],
      );
    }
    expect(await h.app.get(CardMergeService).expire()).toBe(2);
    const ids = (await list(`&personId=${kept}`)).map((e) => e.id);
    expect(ids).toContain(its);
  });

  it('writes no line for a merge whose record would not go', async () => {
    const kept = await card('Неудаляемый', 'Один');
    const twin = await card('Неудаляемый', 'Второй');
    await h.sql(
      `INSERT INTO publisher_merges (congregation_id, kept_id, merged_id, expires_at, summary, payload)
       SELECT congregation_id, id, $2, now() - interval '1 day', '{}', '{}' FROM publishers WHERE id = $1`,
      [kept, twin],
    );
    await h.sql(
      `CREATE FUNCTION no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`,
    );
    await h.sql(
      `CREATE TRIGGER no_delete BEFORE DELETE ON publisher_merges FOR EACH ROW EXECUTE FUNCTION no_delete()`,
    );
    const lines = async () =>
      (
        await h.sql<{ n: number }>(
          `SELECT count(*)::int AS n FROM audit_logs WHERE entity_id = $1 AND 'mergeFinal' = ANY(changed_fields)`,
          [kept],
        )
      )[0].n;
    try {
      expect(await h.app.get(CardMergeService).expire()).toBe(0);
      expect(await lines()).toBe(0);
    } finally {
      await h.sql(`DROP TRIGGER no_delete ON publisher_merges`);
      await h.sql(`DROP FUNCTION no_delete()`);
    }
    expect(await h.app.get(CardMergeService).expire()).toBe(1);
    expect(await lines()).toBe(1);
  });

  it('names no day for a meeting the week does not hold', async () => {
    const who = await card('Без', 'Вечери');
    const [{ duty }] = await h.sql<{ duty: string }>(
      `INSERT INTO duties (congregation_id, week_start_date, event_type, duty_type, publisher_id)
       SELECT congregation_id, '2099-03-02', 'memorial', 'microphone', id FROM publishers WHERE id = $1
       RETURNING id AS duty`,
      [who],
    );
    const e = await row({
      type: 'duty',
      entity: duty,
      fields: ['publisherId'],
    });
    const seen = (await list()).find((x) => x.id === e);
    expect(seen?.context?.date).toBe('2099-03-02');
    expect(seen?.context?.day).toBeUndefined();
  });

  it('offers for asking those who left, and accounts without a card', async () => {
    const left = await card('Кто', 'Переехал');
    await h.sql(
      `UPDATE publishers SET deleted_at = now(), removed_at = now() WHERE id = $1`,
      [left],
    );
    const res = await h.as('admin').get('/journal/people');
    expect(res.status).toBe(200);
    expect(res.body).toContainEqual({
      id: left,
      name: 'Переехал Кто',
      left: true,
    });
    expect((await h.as('petr.journal').get('/journal/people')).status).toBe(
      403,
    );
  });

  it('is for administrators only', async () => {
    expect((await h.as('petr.journal').get('/journal?limit=1')).status).toBe(
      403,
    );
  });
});
