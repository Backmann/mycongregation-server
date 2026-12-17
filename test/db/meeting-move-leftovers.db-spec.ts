import { Harness, startHarness } from './harness';
import { AuditLogService } from '../../src/audit-log/audit-log.service';
import { MemorialService } from '../../src/memorial/memorial.service';

/**
 * A Memorial or a visit's special meeting moved into a week where places of
 * a removed meeting of its kind are still filled (17 December 2026). Until
 * then the filled leftovers stopped the move without a word: the moved
 * meeting's brother lost his place from every list, and the removed
 * meeting's brother showed at the real one. Now the leftovers give way, and
 * the journal says whom they named.
 */
describe('a meeting moved into a week with filled places of a removed one', () => {
  let h: Harness;
  let andrey: string;
  let boris: string;
  const today = new Date().toISOString().slice(0, 10);
  const add = (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const monday = (d: string) =>
    add(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
  const firstPlace = async (week: string, kind: string) =>
    (
      await h.sql<{ id: string }>(
        `SELECT id FROM duties WHERE week_start_date = $1 AND event_type = $2
          ORDER BY sort_order, slot_index LIMIT 1`,
        [week, kind],
      )
    )[0].id;
  const placesOf = async (who: string) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (((await h.as(who).get('/me/assignments')).body.items as any[]) ?? [])
      .map((i) => String(i.agendaId ?? ''))
      .filter((id) => id.startsWith('duty:'));
  // What the journal says about a place, read through its own service (the
  // stored lines are encrypted).
  const journal = async (placeId: string) => {
    const [{ c }] = await h.sql<{ c: string }>(
      `SELECT congregation_id AS c FROM audit_logs WHERE entity_id = $1 LIMIT 1`,
      [placeId],
    );
    return (
      await h.app.get(AuditLogService).findForEntity(c, 'duty', placeId)
    ).filter((e) => e.action === 'DELETE');
  };

  const namedIn = async (placeId: string) =>
    (
      await h.sql<{ s: string }>(
        `SELECT subject_id AS s FROM audit_logs
          WHERE entity_type = 'duty' AND entity_id = $1 AND action = 'DELETE'`,
        [placeId],
      )
    ).map((r) => r.s);

  beforeAll(async () => {
    h = await startHarness();
    const settings = await h.as('admin').post('/meeting-settings', {
      effectiveFrom: '2026-01-05',
      midweekDow: 3,
      midweekTime: '19:00',
      weekendDow: 7,
      weekendTime: '10:00',
      address: 'Musterstraße 1, 59065 Hamm',
      confirmPast: true,
    });
    expect([200, 201]).toContain(settings.status);
    andrey = await h.addPublisher({
      firstName: 'Андрей',
      lastName: 'Первый',
      appointment: 'ministerial_servant',
      baptismDate: '2005-01-01',
    });
    boris = await h.addPublisher({
      firstName: 'Борис',
      lastName: 'Второй',
      appointment: 'ministerial_servant',
      baptismDate: '2005-01-01',
    });
    await h.addUser({
      login: 'andrey',
      role: 'publisher',
      publisherId: andrey,
    });
    await h.addUser({ login: 'boris', role: 'publisher', publisherId: boris });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a Memorial entered again for a day just past keeps its places (the freeze is by the day)', async () => {
    // Fourth review: «over» by the week's end let yesterday's places go.
    const [{ c }] = await h.sql<{ c: string }>(
      `SELECT id AS c FROM congregations LIMIT 1`,
    );
    const day = add(today, -1);
    const first = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (вчера)',
      date: day,
      time: '19:30',
    });
    expect(first.status).toBe(201);
    const [{ id: served }] = await h.sql<{ id: string }>(
      `INSERT INTO duties (congregation_id, week_start_date, event_type, duty_type, slot_index, publisher_id)
       VALUES ($1, $2, 'memorial', 'attendant', 0, $3) RETURNING id`,
      [c, monday(day), andrey],
    );
    await h.as('admin').delete(`/special-events/${first.body.id}`);
    const again = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (вчера)',
      date: day,
      time: '19:30',
    });
    expect(again.status).toBe(201);
    const [still] = await h.sql<{ p: string }>(
      `SELECT publisher_id AS p FROM duties WHERE id = $1`,
      [served],
    );
    expect(still?.p).toBe(andrey);
    // Removed again, its place with it: they share a service year and the
    // filled-places queries with the cases below.
    await h.as('admin').delete(`/special-events/${again.body.id}`);
    await h.sql(`DELETE FROM duties WHERE id = $1`, [served]);
  });

  it('the Memorial: its brother moves with it, the leftover gives way, the journal says so', async () => {
    const A = add(monday(today), 70);
    const B = add(A, 14);
    // A mistaken evening in B, its place filled, then removed: the place stays.
    const wrong = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (ошибка)',
      date: add(B, 2),
      time: '19:30',
    });
    expect(wrong.status).toBe(201);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: B, eventType: 'memorial' });
    const leftover = await firstPlace(B, 'memorial');
    await h
      .as('admin')
      .patch(`/duties/${leftover}/assign`, { publisherId: boris });
    expect(
      (await h.as('admin').delete(`/special-events/${wrong.body.id}`)).status,
    ).toBeLessThan(300);
    // The real one in A, Andrey in its place.
    const real = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря',
      date: add(A, 2),
      time: '19:30',
    });
    expect(real.status).toBe(201);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: A, eventType: 'memorial' });
    const place = await firstPlace(A, 'memorial');
    await h
      .as('admin')
      .patch(`/duties/${place}/assign`, { publisherId: andrey });
    expect(await placesOf('andrey')).toEqual([`duty:${place}`]);

    const moved = await h
      .as('admin')
      .patch(`/special-events/${real.body.id}`, { date: add(B, 2) });
    expect(moved.status).toBe(200);

    const rows = await h.sql<{ id: string; w: string; p: string | null }>(
      `SELECT id, to_char(week_start_date, 'YYYY-MM-DD') AS w, publisher_id AS p
         FROM duties WHERE event_type = 'memorial' AND publisher_id IS NOT NULL`,
    );
    expect(rows).toEqual([{ id: place, w: B, p: andrey }]);
    expect(await placesOf('andrey')).toEqual([`duty:${place}`]);
    expect(await placesOf('boris')).not.toContain(`duty:${leftover}`);
    const said = await journal(leftover);
    expect(said).toHaveLength(1);
    expect(await namedIn(leftover)).toEqual([boris]);
    expect(said[0].after).toMatchObject({
      weekStartDate: B,
      eventType: 'memorial',
      reason: 'left_by_removed_meeting',
      cause: 'moved',
    });
    // The application's step, not a person's deletion: «Отменить» would set
    // the removed meeting's brother into the moved one, so it is refused.
    const [{ source }] = await h.sql<{ source: string }>(
      `SELECT source FROM audit_logs WHERE entity_id = $1 AND action = 'DELETE'`,
      [leftover],
    );
    expect(source).toBe('system');
    const undo = await h.as('admin').post(`/duties/${leftover}/restore`);
    expect(undo.status).toBe(409);
    expect(undo.body.code).toBe('DUTY_NOT_RESTORABLE');
  });

  it('a removed Memorial does not come back where another one stands', async () => {
    // A service year of its own: the first case keeps a live Memorial.
    const E = '2034-04-03';
    const x = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря X',
      date: add(E, 2),
      time: '19:30',
    });
    expect(x.status).toBe(201);
    expect(
      (await h.as('admin').delete(`/special-events/${x.body.id}`)).status,
    ).toBeLessThan(300);
    const y = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря Y',
      date: add(E, 9),
      time: '19:30',
    });
    expect(y.status).toBe(201);
    const back = await h
      .as('admin')
      .post(`/special-events/${x.body.id}/restore`);
    expect(back.status).toBe(409);
    expect(back.body.code).toBe('EVENT_MEMORIAL_TAKEN');
  });

  it('two Memorials of two service years may not share the week of 1 September', async () => {
    // 1 September 2032 is a Wednesday: its week starts on 30 August.
    const a = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (конец года)',
      date: '2032-08-30',
      time: '19:30',
    });
    expect(a.status).toBe(201);
    const b = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (начало года)',
      date: '2032-10-06',
      time: '19:30',
    });
    expect(b.status).toBe(201);
    const into = await h
      .as('admin')
      .patch(`/special-events/${b.body.id}`, { date: '2032-09-02' });
    expect(into.status).toBe(409);
    expect(into.body.code).toBe('EVENT_MEMORIAL_TAKEN');
    const created = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (та же неделя)',
      date: '2032-09-03',
      time: '19:30',
    });
    expect(created.status).toBe(409);
    // Inside that one week a day can cross 1 September: Tue 28 August 2035
    // and Sat 1 September 2035 share a Monday but not a service year.
    const late = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (2035)',
      date: '2035-08-28',
      time: '19:30',
    });
    expect(late.status).toBe(201);
    const early = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (2036)',
      date: '2036-03-26',
      time: '19:30',
    });
    expect(early.status).toBe(201);
    const across = await h
      .as('admin')
      .patch(`/special-events/${late.body.id}`, { date: '2035-09-01' });
    expect(across.status).toBe(409);
    expect(across.body.code).toBe('EVENT_MEMORIAL_TAKEN');
  });

  it('a new Memorial in the week starts with empty places (R-44)', async () => {
    // Created anew, and another event turned into the Memorial: both.
    for (const [year, how] of [
      ['2037', 'create'],
      ['2038', 'turn'],
    ] as const) {
      const W = monday(`${year}-03-25`);
      const gone = await h.as('admin').post('/special-events', {
        type: 'memorial',
        title: 'Вечеря (удалена)',
        date: `${year}-03-25`,
        time: '19:30',
      });
      expect(gone.status).toBe(201);
      await h
        .as('admin')
        .post('/duties/generate', { weekStartDate: W, eventType: 'memorial' });
      const leftover = await firstPlace(W, 'memorial');
      await h
        .as('admin')
        .patch(`/duties/${leftover}/assign`, { publisherId: boris });
      await h.as('admin').delete(`/special-events/${gone.body.id}`);
      let fresh;
      if (how === 'create') {
        fresh = await h.as('admin').post('/special-events', {
          type: 'memorial',
          title: 'Вечеря',
          date: `${year}-03-26`,
          time: '19:30',
        });
        expect(fresh.status).toBe(201);
      } else {
        const other = await h.as('admin').post('/special-events', {
          type: 'other',
          title: 'Особая встреча',
          date: `${year}-03-26`,
        });
        expect(other.status).toBe(201);
        fresh = await h.as('admin').patch(`/special-events/${other.body.id}`, {
          type: 'memorial',
          time: '19:30',
        });
        expect(fresh.status).toBe(200);
      }
      const left = await h.sql<{ id: string }>(
        `SELECT id FROM duties WHERE week_start_date = $1 AND event_type = 'memorial'
          AND (id = $2 OR publisher_id IS NOT NULL)`,
        [W, leftover],
      );
      // Its own places may be laid at once; none of them is the leftover,
      // and nobody stands in them yet.
      expect(left).toEqual([]);
      expect(await placesOf('boris')).not.toContain(`duty:${leftover}`);
      expect(await namedIn(leftover)).toEqual([boris]);
      expect((await journal(leftover))[0].after).toMatchObject({
        reason: 'left_by_removed_meeting',
        cause: 'new',
      });
    }
  });

  it('a new special meeting in the week starts with empty places (R-44)', async () => {
    const F = add(monday(today), 280);
    const visit = async (from: string, to: string) => {
      const r = await h.as('admin').post('/special-events', {
        type: 'branch_representative_visit',
        title: 'Визит представителя филиала',
        date: from,
        endDate: to,
      });
      expect(r.status).toBe(201);
      return r.body.id as string;
    };
    const v = await visit(add(F, 3), add(F, 6));
    const gone = await h.as('admin').post('/special-meetings', {
      visitId: v,
      date: add(F, 4),
      time: '15:00',
    });
    expect(gone.status).toBe(201);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: F, eventType: 'special' });
    const leftover = await firstPlace(F, 'special');
    await h
      .as('admin')
      .patch(`/duties/${leftover}/assign`, { publisherId: boris });
    await h.as('admin').delete(`/special-meetings/${gone.body.event.id}`);
    const fresh = await h.as('admin').post('/special-meetings', {
      visitId: v,
      date: add(F, 5),
      time: '16:00',
    });
    expect(fresh.status).toBe(201);
    const left = await h.sql<{ id: string }>(
      `SELECT id FROM duties WHERE week_start_date = $1 AND event_type = 'special'
          AND (id = $2 OR publisher_id IS NOT NULL)`,
      [F, leftover],
    );
    expect(left).toEqual([]);
    expect(await namedIn(leftover)).toEqual([boris]);
  });

  it('a past Memorial entered again keeps the places it had: history is frozen', async () => {
    // Third review: the day of a past event is locked, so a wrong day is
    // put right by removing and entering it again — its places stay.
    const [{ c }] = await h.sql<{ c: string }>(
      `SELECT id AS c FROM congregations LIMIT 1`,
    );
    const W = '2025-04-07';
    const first = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (прошла)',
      date: '2025-04-12',
      time: '19:30',
    });
    expect(first.status).toBe(201);
    const [{ id: served }] = await h.sql<{ id: string }>(
      `INSERT INTO duties (congregation_id, week_start_date, event_type, duty_type, slot_index, publisher_id)
       VALUES ($1, $2, 'memorial', 'attendant', 0, $3) RETURNING id`,
      [c, W, andrey],
    );
    await h.as('admin').delete(`/special-events/${first.body.id}`);
    const again = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря (прошла)',
      date: '2025-04-13',
      time: '19:30',
    });
    expect(again.status).toBe(201);
    const [still] = await h.sql<{ p: string }>(
      `SELECT publisher_id AS p FROM duties WHERE id = $1`,
      [served],
    );
    expect(still?.p).toBe(andrey);
    expect(await namedIn(served)).toEqual([]);
  });

  it('a Memorial turned into another kind and back keeps its own places', async () => {
    // Third review: no meeting was removed — nothing proves the places are
    // anybody else's, so they stay its own.
    const W = monday('2041-04-03');
    const m = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря',
      date: '2041-04-03',
      time: '19:30',
    });
    expect(m.status).toBe(201);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: W, eventType: 'memorial' });
    const place = await firstPlace(W, 'memorial');
    await h
      .as('admin')
      .patch(`/duties/${place}/assign`, { publisherId: boris });
    expect(
      (
        await h
          .as('admin')
          .patch(`/special-events/${m.body.id}`, { type: 'other' })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.as('admin').patch(`/special-events/${m.body.id}`, {
          type: 'memorial',
          time: '19:30',
        })
      ).status,
    ).toBe(200);
    const [still] = await h.sql<{ p: string }>(
      `SELECT publisher_id AS p FROM duties WHERE id = $1`,
      [place],
    );
    expect(still?.p).toBe(boris);
    expect(await namedIn(place)).toEqual([]);
  });

  it('places made after a removal stay with the live meeting, through a type round trip', async () => {
    // Fourth review: a removed Memorial in the week proved «leftovers» for
    // every later trigger, and took the live one's own brothers.
    const W = monday('2040-03-28');
    const a = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря A',
      date: '2040-03-28',
      time: '19:30',
    });
    expect(a.status).toBe(201);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: W, eventType: 'memorial' });
    const leftover = await firstPlace(W, 'memorial');
    await h
      .as('admin')
      .patch(`/duties/${leftover}/assign`, { publisherId: boris });
    await h.as('admin').delete(`/special-events/${a.body.id}`);
    const b = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря B',
      date: '2040-03-29',
      time: '19:30',
    });
    expect(b.status).toBe(201);
    expect(await namedIn(leftover)).toEqual([boris]);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: W, eventType: 'memorial' });
    const own = await firstPlace(W, 'memorial');
    await h.as('admin').patch(`/duties/${own}/assign`, { publisherId: andrey });
    await h
      .as('admin')
      .patch(`/special-events/${b.body.id}`, { type: 'other' });
    await h.as('admin').patch(`/special-events/${b.body.id}`, {
      type: 'memorial',
      time: '19:30',
    });
    const [still] = await h.sql<{ p: string }>(
      `SELECT publisher_id AS p FROM duties WHERE id = $1`,
      [own],
    );
    expect(still?.p).toBe(andrey);
    expect(await namedIn(own)).toEqual([]);
  });

  it('a place made before a removed meeting stood is not its leftover', async () => {
    // Fifth review: M1 turned into another kind, M2 made and removed in the
    // week, M1 turned back — M1's own place, made before M2 existed, stays.
    const W = monday('2042-04-02');
    const m1 = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря M1',
      date: '2042-04-02',
      time: '19:30',
    });
    expect(m1.status).toBe(201);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: W, eventType: 'memorial' });
    const own = await firstPlace(W, 'memorial');
    await h.as('admin').patch(`/duties/${own}/assign`, { publisherId: andrey });
    await h
      .as('admin')
      .patch(`/special-events/${m1.body.id}`, { type: 'other' });
    const m2 = await h.as('admin').post('/special-events', {
      type: 'memorial',
      title: 'Вечеря M2',
      date: '2042-04-03',
      time: '19:30',
    });
    expect(m2.status).toBe(201);
    await h.as('admin').delete(`/special-events/${m2.body.id}`);
    expect(
      (
        await h.as('admin').patch(`/special-events/${m1.body.id}`, {
          type: 'memorial',
          time: '19:30',
        })
      ).status,
    ).toBe(200);
    const [still] = await h.sql<{ p: string }>(
      `SELECT publisher_id AS p FROM duties WHERE id = $1`,
      [own],
    );
    expect(still?.p).toBe(andrey);
    expect(await namedIn(own)).toEqual([]);
  });

  it('the move itself never takes places of another live meeting of the kind', async () => {
    // Should two live Memorials ever stand in one week (old data, a path not
    // yet guarded), the places there belong to a live one: they stay, and
    // the moved meeting's places stay where they were.
    const [{ c }] = await h.sql<{ c: string }>(
      `SELECT id AS c FROM congregations LIMIT 1`,
    );
    const live = await h.sql<{ id: string; w: string }>(
      `SELECT id, to_char(date_trunc('week', date), 'YYYY-MM-DD') AS w
         FROM special_events WHERE type = 'memorial' AND deleted_at IS NULL
        ORDER BY date LIMIT 2`,
    );
    expect(live.length).toBe(2);
    const [p, q] = live;
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: q.w, eventType: 'memorial' });
    const theirs = await firstPlace(q.w, 'memorial');
    await h
      .as('admin')
      .patch(`/duties/${theirs}/assign`, { publisherId: boris });
    const moved = await h.app
      .get(MemorialService)
      .moveDuties(c, p.w, q.w, { movedEventId: p.id });
    expect(moved).toBe(0);
    const [still] = await h.sql<{ p: string }>(
      `SELECT publisher_id AS p FROM duties WHERE id = $1`,
      [theirs],
    );
    expect(still.p).toBe(boris);
  });

  it('a special meeting: the same, within its visit', async () => {
    const C = add(monday(today), 140);
    const D = add(C, 7);
    const visit = async (from: string, to: string) => {
      const r = await h.as('admin').post('/special-events', {
        type: 'branch_representative_visit',
        title: 'Визит представителя филиала',
        date: from,
        endDate: to,
      });
      expect(r.status).toBe(201);
      return r.body.id as string;
    };
    // A removed meeting in D, its place filled.
    const v2 = await visit(add(D, 3), add(D, 5));
    const wrong = await h.as('admin').post('/special-meetings', {
      visitId: v2,
      date: add(D, 4),
      time: '15:00',
    });
    expect(wrong.status).toBe(201);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: D, eventType: 'special' });
    const leftover = await firstPlace(D, 'special');
    await h
      .as('admin')
      .patch(`/duties/${leftover}/assign`, { publisherId: boris });
    expect(
      (await h.as('admin').delete(`/special-meetings/${wrong.body.event.id}`))
        .status,
    ).toBeLessThan(300);
    // The real one, its visit from Saturday of C to Tuesday of D.
    const v1 = await visit(add(C, 5), add(D, 1));
    const real = await h.as('admin').post('/special-meetings', {
      visitId: v1,
      date: add(C, 5),
      time: '16:00',
    });
    expect(real.status).toBe(201);
    await h
      .as('admin')
      .post('/duties/generate', { weekStartDate: C, eventType: 'special' });
    const place = await firstPlace(C, 'special');
    await h
      .as('admin')
      .patch(`/duties/${place}/assign`, { publisherId: andrey });

    const moved = await h
      .as('admin')
      .patch(`/special-meetings/${real.body.event.id}`, { date: add(D, 1) });
    expect(moved.status).toBe(200);

    const rows = await h.sql<{ id: string; w: string; p: string | null }>(
      `SELECT id, to_char(week_start_date, 'YYYY-MM-DD') AS w, publisher_id AS p
         FROM duties WHERE event_type = 'special' AND publisher_id IS NOT NULL`,
    );
    expect(rows).toEqual([{ id: place, w: D, p: andrey }]);
    expect(await placesOf('andrey')).toContain(`duty:${place}`);
    expect(await placesOf('boris')).not.toContain(`duty:${leftover}`);
    const said = await journal(leftover);
    expect(said).toHaveLength(1);
    expect(await namedIn(leftover)).toEqual([boris]);
    expect(said[0].after).toMatchObject({
      weekStartDate: D,
      eventType: 'special',
      reason: 'left_by_removed_meeting',
    });
  });
});
