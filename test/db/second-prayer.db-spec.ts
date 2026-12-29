import { Harness, startHarness } from './harness';
import { AssignmentsService } from '../../src/assignments/assignments.service';
import { EventType } from '../../src/common/enums/event-type.enum';

/**
 * THE SECOND BROTHER GOES WITH THE GUEST (R-88), by every way the programme's
 * speaker is changed: the programme's window (two saves), «Приехал другой
 * докладчик», its undo, the swap of two weeks.
 */
describe('the second brother goes with the guest (real database)', () => {
  let h: Harness;
  let tenantId: string;
  const card: Record<string, string> = {};
  const user: Record<string, string> = {};
  let n = 0;

  /** A published weekend ahead of its own, with a guest and nobody second. */
  const weekend = async (guest: string | null = 'Guest One') => {
    n += 1;
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 7 * (n + 1));
    const week = d.toISOString().slice(0, 10);
    const make = async (key: string, order: number, speaker: string | null) =>
      (
        await h.sql<{ id: string }>(
          `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, part_order, speaker_name, status)
           VALUES ($1, $2, 'weekend', $3, $4, $5, 'published') RETURNING id`,
          [tenantId, week, key, order, speaker],
        )
      )[0].id;
    const talk = await make('public_talk_speaker', 1, guest);
    const prayer = await make('weekend_closing_prayer', 6, null);
    return { week, talk, prayer };
  };
  const patch = async (id: string, body: object) => {
    const r = await h.as('admin').patch(`/assignments/${id}`, body);
    expect(r.status).toBe(200);
  };
  const line = async (id: string) =>
    (
      await h.sql<{ who: string | null; second: string | null; news: boolean }>(
        `SELECT publisher_id AS who, second_publisher_id AS second, changed_since_publish AS news FROM assignments WHERE id = $1`,
        [id],
      )
    )[0];

  beforeAll(async () => {
    h = await startHarness();
    [{ congregation_id: tenantId }] = await h.sql<{ congregation_id: string }>(
      `SELECT congregation_id FROM users LIMIT 1`,
    );
    await h.sql(
      `INSERT INTO meeting_settings (congregation_id, effective_from, midweek_dow, midweek_time, weekend_dow, weekend_time, address, microphone_slots)
       VALUES ($1, '2020-01-01', 3, '19:00', 7, '13:00', 'Saal', 2)`,
      [tenantId],
    );
    for (const name of ['second', 'ours', 'third']) {
      card[name] = await h.addPublisher({
        firstName: name,
        lastName: 'Test',
        gender: 'brother',
        appointment: 'elder',
      });
      user[name] = await h.addUser({
        login: `sp.${name}`,
        role: 'publisher',
        publisherId: card[name],
      });
    }
  });
  afterAll(async () => {
    await h?.close();
  });

  it('the programme’s window: the guest off, our brother on — and back', async () => {
    const { talk, prayer } = await weekend();
    await patch(prayer, { publisherId: card.second });
    expect(await line(prayer)).toMatchObject({
      who: card.second,
      second: card.second,
    });
    await patch(talk, { speakerName: null, speakerCongregation: null });
    expect((await line(prayer)).who).toBe(card.second);
    await patch(talk, { publisherId: card.ours });
    expect(await line(prayer)).toEqual({
      who: null,
      second: card.second,
      news: true,
    });
    await patch(talk, { publisherId: null, speakerName: 'Guest One' });
    expect((await line(prayer)).who).toBe(card.second);
  });

  it('«Приехал другой докладчик» with one of ours, told to the second, and undone', async () => {
    const { week, talk, prayer } = await weekend(null);
    await patch(talk, { speakerName: 'Guest One' });
    await patch(prayer, { publisherId: card.second });
    const programme = h.app.get(AssignmentsService);
    await programme.notifyChanges(tenantId, week, EventType.WEEKEND);
    await h.sql(`DELETE FROM notification_outbox`);

    const r = await h.as('admin').post('/talk-exchange/replace-speaker', {
      weekStartDate: week,
      publisherId: card.ours,
    });
    expect([200, 201]).toContain(r.status);
    expect((await line(prayer)).who).toBeNull();
    await programme.notifyChanges(tenantId, week, EventType.WEEKEND);
    const told = await h.sql<{ user_id: string; body: string }>(
      `SELECT user_id, body FROM notification_outbox WHERE user_id = $1`,
      [user.second],
    );
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain('Заключительная молитва');

    const undo = await h
      .as('admin')
      .post(`/talk-exchange/${r.body.closed}/undo-replacement`, {});
    expect([200, 201]).toContain(undo.status);
    expect((await line(prayer)).who).toBe(card.second);
    // In the journal: the app did it, following the speaker.
    const log = await h.sql(`SELECT 1 FROM audit_logs WHERE entity_id = $1`, [
      prayer,
    ]);
    expect(log.length).toBeGreaterThanOrEqual(3);
  });

  it('taken off by hand, or inactive meanwhile, he does not come back', async () => {
    const one = await weekend(null);
    await patch(one.talk, { speakerName: 'Guest One' });
    await patch(one.prayer, { publisherId: card.second });
    await patch(one.talk, { speakerName: null });
    await patch(one.prayer, { publisherId: null });
    await patch(one.talk, { speakerName: 'Guest Two' });
    expect(await line(one.prayer)).toMatchObject({ who: null, second: null });

    const two = await weekend(null);
    await patch(two.talk, { speakerName: 'Guest One' });
    await patch(two.prayer, { publisherId: card.third });
    await patch(two.talk, { speakerName: null, publisherId: card.ours });
    expect((await line(two.prayer)).who).toBeNull();
    await h.sql(`UPDATE publishers SET deleted_at = now() WHERE id = $1`, [
      card.third,
    ]);
    await patch(two.talk, { publisherId: null, speakerName: 'Guest One' });
    expect(await line(two.prayer)).toMatchObject({ who: null, second: null });
    await h.sql(`UPDATE publishers SET deleted_at = NULL WHERE id = $1`, [
      card.third,
    ]);
  });

  it('off and on again before anybody was told: he hears nothing; after it, he does', async () => {
    const { week, talk, prayer } = await weekend(null);
    const programme = h.app.get(AssignmentsService);
    await patch(talk, { speakerName: 'Guest One' });
    await patch(prayer, { publisherId: card.second });
    await programme.notifyChanges(tenantId, week, EventType.WEEKEND);
    // By mistake, and put right within the ten minutes.
    await patch(talk, { speakerName: null, publisherId: card.ours });
    expect(await line(prayer)).toMatchObject({ who: null, news: true });
    await patch(talk, { publisherId: null, speakerName: 'Guest One' });
    expect(await line(prayer)).toMatchObject({ who: card.second, news: false });
    // The removal was said: the return is said too.
    await patch(talk, { speakerName: null, publisherId: card.ours });
    await programme.notifyChanges(tenantId, week, EventType.WEEKEND);
    await patch(talk, { publisherId: null, speakerName: 'Guest One' });
    expect(await line(prayer)).toMatchObject({ who: card.second, news: true });
  });

  it('another guest instead of the guest: the second stays', async () => {
    const { week, talk, prayer } = await weekend(null);
    await patch(talk, { speakerName: 'Guest One' });
    await patch(prayer, { publisherId: card.second });
    await h.as('admin').post('/talk-exchange/replace-speaker', {
      weekStartDate: week,
      speakerName: 'Guest Two',
    });
    expect((await line(prayer)).who).toBe(card.second);
  });

  it('named beside our own speaker on purpose, he stays whoever of ours speaks', async () => {
    const { talk, prayer } = await weekend(null);
    await patch(talk, { publisherId: card.ours });
    await patch(prayer, { publisherId: card.second });
    await patch(talk, { publisherId: card.third });
    expect((await line(prayer)).who).toBe(card.second);
  });

  it('two weeks swapped: each prayer follows its new speaker', async () => {
    const a = await weekend(null);
    const b = await weekend(null);
    await patch(a.talk, { speakerName: 'Guest One' });
    await patch(a.prayer, { publisherId: card.second });
    await patch(b.talk, { publisherId: card.ours });
    const r = await h.as('admin').post('/assignments/public-talk/swap', {
      eventType: 'weekend',
      sourceWeekStartDate: a.week,
      targetWeekStartDate: b.week,
      mode: 'swap',
    });
    expect([r.status, r.body.code ?? r.body.message]).toEqual([201, undefined]);
    expect((await line(a.prayer)).who).toBeNull();
    expect((await line(b.prayer)).who).toBeNull();
  });
});
