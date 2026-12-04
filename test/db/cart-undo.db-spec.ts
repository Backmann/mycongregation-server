import { Harness, startHarness } from './harness';

/**
 * The stand's layout (3 December 2026, undo R-11 stage 3, Lionel's «да»):
 * a day or week people asked for is not deleted at all — calling it off
 * keeps the shift and tells them; a layout nobody asked for comes back
 * with «Отменить», the very rows, right after the deletion only.
 */
describe('the stand: deleting the layout, and «Отменить» (real database)', () => {
  let h: Harness;
  let locA = '';
  let locB = '';

  const mondayIn = (weeks: number): string => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 7 * weeks);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const code = (res: { status: number; body: { code?: string } }) => [
    res.status,
    res.body.code,
  ];
  const build = async (week: string, locs: string[]) => {
    const res = await h.as('boss').post('/cart-weeks', {
      weekStartDate: week,
      startTime: '09:00',
      endTime: '12:00',
      daysOfWeek: [2, 4],
      locationIds: locs,
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const rows = (week: string) =>
    h.sql<{
      id: string;
      date: string;
      location_id: string;
      start_time: string;
    }>(
      `SELECT d.id, d.date::text AS date, d.location_id, d.start_time
         FROM cart_days d JOIN cart_weeks w ON w.id = d.week_id
        WHERE w.week_start_date = $1 ORDER BY d.date, d.location_id`,
      [week],
    );

  beforeAll(async () => {
    h = await startHarness();
    const card = async (login: string, role: 'elder' | 'publisher') => {
      const p = await h.addPublisher({
        firstName: login,
        lastName: 'Тест',
        gender: 'brother',
        appointment: role,
        baptismDate: '1990-01-01',
      });
      await h.sql(
        `UPDATE publishers SET status = 'active', status_manually_overridden = true,
                capabilities = '{"public_witnessing": true}'::jsonb WHERE id = $1`,
        [p],
      );
      return h.addUser({ login, role, publisherId: p });
    };
    const boss = await card('boss', 'elder');
    await card('anna', 'publisher');
    expect(
      (
        await h.as('admin').post('/responsibilities', {
          type: 'public_witnessing',
          userId: boss,
        })
      ).status,
    ).toBe(201);
    locA = (await h.as('boss').post('/cart-locations', { name: 'Bahnhof' }))
      .body.id;
    locB = (await h.as('boss').post('/cart-locations', { name: 'Markt' })).body
      .id;
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a draft week comes back whole: the same week, days, hours and call-offs; journalled; twice is once', async () => {
    const week = mondayIn(3);
    const id = await build(week, [locA, locB]);
    const [first] = await rows(week);
    await h.sql(`UPDATE cart_days SET start_time = '10:00' WHERE id = $1`, [
      first.id,
    ]);
    const before = await rows(week);
    expect(before).toHaveLength(4);
    expect((await h.as('boss').delete(`/cart-weeks/${id}`)).status).toBe(204);
    expect(await rows(week)).toEqual([]);
    expect((await h.as('anna').post(`/cart-weeks/${id}/restore`)).status).toBe(
      403,
    );
    expect((await h.as('boss').post(`/cart-weeks/${id}/restore`)).status).toBe(
      204,
    );
    expect(await rows(week)).toEqual(before);
    expect((await h.as('boss').post(`/cart-weeks/${id}/restore`)).status).toBe(
      204,
    );
    const lines = await h.sql<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_type = 'cart_week' AND entity_id = $1 ORDER BY created_at`,
      [id],
    );
    const actions = lines.map((l) => l.action);
    expect(actions.slice(-2)).toEqual(['DELETE', 'RESTORE']);
    expect(actions.filter((a) => a === 'RESTORE')).toHaveLength(1);
  });

  it('a day of the layout comes back; not after ten minutes', async () => {
    const week = mondayIn(4);
    await build(week, [locA]);
    const [day] = await rows(week);
    expect((await h.as('boss').delete(`/cart/days/${day.id}`)).status).toBe(
      204,
    );
    expect(
      (await h.as('boss').post(`/cart/days/${day.id}/restore`)).status,
    ).toBe(204);
    expect((await rows(week)).map((r) => r.id)).toContain(day.id);

    // Ten minutes on: set it up again instead.
    await h.as('boss').delete(`/cart/days/${day.id}`);
    await h.sql(
      `UPDATE audit_logs SET created_at = created_at - interval '11 minutes'
        WHERE entity_type = 'cart_day' AND entity_id = $1`,
      [day.id],
    );
    expect(
      code(await h.as('boss').post(`/cart/days/${day.id}/restore`)),
    ).toEqual([409, 'CART_UNDO_EXPIRED']);
  });

  it('a week made for that Monday since, or a place deleted since: it stays deleted', async () => {
    const week = mondayIn(5);
    const id = await build(week, [locB]);
    await h.as('boss').delete(`/cart-weeks/${id}`);
    const again = await build(week, [locA]);
    expect(code(await h.as('boss').post(`/cart-weeks/${id}/restore`))).toEqual([
      409,
      'CART_WEEK_TAKEN',
    ]);
    await h.as('boss').delete(`/cart-weeks/${again}`);

    const week2 = mondayIn(6);
    const locC = (
      await h.as('boss').post('/cart-locations', { name: 'Kirche' })
    ).body.id as string;
    const id2 = await build(week2, [locC]);
    await h.as('boss').delete(`/cart-weeks/${id2}`);
    // Unused now, the place can go.
    expect((await h.as('boss').delete(`/cart-locations/${locC}`)).status).toBe(
      204,
    );
    expect(code(await h.as('boss').post(`/cart-weeks/${id2}/restore`))).toEqual(
      [409, 'CART_PLACE_GONE'],
    );
  });

  it('call-offs come back with their day; two taps at once are one; a day made there since stands', async () => {
    const week = mondayIn(8);
    await build(week, [locA]);
    const [day] = await rows(week);
    expect(
      (
        await h.as('boss').post(`/cart/days/${day.id}/cancel`, {
          reason: 'Непогода',
        })
      ).status,
    ).toBeLessThan(300);
    const calls = () =>
      h.sql<{ id: string; reason: string }>(
        `SELECT id, reason FROM cart_cancellations WHERE day_id = $1`,
        [day.id],
      );
    const before = await calls();
    expect(before).toHaveLength(1);
    expect((await h.as('boss').delete(`/cart/days/${day.id}`)).status).toBe(
      204,
    );
    const both = await Promise.all([
      h.as('boss').post(`/cart/days/${day.id}/restore`),
      h.as('boss').post(`/cart/days/${day.id}/restore`),
    ]);
    expect(both.map((r) => r.status)).toEqual([204, 204]);
    expect(await calls()).toEqual(before);

    await h.as('boss').delete(`/cart/days/${day.id}`);
    // The same week built again: the day at that place and date is new.
    await build(week, [locA]);
    expect(
      code(await h.as('boss').post(`/cart/days/${day.id}/restore`)),
    ).toEqual([409, 'CART_DAY_TAKEN']);
  });

  it('anybody on the plan keeps the week, in any state: a guest put on a week still collecting', async () => {
    const week = mondayIn(9);
    const id = await build(week, [locA]);
    expect(
      (await h.as('boss').post(`/cart-weeks/${id}/open`)).status,
    ).toBeLessThan(300);
    const [day] = await rows(week);
    expect(
      (
        await h.as('boss').post(`/cart/days/${day.id}/assignments`, {
          externalName: 'Гость',
          startTime: '09:00',
          endTime: '10:00',
        })
      ).status,
    ).toBe(201);
    expect(code(await h.as('boss').delete(`/cart-weeks/${id}`))).toEqual([
      409,
      'CART_WEEK_HAS_PEOPLE',
    ]);
  });

  it('a week or a day people asked for is not deleted: called off instead', async () => {
    const week = mondayIn(7);
    const id = await build(week, [locA]);
    expect(
      (await h.as('boss').post(`/cart-weeks/${id}/open`)).status,
    ).toBeLessThan(300);
    const [day, other] = await rows(week);
    expect(
      (
        await h.as('anna').post(`/cart/days/${day.id}/requests`, {
          startTime: '09:00',
          endTime: '10:00',
        })
      ).status,
    ).toBe(201);
    expect(code(await h.as('boss').delete(`/cart/days/${day.id}`))).toEqual([
      409,
      'CART_DAY_HAS_REQUESTS',
    ]);
    expect(code(await h.as('boss').delete(`/cart-weeks/${id}`))).toEqual([
      409,
      'CART_WEEK_HAS_REQUESTS',
    ]);
    expect(await rows(week)).toHaveLength(2);
    // A day nobody asked for in the same week still goes.
    expect((await h.as('boss').delete(`/cart/days/${other.id}`)).status).toBe(
      204,
    );
  });
});
