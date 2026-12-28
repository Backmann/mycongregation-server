import { Harness, startHarness } from './harness';
import {
  CART_SETTLE_MS,
  CartWeeksService,
} from '../../src/cart-weeks/cart-weeks.service';
import { NotificationsService } from '../../src/notifications/notifications.service';

/**
 * The nine weak places found before the stand is put to use (28 December
 * 2026): seen by walking the whole way on the stand's own screens, each held
 * here on a real database.
 */
describe('the stand before it is put to use (real database)', () => {
  let h: Harness;
  let tenant = '';
  let cart: CartWeeksService;
  let loc = '';
  const pid: Record<string, string> = {};
  const uid: Record<string, string> = {};

  const mondayIn = (weeks: number): string => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 7 * weeks);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const addDays = (iso: string, n: number) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  type Day = {
    id: string;
    date: string;
    plan?: { id: string; name: string; publisherId: string; gone?: boolean }[];
    cancellations: { startTime: string; endTime: string }[];
    warnings?: { events: { type: string }[]; alone: unknown[] };
  };
  const view = async (who: string, week: string) =>
    (await h.as(who).get(`/cart-weeks?weekStart=${week}`).expect(200)).body as {
      id: string;
      signupUntil: string | null;
      days: Day[];
    };
  const build = async (week: string, days: number[]) =>
    (
      await h
        .as('admin')
        .post('/cart-weeks', {
          weekStartDate: week,
          startTime: '09:00',
          endTime: '16:00',
          daysOfWeek: days,
          locationIds: [loc],
        })
        .expect(201)
    ).body.id as string;
  const put = async (day: string, who: string, a = '09:00', b = '11:00') =>
    (
      await h
        .as('admin')
        .post(`/cart/days/${day}/assignments`, {
          publisherId: pid[who],
          startTime: a,
          endTime: b,
        })
        .expect(201)
    ).body.id as string;
  const said = async (who?: string) =>
    (
      await h.sql<{
        kind: string;
        title: string;
        body: string;
        user_id: string;
      }>(
        `SELECT kind, title, body, user_id FROM notification_outbox WHERE kind LIKE 'cart%' ORDER BY created_at`,
      )
    ).filter((r) => !who || r.user_id === uid[who]);
  const quiet = () => h.sql(`DELETE FROM notification_outbox`);
  const settle = () =>
    cart.tellSettled(new Date(Date.now() + CART_SETTLE_MS + 1000));
  /** A published week three weeks on, Tuesday and Thursday, a and b on both. */
  const published = async (weeks: number) => {
    const week = mondayIn(weeks);
    const id = await build(week, [2, 4]);
    await h.as('admin').post(`/cart-weeks/${id}/open`, {}).expect(201);
    const [tue, thu] = (await view('admin', week)).days;
    // Straight in: the server lets one address ask only so often a minute.
    await h.sql(
      `INSERT INTO cart_assignments (congregation_id, day_id, publisher_id, start_time, end_time)
       SELECT $1, d, p, '09:00', '11:00' FROM unnest($2::uuid[]) d, unnest($3::uuid[]) p`,
      [tenant, [tue.id, thu.id], [pid.ada, pid.ben]],
    );
    await h.as('admin').post(`/cart-weeks/${id}/publish`).expect(201);
    await quiet();
    return { week, id, tue: tue.id, thu: thu.id };
  };
  const planId = async (week: string, day: string, who: string) =>
    (await view('admin', week)).days
      .find((d) => d.id === day)!
      .plan!.find((p) => p.publisherId === pid[who])!.id;

  beforeAll(async () => {
    h = await startHarness();
    cart = h.app.get(CartWeeksService);
    [{ id: tenant }] = await h.sql<{ id: string }>(
      `SELECT id FROM congregations LIMIT 1`,
    );
    for (const n of ['ada', 'ben', 'cid', 'boss']) {
      pid[n] = await h.addPublisher({
        firstName: n,
        lastName: 'Стоян',
        gender: 'brother',
        appointment: 'publisher',
        baptismDate: '1990-01-01',
      });
      await h.sql(
        `UPDATE publishers SET status = 'active', status_manually_overridden = true,
                capabilities = '{"public_witnessing": true}'::jsonb WHERE id = $1`,
        [pid[n]],
      );
      uid[n] = await h.addUser({
        login: n,
        role: 'publisher',
        publisherId: pid[n],
      });
    }
    await h
      .as('admin')
      .post('/responsibilities', {
        type: 'public_witnessing',
        userId: uid.boss,
      })
      .expect(201);
    loc = (await h.as('admin').post('/cart-locations', { name: 'Bahnhof' }))
      .body.id;
  });
  afterAll(async () => {
    await h?.close();
  });

  describe('one message for many taps', () => {
    it('taken off and put back: nobody hears anything', async () => {
      const w = await published(3);
      await h
        .as('admin')
        .delete(`/cart/assignments/${await planId(w.week, w.tue, 'ada')}`)
        .expect(204);
      await put(w.tue, 'ada');
      expect(await said()).toEqual([]);
      await settle();
      expect(await said()).toEqual([]);
      // Told, so the next pass has nothing left to look at.
      const [row] = await h.sql<{ at: string | null }>(
        `SELECT plan_changed_at AS at FROM cart_weeks WHERE id = $1`,
        [w.id],
      );
      expect(row.at).toBeNull();
    });

    it('several changes are one message to each, in words; a second pass is silent', async () => {
      const w = await published(4);
      await h
        .as('admin')
        .delete(`/cart/assignments/${await planId(w.week, w.tue, 'ada')}`)
        .expect(204);
      await put(w.tue, 'ada', '13:00', '15:00');
      await h
        .as('admin')
        .delete(`/cart/assignments/${await planId(w.week, w.thu, 'ada')}`)
        .expect(204);
      await put(w.thu, 'cid');
      await settle();
      const a = await said('ada');
      expect(a).toHaveLength(1);
      expect(a[0].title).toBe('Изменения в ваших сменах');
      expect(a[0].body.split('\n')).toEqual([
        expect.stringMatching(/^Изменилась: .*13:00–15:00/),
        expect.stringMatching(/^Снята: .*09:00–11:00/),
      ]);
      const b = await said('ben');
      expect(b).toHaveLength(1);
      expect(b[0].kind).toBe('cart_crew_changed');
      expect((await said('cid')).map((x) => x.kind)).toEqual(['cart_assigned']);
      await settle();
      expect(await said()).toHaveLength(3);
    });

    it('«не смогу» is said at once and not again as a change', async () => {
      const w = await published(5);
      await h
        .as('ada')
        .delete(`/cart/assignments/${await planId(w.week, w.tue, 'ada')}/mine`)
        .expect(204);
      expect((await said('ben')).map((x) => x.kind)).toEqual([
        'cart_partner_cancel',
      ]);
      await settle();
      expect(await said('ben')).toHaveLength(1);
      expect(await said('ada')).toEqual([]);
    });

    it('put on and giving it back within the ten minutes: each step is told in its turn', async () => {
      const w = await published(6);
      await put(w.tue, 'cid');
      await h
        .as('cid')
        .delete(`/cart/assignments/${await planId(w.week, w.tue, 'cid')}/mine`)
        .expect(204);
      const heard = ['cart_crew_changed', 'cart_partner_cancel'];
      expect((await said('ada')).map((x) => x.kind)).toEqual(heard);
      await settle();
      expect((await said('ada')).map((x) => x.kind)).toEqual(heard);
      expect((await said('boss')).map((x) => x.kind)).toEqual(['cart_cancel']);
    });

    it('taken off, and the day deleted a minute later: he still hears it', async () => {
      const w = await published(15);
      for (const who of ['ada', 'ben'])
        await h
          .as('admin')
          .delete(`/cart/assignments/${await planId(w.week, w.tue, who)}`)
          .expect(204);
      await h.as('admin').delete(`/cart/days/${w.tue}`).expect(204);
      for (const who of ['ada', 'ben'])
        expect((await said(who)).map((x) => x.kind)).toEqual([
          'cart_unassigned',
        ]);
      for (const who of ['ada', 'ben'])
        await h
          .as('admin')
          .delete(`/cart/assignments/${await planId(w.week, w.thu, who)}`)
          .expect(204);
      await h.as('admin').delete(`/cart-weeks/${w.id}`).expect(204);
      expect(await said('ada')).toHaveLength(2);
      expect(await said('ben')).toHaveLength(2);
    });

    it('taken off, and the day called off a minute later: he hears that he is off', async () => {
      const w = await published(16);
      await h
        .as('admin')
        .delete(`/cart/assignments/${await planId(w.week, w.tue, 'ada')}`)
        .expect(204);
      await h.as('admin').post(`/cart/days/${w.tue}/cancel`, {}).expect(201);
      expect((await said('ada')).map((x) => x.kind)).toEqual([
        'cart_unassigned',
      ]);
      await settle();
      expect(await said('ada')).toHaveLength(1);
      expect((await said('ben')).map((x) => x.kind)).toEqual([
        'cart_crew_changed',
        'cart_shift_cancelled',
      ]);
    });

    it('of two times that day one is called off and the other taken away: said, not silence', async () => {
      const w = await published(17);
      const second = await put(w.tue, 'ada', '13:00', '15:00');
      await settle();
      await h
        .as('admin')
        .post(`/cart/days/${w.tue}/cancel`, {
          startTime: '09:00',
          endTime: '11:00',
        })
        .expect(201);
      await quiet();
      await h.as('admin').delete(`/cart/assignments/${second}`).expect(204);
      await settle();
      const a = await said('ada');
      expect(a.map((x) => x.kind)).toEqual(['cart_unassigned']);
      expect(a[0].body).toContain('13:00–15:00');
    });

    it('moved, then «не смогу» before it was told: the partner of the first hour hears too', async () => {
      const w = await published(18);
      const id = await planId(w.week, w.tue, 'ada');
      await h
        .as('admin')
        .patch(`/cart/assignments/${id}`, {
          startTime: '13:00',
          endTime: '15:00',
        })
        .expect(200);
      await h.as('ada').delete(`/cart/assignments/${id}/mine`).expect(204);
      await settle();
      const b = await said('ben');
      expect(b.map((x) => x.kind)).toEqual(['cart_crew_changed']);
      expect(b[0].body).not.toContain('Стоян ada');
    });

    it('a failure while telling loses nothing and repeats nothing', async () => {
      const w = await published(19);
      await put(w.tue, 'cid');
      const broken = jest
        .spyOn(cart, 'nowFor')
        .mockRejectedValueOnce(new Error('the database went away'));
      await settle();
      broken.mockRestore();
      expect(await said()).toEqual([]);
      await settle();
      expect((await said('cid')).map((x) => x.kind)).toEqual(['cart_assigned']);
      expect(await said('ada')).toHaveLength(1);
    });

    it('one message that cannot be written down leaves nobody told, and nobody forgotten', async () => {
      const w = await published(22);
      await put(w.tue, 'cid');
      const gw = h.app.get(NotificationsService);
      const real = gw.prepare.bind(gw);
      let n = 0;
      const broken = jest.spyOn(gw, 'prepare').mockImplementation((i, em) => {
        n += 1;
        if (n === 2) throw new Error('the outbox is full');
        return real(i, em);
      });
      await settle();
      broken.mockRestore();
      expect(await said()).toEqual([]);
      await settle();
      expect(await said()).toHaveLength(3);
    });

    it('thirty passes at one moment do not stop the server, and say it once', async () => {
      const w = await published(23);
      await put(w.tue, 'cid');
      await Promise.all(Array.from({ length: 30 }, () => settle()));
      await h.as('admin').get('/cart-weeks/nearest').expect(200);
      expect(await said('cid')).toHaveLength(1);
      expect(await said('ada')).toHaveLength(1);
    }, 20000);

    it('the sweep leaves alone what is being sent this minute, and picks up what was left', async () => {
      await quiet();
      const row = async (age: string) =>
        (
          await h.sql<{ id: string }>(
            `INSERT INTO notification_outbox (congregation_id, user_id, title, body, data, kind, status, created_at)
             SELECT congregation_id, user_id, title, body, data, 'cart_crew_changed', 'pending', now() - $1::interval
               FROM (SELECT $2::uuid AS congregation_id, $3::uuid AS user_id, 'x' AS title, 'x' AS body, '{}'::jsonb AS data) v RETURNING id`,
            [age, tenant, uid.ada],
          )
        )[0].id;
      const fresh = await row('5 seconds');
      const left = await row('2 minutes');
      await h.app.get(NotificationsService).deliverDue();
      const state = Object.fromEntries(
        (
          await h.sql<{ id: string; status: string }>(
            `SELECT id, status FROM notification_outbox`,
          )
        ).map((r) => [r.id, r.status]),
      );
      expect(state[fresh]).toBe('pending');
      expect(state[left]).not.toBe('pending');
    });

    it('one time cut in two and half of it given back: nobody hears he was put on', async () => {
      const w = await published(20);
      const id = await planId(w.week, w.tue, 'ada');
      await h.as('admin').delete(`/cart/assignments/${id}`).expect(204);
      await put(w.tue, 'ada', '09:00', '10:00');
      const late = await put(w.tue, 'ada', '10:00', '11:00');
      await h.as('ada').delete(`/cart/assignments/${late}/mine`).expect(204);
      await settle();
      expect(await said('ada')).toEqual([]);
    });

    it('the whole day called off around a part already off: one message, and back only what is', async () => {
      const w = await published(21);
      await h
        .as('admin')
        .post(`/cart/days/${w.tue}/cancel`, {
          startTime: '10:00',
          endTime: '10:30',
        })
        .expect(201);
      await quiet();
      await h.as('admin').post(`/cart/days/${w.tue}/cancel`, {}).expect(201);
      expect((await said('ada')).map((x) => x.kind)).toEqual([
        'cart_shift_cancelled',
      ]);
      const offs = (await view('admin', w.week)).days[0]
        .cancellations as unknown as { id: string; startTime: string }[];
      await quiet();
      await h
        .as('admin')
        .delete(
          `/cart/cancellations/${offs.find((o) => o.startTime === '09:00')!.id}`,
        )
        .expect(204);
      const back = await said('ada');
      expect(back).toHaveLength(1);
      expect(back[0].body).toContain('09:00–10:00');
      expect(back[0].body).not.toContain('11:00');
    });

    it('a week published before this was kept: the first change is still told', async () => {
      const w = await published(7);
      await h.sql(
        `UPDATE cart_weeks SET told_plan = NULL, plan_changed_at = NULL WHERE id = $1`,
        [w.id],
      );
      await put(w.tue, 'cid');
      await settle();
      expect((await said('cid')).map((x) => x.kind)).toEqual(['cart_assigned']);
      expect((await said('ada')).map((x) => x.kind)).toEqual([
        'cart_crew_changed',
      ]);
    });

    it('what is within twelve hours goes out at once', async () => {
      const w = await published(8);
      const [{ d, m }] = await h.sql<{ d: string; m: number }>(
        `SELECT (now() AT TIME ZONE 'Europe/Berlin')::date::text AS d,
                (extract(hour FROM now() AT TIME ZONE 'Europe/Berlin') * 60)::int AS m`,
      );
      // Tomorrow early when the day is late, today's last hours otherwise.
      const late = m >= 14 * 60;
      const span = late ? ['00:00', '01:30'] : ['21:00', '23:30'];
      const near = late || m >= 9 * 60;
      await h.sql(
        `UPDATE cart_days SET date = $2, start_time = $3, end_time = $4 WHERE id = $1`,
        [w.tue, late ? addDays(d, 1) : d, span[0], span[1]],
      );
      await h.sql(
        `UPDATE cart_assignments SET start_time = $2, end_time = $3 WHERE day_id = $1`,
        [w.tue, span[0], span[1]],
      );
      await put(w.tue, 'cid', span[0], span[1]);
      expect((await said('cid')).map((x) => x.kind)).toEqual(
        near ? ['cart_assigned'] : [],
      );
      await settle();
      expect(await said('cid')).toHaveLength(1);
    });
  });

  it('three taps are one wish; two call-offs of a day are one, and a backward one none', async () => {
    const week = mondayIn(9);
    const id = await build(week, [2]);
    await h.as('admin').post(`/cart-weeks/${id}/open`, {}).expect(201);
    const day = (await view('admin', week)).days[0].id;
    const wishes = await Promise.all(
      [1, 2, 3].map(() =>
        h.as('ada').post(`/cart/days/${day}/requests`, {
          startTime: '09:00',
          endTime: '10:00',
        }),
      ),
    );
    expect(wishes.map((r) => r.status).sort()).toEqual([201, 400, 400]);
    const back = await h.as('admin').post(`/cart/days/${day}/cancel`, {
      startTime: '14:00',
      endTime: '10:00',
    });
    expect([back.status, back.body.code]).toEqual([400, 'CART_BAD_SPAN']);
    const part = await h.as('admin').post(`/cart/days/${day}/cancel`, {
      startTime: '12:00',
      endTime: '12:30',
    });
    expect(part.status).toBe(201);
    const whole = await Promise.all(
      [1, 2].map(() => h.as('admin').post(`/cart/days/${day}/cancel`, {})),
    );
    expect(whole.map((r) => r.status).sort()).toEqual([201, 409]);
    // The rest of the day around what was off already, nothing twice.
    const offs = (await view('admin', week)).days[0].cancellations;
    expect(offs.map((o) => `${o.startTime}-${o.endTime}`).sort()).toEqual([
      '09:00-12:00',
      '12:00-12:30',
      '12:30-16:00',
    ]);
  });

  it('the last day for signing up can be put right, within the week, while it is open', async () => {
    const week = mondayIn(10);
    const id = await build(week, [2, 4]);
    const move = (signupUntil: string | null, who = 'admin') =>
      h.as(who).patch(`/cart-weeks/${id}/signup-until`, { signupUntil });
    expect((await move(addDays(week, 1))).body.code).toBe(
      'CART_WEEK_NOT_COLLECTING',
    );
    await h
      .as('admin')
      .post(`/cart-weeks/${id}/open`, { signupUntil: addDays(week, 3) })
      .expect(201);
    expect((await move(addDays(week, 6))).body.code).toBe('CART_BAD_DEADLINE');
    expect((await move(addDays(week, 1), 'ada')).status).toBe(403);
    await move(addDays(week, 1)).expect(204);
    expect((await view('admin', week)).signupUntil).toBe(addDays(week, 1));
    await move(null).expect(204);
    expect((await view('admin', week)).signupUntil).toBeNull();
  });

  it('the section begins where there is something: open sign-up is found from this week', async () => {
    await h.sql(`DELETE FROM cart_weeks`);
    const near = async (who: string) =>
      (await h.as(who).get('/cart-weeks/nearest').expect(200)).body;
    expect(await near('ada')).toEqual({ weekStartDate: null, signup: null });
    const week = mondayIn(2);
    const id = await build(week, [2]);
    // A sketch is the arranger's own.
    expect((await near('ada')).weekStartDate).toBeNull();
    expect((await near('boss')).weekStartDate).toBe(week);
    await h.as('admin').post(`/cart-weeks/${id}/open`, {}).expect(201);
    expect(await near('ada')).toEqual({
      weekStartDate: week,
      signup: { weekStartDate: week, signupUntil: null, asked: false },
    });
    const day = (await view('admin', week)).days[0].id;
    await h
      .as('ada')
      .post(`/cart/days/${day}/requests`, {
        startTime: '09:00',
        endTime: '10:00',
      })
      .expect(201);
    expect((await near('ada')).signup.asked).toBe(true);
    expect((await near('ben')).signup.asked).toBe(false);
    // He has answered that one: the next open week is offered to him.
    const later = await build(mondayIn(4), [2]);
    await h.as('admin').post(`/cart-weeks/${later}/open`, {}).expect(201);
    expect((await near('ada')).signup).toMatchObject({
      weekStartDate: mondayIn(4),
      asked: false,
    });
    expect((await near('ben')).signup.weekStartDate).toBe(week);
    // No card, no sign-up to speak of.
    expect((await near('admin')).signup).toBeNull();
  });

  it('a day on a convention is marked for whoever arranges, and only for him', async () => {
    const week = mondayIn(12);
    await h.sql(
      `INSERT INTO special_events (congregation_id, title, type, date, end_date)
       VALUES ($1, 'Конгресс', 'regional_convention', $2, $3), ($1, 'Удалён', 'memorial', $4, NULL)`,
      [tenant, addDays(week, 4), addDays(week, 6), addDays(week, 1)],
    );
    await h.sql(
      `UPDATE special_events SET deleted_at = now() WHERE title = 'Удалён'`,
    );
    const id = await build(week, [2, 6]);
    const [tue, sat] = (await view('admin', week)).days;
    expect(tue.warnings!.events).toEqual([]);
    expect(sat.warnings!.events).toEqual([
      { type: 'regional_convention', title: 'Конгресс' },
    ]);
    await h.as('admin').post(`/cart-weeks/${id}/open`, {}).expect(201);
    expect((await view('ada', week)).days[1].warnings).toBeUndefined();
  });

  it('away since he was put on: whoever arranges hears it once, after ten minutes', async () => {
    const w = await published(13);
    const tue = (await view('admin', w.week)).days[0].date;
    const [ab] = await h.sql<{ id: string }>(
      `INSERT INTO absences (congregation_id, publisher_id, start_date) VALUES ($1, $2, $3) RETURNING id`,
      [tenant, pid.ada, tue],
    );
    await cart.tellMissing();
    expect(await said()).toEqual([]);
    await h.sql(
      `UPDATE cart_assignments SET created_at = now() - interval '1 day' WHERE publisher_id = $1`,
      [pid.ada],
    );
    await h.sql(
      `UPDATE absences SET updated_at = now() - interval '11 minutes' WHERE id = $1`,
      [ab.id],
    );
    await cart.tellMissing();
    await cart.tellMissing();
    const boss = await said('boss');
    expect(boss).toHaveLength(1);
    expect(boss[0].body).toContain('У Стоян ada отмечено отсутствие');
    // Known when he was put on: nothing to tell.
    await quiet();
    await h.sql(
      `UPDATE cart_assignments SET created_at = now() WHERE publisher_id = $1`,
      [pid.ada],
    );
    await cart.tellMissing();
    expect(await said()).toEqual([]);
    await h.sql(`DELETE FROM absences WHERE id = $1`, [ab.id]);
  });

  it('a card removed: his name stays for whoever arranges, the others do not count on him', async () => {
    const w = await published(14);
    await h.sql(`UPDATE publishers SET deleted_at = now() WHERE id = $1`, [
      pid.ben,
    ]);
    const day = (await view('admin', w.week)).days[0];
    expect(day.plan!.find((p) => p.publisherId === pid.ben)).toMatchObject({
      name: 'Стоян ben',
      gone: true,
    });
    // Without him the other stands alone — and is told so by the warning.
    expect(day.warnings!.alone).toHaveLength(1);
    const seen = (await view('ada', w.week)).days[0].plan!;
    expect(seen.map((p) => p.publisherId)).toEqual([pid.ada]);
    // Nor is he named as company, nor among those who asked.
    await put(w.tue, 'cid');
    await settle();
    expect((await said('ada'))[0].body).toMatch(/вместе: Стоян cid$/);
    await quiet();
    await cart.tellMissing();
    const boss = await said('boss');
    expect(boss.length).toBeGreaterThan(0);
    expect(boss[0].body).toContain('Стоян ben: карточка удалена');
  });
});
