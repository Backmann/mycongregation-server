import {
  TimekeeperReminderService,
  timekeeperText,
} from '../../src/conduct-live/timekeeper-reminder.service';
import { Harness, startHarness } from './harness';

/**
 * WHO KEEPS THE TIME, and that he is told a quarter of an hour before (R-86,
 * 29 December 2026): the brother named; where nobody is, the one on the Zoom.
 */
describe('the timekeeper and his reserve (real database)', () => {
  let h: Harness;
  let tenantId: string;
  let reminder: TimekeeperReminderService;
  const card: Record<string, string> = {};
  const user: Record<string, string> = {};

  const monday = (offsetWeeks: number): string => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 7 * offsetWeeks);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  /** A moment of the meeting's day; the congregation keeps UTC here. */
  const at = (week: string, dow: number, hhmm: string) => {
    const d = new Date(`${week}T${hhmm}:00Z`);
    d.setUTCDate(d.getUTCDate() + dow - 1);
    return d;
  };
  const duty = (
    week: string,
    kind: string,
    type: string,
    who: string | null,
    slot = 0,
  ) =>
    h.sql(
      `INSERT INTO duties (congregation_id, week_start_date, event_type, duty_type, slot_index, publisher_id, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, 9)`,
      [tenantId, week, kind, type, slot, who],
    );
  const told = (day: string, kind: string) =>
    h.sql<{ user_id: string; body: string; data: Record<string, unknown> }>(
      `SELECT user_id, body, data FROM notification_outbox
        WHERE kind = 'timekeeper_soon' AND dedupe_key LIKE $1`,
      [`timekeeper-soon:${day}:${kind}:%`],
    );
  const day = (d: Date) => d.toISOString().slice(0, 10);

  beforeAll(async () => {
    h = await startHarness();
    [{ congregation_id: tenantId }] = await h.sql<{ congregation_id: string }>(
      `SELECT congregation_id FROM users LIMIT 1`,
    );
    await h.sql(`UPDATE congregations SET timezone = 'UTC' WHERE id = $1`, [
      tenantId,
    ]);
    await h.sql(
      `INSERT INTO meeting_settings (congregation_id, effective_from, midweek_dow, midweek_time, weekend_dow, weekend_time, address, microphone_slots)
       VALUES ($1, '2020-01-01', 3, '19:00', 7, '13:00', 'Saal', 2)`,
      [tenantId],
    );
    for (const name of ['keeper', 'zoom', 'nologin']) {
      card[name] = await h.addPublisher({
        firstName: name,
        lastName: 'Test',
        gender: 'brother',
        appointment: 'publisher',
      });
      if (name === 'nologin') continue;
      user[name] = await h.addUser({
        login: `tk.${name}`,
        role: 'publisher',
        publisherId: card[name],
      });
    }
    reminder = h.app.get(TimekeeperReminderService);
  });
  afterAll(async () => {
    await h?.close();
  });

  const roles = async (who: string, week: string) => {
    const r = await h.as(who).get(`/conduct-live?week=${week}`);
    return { status: r.status, roles: r.body.roles };
  };

  it('named: he runs it, the Zoom does not', async () => {
    const week = monday(2);
    await duty(week, 'midweek', 'timekeeper', card.keeper);
    await duty(week, 'midweek', 'zoom', card.zoom);
    expect((await roles('tk.keeper', week)).roles).toMatchObject({
      mayRun: true,
      isTimekeeper: true,
      timekeeperReserve: false,
    });
    expect((await roles('tk.zoom', week)).status).toBe(403);
  });

  it('nobody named: the Zoom stands in, and may run it and save its result', async () => {
    const week = monday(3);
    await duty(week, 'midweek', 'timekeeper', null);
    await duty(week, 'midweek', 'zoom', card.zoom);
    expect((await roles('tk.zoom', week)).roles).toMatchObject({
      mayRun: true,
      isTimekeeper: true,
      hasTimekeeper: true,
      timekeeperReserve: true,
    });
    // The meeting is ahead: refused for its day, not for who he is.
    const save = await h.as('tk.zoom').put('/conduct-runs', {
      weekStartDate: week,
      eventType: 'midweek',
      segments: [{ key: 'a', publisherIds: [], plannedSec: 60, actualSec: 60 }],
      totalSec: 60,
      plannedSec: 60,
    });
    expect(save.status).toBe(409);
    expect(save.body.code).toBe('CONDUCT_RESULT_EARLY');
    // The weekend of that week has a duty of its own.
    const weekend = await h
      .as('tk.zoom')
      .get(`/conduct-live?week=${week}&kind=weekend`);
    expect(weekend.status).toBe(403);
  });

  it('he runs it, and another is named: it stays his until it is taken over', async () => {
    // This week's meeting, held today: only then is it run.
    const week = monday(0);
    const dow = ((new Date().getUTCDay() + 6) % 7) + 1;
    await h.sql(`UPDATE meeting_settings SET midweek_dow = $1`, [dow]);
    try {
      await duty(week, 'midweek', 'timekeeper', null);
      await duty(week, 'midweek', 'zoom', card.zoom);
      const state = { v: 1, index: 2, meetingStartedAt: Date.now() };
      const put = (epoch: number) =>
        h.as('tk.zoom').put('/conduct-live', {
          weekStartDate: week,
          eventType: 'midweek',
          epoch,
          deviceId: 'device-zoom',
          state,
          practice: false,
        });
      expect((await put(0)).status).toBe(200);
      await h.sql(
        `UPDATE duties SET publisher_id = $1
          WHERE week_start_date = $2 AND event_type = 'midweek' AND duty_type = 'timekeeper'`,
        [card.keeper, week],
      );
      expect((await put(1)).status).toBe(200);
      expect((await roles('tk.zoom', week)).roles).toMatchObject({
        mayRun: true,
        isTimekeeper: false,
      });
      const save = () =>
        h.as('tk.zoom').put('/conduct-runs', {
          weekStartDate: week,
          eventType: 'midweek',
          segments: [
            { key: 'a', publisherIds: [], plannedSec: 60, actualSec: 60 },
          ],
          totalSec: 60,
          plannedSec: 60,
        });
      expect((await save()).status).toBe(200);
      // Left since noon it is a try-out, not a meeting he runs.
      const age = (by: string) =>
        h.sql(
          `UPDATE conduct_live SET updated_at = now() - $1::interval WHERE week_start_date = $2`,
          [by, week],
        );
      await age('5 hours');
      expect((await roles('tk.zoom', week)).status).toBe(403);
      await age('1 minute');
      // Wiping it is no part of running it.
      const wipe = await h
        .as('tk.zoom')
        .delete(`/conduct-runs?week=${week}&kind=midweek`);
      expect(wipe.status).toBe(403);
      const taken = await h.as('tk.keeper').post('/conduct-live/take', {
        weekStartDate: week,
        eventType: 'midweek',
        deviceId: 'device-keeper',
        practice: false,
      });
      expect(taken.status).toBe(201);
      expect((await put(1)).status).toBe(403);
      expect((await save()).status).toBe(403);
      expect((await roles('tk.zoom', week)).status).toBe(403);
    } finally {
      await h.sql(`UPDATE meeting_settings SET midweek_dow = 3`);
    }
  });

  it('the Zoom without a sign-in cannot stand in: then it is the chairman’s', async () => {
    const week = monday(4);
    await duty(week, 'midweek', 'zoom', card.nologin);
    expect((await roles('admin', week)).roles).toMatchObject({
      hasTimekeeper: false,
      timekeeperReserve: false,
    });
  });

  it('is told in the last quarter of an hour, once, and only he', async () => {
    const week = monday(2);
    const meeting = at(week, 3, '19:00');
    await reminder.run(at(week, 3, '18:44'));
    expect(await told(day(meeting), 'midweek')).toHaveLength(0);
    await reminder.run(at(week, 3, '18:45'));
    await reminder.run(at(week, 3, '18:50'));
    const rows = await told(day(meeting), 'midweek');
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(user.keeper);
    expect(rows[0].body).toBe(timekeeperText('19:00', false, 'ru').body);
    expect(rows[0].data).toMatchObject({
      type: 'timekeeper_soon',
      week,
      kind: 'midweek',
    });
  });

  it('the reserve is told that he stands in; begun, nobody is told', async () => {
    const week = monday(3);
    const d = day(at(week, 3, '19:00'));
    await reminder.run(at(week, 3, '19:00'));
    expect(await told(d, 'midweek')).toHaveLength(0);
    await reminder.run(at(week, 3, '18:55'));
    const rows = await told(d, 'midweek');
    expect(rows.map((r) => r.user_id)).toEqual([user.zoom]);
    expect(rows[0].body).toBe(timekeeperText('19:00', true, 'ru').body);
  });

  it('a meeting not held (a convention) is reminded of to nobody', async () => {
    const week = monday(5);
    await duty(week, 'midweek', 'timekeeper', card.keeper);
    await duty(week, 'weekend', 'timekeeper', card.keeper);
    const start = day(at(week, 6, '10:00'));
    const end = day(at(week, 7, '10:00'));
    await h.sql(
      `INSERT INTO special_events (congregation_id, title, type, date, end_date, replaces_meeting)
       VALUES ($1, 'Kongress', 'regional_convention', $2, $3, true)`,
      [tenantId, start, end],
    );
    await reminder.run(at(week, 3, '18:50'));
    await reminder.run(at(week, 7, '12:50'));
    expect(await told(day(at(week, 3, '19:00')), 'midweek')).toHaveLength(0);
    expect(await told(end, 'weekend')).toHaveLength(0);
  });
});
