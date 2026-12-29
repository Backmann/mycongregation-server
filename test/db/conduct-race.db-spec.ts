import { Harness, startHarness } from './harness';

/**
 * Two brothers tap in the same second at the start of the meeting (R-84,
 * 29 December 2026): the meeting has one row, one of them runs it, and the
 * other is told so — not «the server broke».
 */
describe('two first taps at once (real database)', () => {
  let h: Harness;

  const monday = (offsetWeeks: number): string => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 7 * offsetWeeks);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const tap = (week: string, device: string) =>
    h.as('admin').put('/conduct-live', {
      weekStartDate: week,
      eventType: 'midweek',
      epoch: 0,
      deviceId: device,
      state: { v: 1, index: 0 },
    });

  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('one runs it, the others are told; never an error of the server', async () => {
    // Several weeks, several devices: the two moments must really overlap.
    for (let i = 1; i <= 6; i++) {
      const week = monday(i);
      const answers = await Promise.all(
        ['a', 'b', 'c', 'd'].map((x) => tap(week, `device-000${x}`)),
      );
      const statuses = answers.map((a) => a.status).sort();
      expect(statuses).toEqual([200, 409, 409, 409]);
      for (const a of answers.filter((x) => x.status === 409))
        expect(a.body.code).toBe('CONDUCT_LIVE_NOT_YOURS');
    }
  });

  it('a first tap over a row not begun takes it only as it was seen', async () => {
    const week = monday(7);
    const take = (device: string, extra: object) =>
      h.as('admin').post('/conduct-live/take', {
        weekStartDate: week,
        eventType: 'midweek',
        deviceId: device,
        ...extra,
      });
    const running = { v: 1, index: 3, meetingStartedAt: 1 };
    // The chairman holds the start; the keeper's phone sees it and sleeps.
    const held = await tap(week, 'device-chair');
    const seen = held.body.live.updatedAt as string;
    // He begins and taps on; the epoch stays, the row does not.
    const go = await h.as('admin').put('/conduct-live', {
      weekStartDate: week,
      eventType: 'midweek',
      epoch: held.body.live.epoch,
      deviceId: 'device-chair',
      state: running,
    });
    expect(go.status).toBe(200);
    const late = await take('device-keeper', {
      seenUpdatedAt: seen,
      state: { v: 1, index: 5, missed: ['a'] },
    });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('CONDUCT_LIVE_NOT_YOURS');
    const [row] = await h.sql<{ i: string; d: string }>(
      `SELECT state->>'index' AS i, controller_device_id AS d FROM conduct_live
        WHERE week_start_date = $1 AND event_type = 'midweek'`,
      [week],
    );
    expect(row).toEqual({ i: '3', d: 'device-chair' });
    // Seen as it is: taken, the epoch one further. Asked by a person: always.
    const now = await take('device-keeper', {
      seenUpdatedAt: go.body.live.updatedAt,
      state: running,
    });
    expect(now.status).toBe(201);
    expect(now.body.live).toMatchObject({ mine: true, epoch: 2 });
    expect((await take('device-chair', {})).body.live.epoch).toBe(3);
  });

  it('a result keeps how the link did, and which part nobody timed', async () => {
    const week = monday(1);
    const seg = {
      key: 'treasures_talk',
      publisherIds: [],
      plannedSec: 600,
      actualSec: 0,
    };
    const r = await h.as('admin').put('/conduct-runs', {
      weekStartDate: week,
      eventType: 'midweek',
      segments: [{ ...seg, measured: false }, seg],
      totalSec: 6200,
      plannedSec: 6300,
      linkDrops: 2,
      linkDropSec: 41,
    });
    expect(r.status).toBe(200);
    const [row] = await h.sql<{ d: number; s: number; m: string | null }>(
      `SELECT link_drops AS d, link_drop_sec AS s, segments->0->>'measured' AS m
         FROM conduct_runs WHERE week_start_date = $1 AND event_type = 'midweek'`,
      [week],
    );
    expect(row).toEqual({ d: 2, s: 41, m: 'false' });
  });
});
