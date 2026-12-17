import { Harness, startHarness } from './harness';
import { AuditLogService } from '../../src/audit-log/audit-log.service';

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
    expect(await placesOf('boris')).toEqual([]);
    const said = await journal(leftover);
    expect(said).toHaveLength(1);
    expect(await namedIn(leftover)).toEqual([boris]);
    expect(said[0].after).toMatchObject({
      weekStartDate: B,
      eventType: 'memorial',
      reason: 'left_by_removed_meeting',
    });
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
    expect(await placesOf('boris')).toEqual([]);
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
