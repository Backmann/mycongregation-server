import { Harness, startHarness } from './harness';

/**
 * WHO SAYS THE WEEKEND'S CLOSING PRAYER (R-87, 29 December 2026): the guest
 * who speaks, or the second brother when he leaves — the answer on the day,
 * who may give it, and what each of them is told.
 */
describe('the closing prayer behind a guest speaker (real database)', () => {
  let h: Harness;
  let tenantId: string;
  let week: string;
  let prayerId: string;
  let talkId: string;
  const card: Record<string, string> = {};

  const put = (who: string, stays: unknown, w = week) =>
    h.as(who).put('/conduct-live/guest-stays', { weekStartDate: w, stays });
  const part = async (
    partKey: string,
    order: number,
    who: string | null,
    speaker: string | null = null,
    w = week,
  ) =>
    (
      await h.sql<{ id: string }>(
        `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, part_order, part_title, publisher_id, speaker_name, status)
         VALUES ($1, $2, 'weekend', $3, $4, 'Song 151 and prayer', $5, $6, 'published') RETURNING id`,
        [tenantId, w, partKey, order, who, speaker],
      )
    )[0].id;
  const stored = async () =>
    (
      await h.sql<{
        speaker_stays: boolean | null;
        speaker_stays_for: string | null;
        changed_since_publish: boolean;
      }>(
        `SELECT speaker_stays, speaker_stays_for, changed_since_publish FROM assignments WHERE id = $1`,
        [prayerId],
      )
    )[0];
  const mine = async (who: string) => {
    const r = await h.as(who).get('/me/assignments');
    const items = (Array.isArray(r.body) ? r.body : r.body.items) as {
      weekStartDate: string;
      partKey: string;
      closingPrayer?: string;
    }[];
    return items.filter((x) => x.weekStartDate === week);
  };

  beforeAll(async () => {
    h = await startHarness();
    [{ congregation_id: tenantId }] = await h.sql<{ congregation_id: string }>(
      `SELECT congregation_id FROM users LIMIT 1`,
    );
    await h.sql(`UPDATE congregations SET timezone = 'UTC' WHERE id = $1`, [
      tenantId,
    ]);
    // The weekend meeting of THIS week is held today, whatever day it is.
    const now = new Date();
    const dow = ((now.getUTCDay() + 6) % 7) + 1;
    const d = new Date(now);
    d.setUTCDate(d.getUTCDate() - (dow - 1));
    week = d.toISOString().slice(0, 10);
    await h.sql(
      `INSERT INTO meeting_settings (congregation_id, effective_from, midweek_dow, midweek_time, weekend_dow, weekend_time, address, microphone_slots)
       VALUES ($1, '2020-01-01', $2, '19:00', $3, '13:00', 'Saal', 2)`,
      [tenantId, dow === 3 ? 2 : 3, dow],
    );
    for (const name of ['chair', 'second', 'other']) {
      card[name] = await h.addPublisher({
        firstName: name,
        lastName: 'Test',
        gender: 'brother',
        appointment: 'publisher',
      });
      await h.addUser({
        login: `cp.${name}`,
        role: 'publisher',
        publisherId: card[name],
      });
    }
    await part('weekend_chairman', 0, card.chair);
    talkId = await part('public_talk_speaker', 1, null, 'Guest One');
    prayerId = await part('weekend_closing_prayer', 6, card.second);
  });
  afterAll(async () => {
    await h?.close();
  });

  it('only the hands that run the meeting answer', async () => {
    expect((await put('cp.other', false)).status).toBe(403);
    expect((await put('cp.second', false)).status).toBe(403);
    expect((await stored()).speaker_stays).toBeNull();
  });

  it('nobody has answered: the second brother reads that it is only if he leaves', async () => {
    expect((await mine('cp.second'))[0]).toMatchObject({
      partKey: 'weekend_closing_prayer',
      closingPrayer: 'second',
    });
  });

  it('the chairman says he leaves: kept, seen at the next ask, nobody is announced', async () => {
    const live = () =>
      h.as('cp.chair').get(`/conduct-live?week=${week}&kind=weekend`);
    const before = (await live()).body.programmeStamp;
    const r = await put('cp.chair', false);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ stays: false });
    expect(await stored()).toMatchObject({
      speaker_stays: false,
      changed_since_publish: false,
    });
    expect((await live()).body.programmeStamp).not.toBe(before);
    // Now the prayer is simply his.
    expect((await mine('cp.second'))[0].closingPrayer).toBeUndefined();
    const told = await h.sql(
      `SELECT 1 FROM notification_outbox WHERE kind = 'schedule'`,
    );
    expect(told).toHaveLength(0);
    const log = await h.sql<{ changes: unknown }>(
      `SELECT * FROM audit_logs WHERE entity_id = $1`,
      [prayerId],
    );
    expect(log).toHaveLength(1);
  });

  it('another guest: the answer about the first stands no more', async () => {
    // As on the day itself: «Приехал другой докладчик», by his name alone.
    const r = await h.as('admin').post('/talk-exchange/replace-speaker', {
      weekStartDate: week,
      speakerName: 'Guest Two',
    });
    expect([200, 201]).toContain(r.status);
    expect((await mine('cp.second'))[0].closingPrayer).toBe('second');
  });

  it('may be said again, and taken back', async () => {
    expect((await put('cp.chair', true)).body).toEqual({ stays: true });
    expect((await stored()).speaker_stays).toBe(true);
    expect((await mine('cp.second'))[0].closingPrayer).toBe('free');
    expect((await put('cp.chair', null)).body).toEqual({ stays: null });
    expect(await stored()).toMatchObject({
      speaker_stays: null,
      speaker_stays_for: null,
    });
    expect((await put('cp.chair', 'maybe')).status).toBe(400);
  });

  it('a week ahead is not answered yet; our own speaker is not asked about', async () => {
    const next = new Date(`${week}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 7);
    const w = next.toISOString().slice(0, 10);
    await part('weekend_chairman', 0, card.chair, null, w);
    expect((await put('cp.chair', false, w)).body.code).toBe(
      'CONDUCT_NOT_TODAY',
    );
    await h.sql(
      `UPDATE assignments SET publisher_id = $2, speaker_name = NULL, talk_exchange_id = NULL WHERE id = $1`,
      [talkId, card.other],
    );
    await h.sql(`UPDATE assignments SET publisher_id = NULL WHERE id = $1`, [
      prayerId,
    ]);
    const r = await put('cp.chair', false);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('CLOSING_PRAYER_NO_GUEST');
    expect((await mine('cp.other'))[0]).toMatchObject({
      partKey: 'public_talk_speaker',
      closingPrayer: 'too',
    });
  });
});
