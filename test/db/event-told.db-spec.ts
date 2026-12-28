import { EventNotificationsService } from '../../src/special-events/event-notifications.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { EventTold1967000000000 } from '../../src/migrations/1967000000000-EventTold';
import { Harness, startHarness } from './harness';

/**
 * One message for many edits of an event (special-events R-14, 28 December
 * 2026): people hear how it stands once its keeper has left it alone, and
 * nothing when it stands as they were told.
 */
describe('what the congregation is told about an event (real database)', () => {
  let h: Harness;
  let events: EventNotificationsService;
  let member = '';

  const DAY = 86400000;
  /** An hour UTC so many days from now: noon in Berlin is 11:00. */
  const at = (days: number, hour = '11:00') =>
    new Date(
      `${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T${hour}:00Z`,
    );
  const iso = (days: number) => at(days).toISOString().slice(0, 10);
  const admin = () => h.as('admin');
  const settle = (when = at(1)) => events.tellSettled(when);
  const said = async () =>
    (
      await h.sql<{ title: string; body: string }>(
        `SELECT title, body FROM notification_outbox WHERE kind = 'special_event' AND user_id = $1 ORDER BY created_at`,
        [member],
      )
    ).map((r) => `${r.title} | ${r.body}`);
  const quiet = () => h.sql(`DELETE FROM notification_outbox`);
  const make = async (body: Record<string, unknown> = {}) => {
    const r = await admin().post('/special-events', {
      title: 'Субботник',
      type: 'other',
      date: iso(60),
      time: '10:00',
      ...body,
    });
    expect(r.status).toBe(201);
    return r.body as { id: string };
  };
  const edit = async (id: string, body: Record<string, unknown>) => {
    const r = await admin().patch(`/special-events/${id}`, body);
    expect(r.status).toBe(200);
    return r.body as Record<string, unknown>;
  };

  beforeAll(async () => {
    h = await startHarness();
    events = h.app.get(EventNotificationsService);
    member = await h.addUser({ login: 'member', role: 'publisher' });
  });
  afterAll(async () => {
    await h?.close();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await quiet();
    await h.sql(`DELETE FROM special_events`);
  });

  it('entered, put right twice, removed and brought back: one message', async () => {
    const { id } = await make();
    await edit(id, { time: '11:00' });
    await edit(id, { time: '11:30' });
    expect((await admin().delete(`/special-events/${id}`)).status).toBe(204);
    expect(
      (await admin().post(`/special-events/${id}/restore`, {})).status,
    ).toBe(201);
    expect(await said()).toEqual([]);
    await settle();
    const all = await said();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatch(/^Новое событие: Субботник \| .*11:30/);
    await settle(at(2));
    expect(await said()).toHaveLength(1);
  });

  it('there and back again within a sitting: silence; an hour said long ago comes back: said', async () => {
    const { id } = await make();
    await settle();
    await quiet();
    await edit(id, { time: '14:00' });
    await edit(id, { time: '10:00' });
    await settle();
    expect(await said()).toEqual([]);
    for (const time of ['14:00', '11:30', '14:00']) {
      await edit(id, { time });
      await settle();
    }
    const all = await said();
    expect(all).toHaveLength(3);
    expect(all[2]).toContain('14:00');
  });

  it('removed before anyone heard of it: nobody ever does; after: cancelled, then on again', async () => {
    const a = await make();
    await admin().delete(`/special-events/${a.id}`);
    await settle();
    expect(await said()).toEqual([]);

    const b = await make();
    await settle();
    await admin().delete(`/special-events/${b.id}`);
    await settle();
    await admin().post(`/special-events/${b.id}/restore`, {});
    await settle();
    expect((await said()).map((s) => s.split(':')[0])).toEqual([
      'Новое событие',
      'Отменено',
      'Снова в силе',
    ]);
  });

  it('waits five minutes; one when it is near, was near as people know it, or is removed', async () => {
    const minutes = async (id: string) => {
      const [{ t }] = await h.sql<{ t: Date }>(
        `SELECT tell_changed_at AS t FROM special_events WHERE id = $1`,
        [id],
      );
      // The same instant tomorrow noon, whatever hour the test runs at.
      await h.sql(
        `UPDATE special_events SET tell_changed_at = $2 WHERE id = $1`,
        [id, at(1)],
      );
      expect(t).toBeTruthy();
      const after = (m: number) => new Date(at(1).getTime() + m * 60000);
      if ((await settle(after(2))) === 1) return 1;
      expect(await settle(after(4))).toBe(0);
      return (await settle(after(5))) === 1 ? 5 : null;
    };
    const far = await make();
    expect(await minutes(far.id)).toBe(5);
    await edit(far.id, { date: iso(2) });
    expect(await minutes(far.id)).toBe(1);
    // People expect it tomorrow: that it is not, they must hear soon.
    await edit(far.id, { date: iso(90) });
    expect(await minutes(far.id)).toBe(1);
    await admin().delete(`/special-events/${far.id}`);
    expect(await minutes(far.id)).toBe(1);
  });

  it('at night nothing settles: the evening’s changes are one message in the morning', async () => {
    const { id } = await make();
    expect(await settle(at(1, '21:30'))).toBe(0);
    await edit(id, { time: '12:00' });
    expect(await settle(at(2, '11:00'))).toBe(1);
    expect(await said()).toHaveLength(1);
  });

  it('a new note is told only when asked, and the asking outlives the next edit', async () => {
    const { id } = await make();
    await settle();
    await quiet();
    await edit(id, { note: 'Возьмите перчатки' });
    await settle();
    expect(await said()).toEqual([]);
    const out = await edit(id, { note: 'Возьмите **лопаты**', tell: true });
    for (const k of ['tell', 'told', 'tellChangedAt', 'tellAsked'])
      expect(out).not.toHaveProperty(k);
    await edit(id, { mapUrl: 'https://example.org/m' });
    await settle();
    const all = await said();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatch(/^Изменение: Субботник \| .*Возьмите лопаты$/);
  });

  it('the many saves of a visit do not lose what was said', async () => {
    const { id } = await make({
      title: 'Посещение',
      type: 'circuit_overseer_visit',
      date: iso(60),
      time: undefined,
    });
    await settle();
    await quiet();
    await edit(id, { note: 'Ещё одна заметка', coFirstName: 'Иван' });
    await settle();
    expect(await said()).toEqual([]);
  });

  it('a visit, the Memorial, a campaign and a convention from entry to cancellation', async () => {
    const kinds: [Record<string, unknown>, Record<string, unknown>][] = [
      [
        { type: 'circuit_overseer_visit', title: 'Посещение', time: undefined },
        { coMidweekDow: 4 },
      ],
      [
        { type: 'memorial', title: 'Вечеря', elsewhere: true, time: undefined },
        { time: '19:30' },
      ],
      [
        {
          type: 'campaign',
          title: 'Кампания',
          endDate: iso(80),
          time: undefined,
        },
        { endDate: iso(90) },
      ],
      [
        {
          type: 'regional_convention',
          title: 'Конгресс',
          endDate: iso(62),
          time: '09:20',
        },
        { address: 'Dortmund' },
      ],
    ];
    for (const [body, change] of kinds) {
      const { id } = await make(body);
      await settle();
      await edit(id, change);
      await settle();
      expect((await admin().delete(`/special-events/${id}`)).status).toBe(204);
      await settle();
      const all = await said();
      expect([body.type, all.map((s) => s.split(':')[0])]).toEqual([
        body.type,
        ['Новое событие', 'Изменение', 'Отменено'],
      ]);
      await quiet();
      await h.sql(`DELETE FROM special_events`);
    }
  });

  it('a past event entered for the record is told to nobody', async () => {
    await make({ date: iso(-30) });
    expect(await settle()).toBe(0);
    expect(await said()).toEqual([]);
    const [{ n }] = await h.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM special_events WHERE tell_changed_at IS NOT NULL`,
    );
    expect(n).toBe(0);
  });

  it('when writing it down fails, nothing is remembered as told, and the next minute says it', async () => {
    const { id } = await make();
    jest
      .spyOn(h.app.get(NotificationsService), 'prepare')
      .mockRejectedValueOnce(new Error('no'));
    expect(await settle()).toBe(0);
    expect(await said()).toEqual([]);
    expect(await settle()).toBe(1);
    expect(await said()).toHaveLength(1);
    expect(id).toBeTruthy();
  });

  it('a convention cut short on its last evening: they hear it in the morning', async () => {
    const { id } = await make({
      type: 'regional_convention',
      title: 'Конгресс',
      date: iso(1),
      endDate: iso(3),
    });
    await settle();
    await quiet();
    await edit(id, { endDate: iso(2) });
    expect(await settle(at(2, '21:30'))).toBe(0);
    expect(await settle(at(3))).toBe(1);
    expect((await said())[0]).toMatch(/^Изменение: Конгресс/);
  });

  it('an event announced by the server before this one: its end is told', async () => {
    const a = await make();
    const b = await make();
    await h.sql(
      `UPDATE special_events SET told = NULL, tell_changed_at = NULL`,
    );
    await admin().delete(`/special-events/${a.id}`);
    await edit(b.id, { time: '12:00' });
    await settle();
    expect((await said()).map((s) => s.split(':')[0]).sort()).toEqual([
      'Изменение',
      'Отменено',
    ]);
  });

  it('what is tomorrow does not wait in the last minutes before the night', async () => {
    const { id } = await make({ date: iso(2) });
    const [{ off }] = await h.sql<{ off: number }>(
      `SELECT extract(epoch FROM (($1::date + time '20:57') AT TIME ZONE 'Europe/Berlin'))::float8 AS off`,
      [iso(1)],
    );
    const late = new Date(off * 1000);
    await h.sql(
      `UPDATE special_events SET tell_changed_at = $2 WHERE id = $1`,
      [id, late],
    );
    expect(await settle(new Date(late.getTime() + 5000))).toBe(1);
  });

  it('a pass between the mark and the save loses nothing', async () => {
    const { id } = await make();
    await settle();
    await quiet();
    const touch = events.touch.bind(events);
    jest.spyOn(events, 'touch').mockImplementation(async (...a) => {
      await touch(...a);
      if (!a[2]) await settle(); // as in the last minutes before the night
    });
    await edit(id, { time: '08:00' });
    await settle();
    await admin().delete(`/special-events/${id}`);
    await settle();
    expect((await said()).map((s) => s.split(':')[0])).toEqual([
      'Изменение',
      'Отменено',
    ]);
  });

  it('one row that cannot be taken does not stop the others', async () => {
    await h.addUser({ login: 'third', role: 'publisher' });
    await make();
    jest.spyOn(NotificationsService, 'computeNotBefore').mockReturnValue(null);
    const n = h.app.get(NotificationsService);
    const repo = (
      n as unknown as { outboxRepo: { update: () => Promise<unknown> } }
    ).outboxRepo;
    jest.spyOn(repo, 'update').mockRejectedValueOnce(new Error('no'));
    expect(await settle()).toBe(1);
    const pending = () =>
      h.sql(`SELECT 1 FROM notification_outbox WHERE status = 'pending'`);
    expect(await pending()).toHaveLength(1);
    await n.deliverDue(new Date(Date.now() + 120_000));
    expect(await pending()).toHaveLength(0);
  });

  it('a sweep in the middle of the sending does not send twice', async () => {
    await h.addUser({ login: 'second', role: 'publisher' });
    await make();
    const n = h.app.get(NotificationsService);
    const push = (
      n as unknown as { push: { sendToUsers: (...a: unknown[]) => unknown } }
    ).push;
    const to: unknown[] = [];
    let swept = false;
    jest.spyOn(push, 'sendToUsers').mockImplementation(async (...a) => {
      to.push((a[1] as string[])[0]);
      if (!swept) {
        swept = true;
        await n.deliverDue(new Date(Date.now() + 120_000));
      }
      return new Map();
    });
    await h.sql(`UPDATE special_events SET tell_changed_at = $1`, [at(-1)]);
    const rows = await h.sql<{ id: string }>(`SELECT id FROM users`);
    // Whatever hour the test runs at: written down as in the day.
    jest.spyOn(NotificationsService, 'computeNotBefore').mockReturnValue(null);
    expect(await settle(new Date())).toBe(1);
    expect(to).toHaveLength(rows.length);
    expect(new Set(to).size).toBe(rows.length);
    const left = await h.sql(
      `SELECT 1 FROM notification_outbox WHERE status = 'pending' OR not_before IS NOT NULL`,
    );
    expect(left).toEqual([]);
  });

  it('two passes at once say it once', async () => {
    await make();
    const both = await Promise.all([settle(), settle()]);
    expect(both.sort()).toEqual([0, 1]);
    expect(await said()).toHaveLength(1);
  });

  it('events from before are taken as told the way they stand', async () => {
    const { id } = await make({ note: 'Старая заметка', endDate: iso(61) });
    await h.sql(
      `UPDATE special_events SET told = NULL, tell_changed_at = NULL`,
    );
    const q = h.db.createQueryRunner();
    await new EventTold1967000000000().up(q);
    await q.release();
    // Saved with nothing new, then really changed.
    await edit(id, { note: 'Старая заметка', tell: true });
    expect(await settle()).toBe(0);
    await edit(id, { time: '12:00' });
    expect(await settle()).toBe(1);
    expect((await said())[0]).toMatch(/^Изменение: /);
  });

  it('refuses a day that does not exist, a name of spaces, a convention of years', async () => {
    const refused = async (body: Record<string, unknown>) => {
      const r = await admin().post('/special-events', {
        title: 'x',
        type: 'other',
        date: iso(60),
        ...body,
      });
      return [r.status, (r.body as { code?: string }).code];
    };
    expect(await refused({ date: '2099-02-31' })).toEqual([
      400,
      'EVENT_DATE_INVALID',
    ]);
    expect(await refused({ title: '   ' })).toEqual([
      400,
      'EVENT_TITLE_NEEDED',
    ]);
    expect(
      await refused({ type: 'regional_convention', endDate: iso(3000) }),
    ).toEqual([400, 'EVENT_TOO_LONG']);
  });

  it('counts whom a school would invite, for the keepers only', async () => {
    const id = await h.addPublisher({
      firstName: 'Пётр',
      lastName: 'Тест',
      gender: 'brother',
      baptismDate: '2001-01-01',
    });
    const url = `/special-events/invited-count?type=kingdom_ministry_school_elders&date=${iso(60)}`;
    expect((await admin().get(url)).body).toEqual({ count: 0 });
    await h.sql(`UPDATE publishers SET appointment = 'elder' WHERE id = $1`, [
      id,
    ]);
    expect((await admin().get(url)).body).toEqual({ count: 1 });
    expect((await h.as('member').get(url)).status).toBe(403);
  });
});
