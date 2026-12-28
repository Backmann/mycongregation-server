import { DataSource } from 'typeorm';
import { Harness, startHarness } from './harness';
import { RetentionService } from '../../src/retention/retention.service';
import { CoVisitTemplateService } from '../../src/special-events/co-visit-template.service';
import { SpecialEvent } from '../../src/entities/special-event.entity';

/**
 * Removal by the retention rules (R-20, 28 November 2026): the switched-on
 * rules take what is past its time — for good — and nothing else: not what is
 * still within its time, not a rule left counting, not another congregation.
 */
describe('retention: the switched-on rules remove (real database)', () => {
  let h: Harness;
  let tenantId: string;
  let otherTenant: string;

  beforeAll(async () => {
    h = await startHarness();
    [{ congregation_id: tenantId }] = await h.sql<{ congregation_id: string }>(
      `SELECT congregation_id FROM users LIMIT 1`,
    );
    [{ id: otherTenant }] = await h.sql<{ id: string }>(
      `INSERT INTO congregations (name, country, language, timezone) SELECT 'Другое собрание', country, language, timezone FROM congregations LIMIT 1 RETURNING id`,
    );
  });
  afterAll(async () => {
    await h?.close();
  });

  const one = async (sql: string, args: unknown[]) =>
    (await h.sql<{ id: string }>(sql, args))[0].id;
  const exists = async (table: string, id: string) =>
    (await h.sql(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).length === 1;

  it('erases what is past its time, keeps the rest, and says how many', async () => {
    const pub = await h.addPublisher({
      firstName: 'Стирание',
      lastName: 'Тест',
    });
    const absence = (end: string, deleted: string | null, cong = tenantId) =>
      one(
        `INSERT INTO absences (congregation_id, publisher_id, start_date, end_date, deleted_at)
         VALUES ($1, $2, current_date - 200, ${end}, ${deleted ?? 'NULL'}) RETURNING id`,
        [cong, pub],
      );
    const endedLongAgo = await absence('current_date - 100', null);
    // Three months (R-21): one ended two months ago is still kept.
    const endedYesterday = await absence('current_date - 60', null);
    const deletedLongAgo = await absence(
      'current_date - 1',
      `now() - interval '40 days'`,
    );

    // A visit deleted 40 days ago, with its own item and an absence made for it.
    const visit = await one(
      `INSERT INTO special_events (congregation_id, title, date, type, deleted_at)
       VALUES ($1, 'Визит', current_date + 30, 'circuit_overseer_visit', now() - interval '40 days') RETURNING id`,
      [tenantId],
    );
    const visitItem = await one(
      `INSERT INTO co_visit_items (congregation_id, special_event_id, kind, item_date)
       VALUES ($1, $2, 'field', current_date + 30) RETURNING id`,
      [tenantId, visit],
    );
    const absenceForVisit = await one(
      `INSERT INTO absences (congregation_id, publisher_id, start_date, end_date, special_event_id)
       VALUES ($1, $2, current_date + 29, current_date + 31, $3) RETURNING id`,
      [tenantId, pub, visit],
    );
    // A visiting speaker and a journal entry deleted 40 days ago that nothing
    // points at any more.
    const speaker = await one(
      `INSERT INTO visiting_speakers (congregation_id, first_name, deleted_at)
       VALUES ($1, 'Гость', now() - interval '40 days') RETURNING id`,
      [tenantId],
    );
    const exchange = await one(
      `INSERT INTO talk_exchange (congregation_id, direction, date, deleted_at)
       VALUES ($1, 'incoming', current_date - 20, now() - interval '40 days') RETURNING id`,
      [tenantId],
    );
    const partDeleted = await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, deleted_at)
       VALUES ($1, current_date - 20, 'weekend', 'reader', now() - interval '40 days') RETURNING id`,
      [tenantId],
    );
    const partDeletedRecently = await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, deleted_at)
       VALUES ($1, current_date - 20, 'weekend', 'chairman', now() - interval '10 days') RETURNING id`,
      [tenantId],
    );
    // A rule left counting: an external congregation deleted 40 days ago stays.
    const externalKept = await one(
      `INSERT INTO external_congregations (congregation_id, name, deleted_at)
       VALUES ($1, 'Соседнее', now() - interval '40 days') RETURNING id`,
      [tenantId],
    );
    // Another congregation's absence past its time — not this one's to remove.
    const pubOther = await h.addPublisher({
      firstName: 'Чужой',
      lastName: 'Тест',
    });
    await h.sql(`UPDATE publishers SET congregation_id = $1 WHERE id = $2`, [
      otherTenant,
      pubOther,
    ]);
    const otherOld = await one(
      `INSERT INTO absences (congregation_id, publisher_id, start_date, end_date)
       VALUES ($1, $2, current_date - 200, current_date - 100) RETURNING id`,
      [otherTenant, pubOther],
    );

    const done = await h.app.get(RetentionService).applyDated(tenantId);

    // Gone: past their time.
    for (const [table, id] of [
      ['absences', endedLongAgo],
      ['absences', deletedLongAgo],
      ['special_events', visit],
      ['visiting_speakers', speaker],
      ['talk_exchange', exchange],
      ['assignments', partDeleted],
    ] as const)
      expect([table, await exists(table, id)]).toEqual([table, false]);
    // Gone with the visit: what was its own.
    expect(await exists('co_visit_items', visitItem)).toBe(false);
    expect(await exists('absences', absenceForVisit)).toBe(false);
    // Kept: within its time, a rule still counting, another congregation.
    for (const [table, id] of [
      ['absences', endedYesterday],
      ['assignments', partDeletedRecently],
      ['external_congregations', externalKept],
      ['absences', otherOld],
    ] as const)
      expect([table, await exists(table, id)]).toEqual([table, true]);
    expect(done).toMatchObject({
      absences: 1,
      'deleted:absences': 1,
      'deleted:special-events': 1,
      'deleted:visiting-speakers': 1,
      'deleted:talk-exchange': 1,
      'deleted:assignments': 1,
    });
    expect(done['deleted:external-congregations']).toBeUndefined();
  });

  it('keeps what a living visit took away, and the visit gives it back', async () => {
    const old = `now() - interval '40 days'`;
    const visit = await one(
      `INSERT INTO special_events (congregation_id, title, date, type)
       VALUES ($1, 'Визит', current_date + 60, 'circuit_overseer_visit') RETURNING id`,
      [tenantId],
    );
    // A weekend part the visit hid 40 days ago, and its op in the visit.
    const hidden = await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, deleted_at)
       VALUES ($1, current_date + 60, 'weekend', 'watchtower_reader', ${old}) RETURNING id`,
      [tenantId],
    );
    // Entries the visit set aside, or its overseer's own, and one whose
    // programme line still exists.
    const setAside = await one(
      `INSERT INTO talk_exchange (congregation_id, direction, date, set_aside_by, deleted_at)
       VALUES ($1, 'incoming', current_date + 60, $2, ${old}) RETURNING id`,
      [tenantId, visit],
    );
    const overseers = await one(
      `INSERT INTO talk_exchange (congregation_id, direction, date, circuit_visit_id, deleted_at)
       VALUES ($1, 'incoming', current_date + 53, $2, ${old}) RETURNING id`,
      [tenantId, visit],
    );
    const lined = await one(
      `INSERT INTO talk_exchange (congregation_id, direction, date, deleted_at)
       VALUES ($1, 'incoming', current_date + 46, ${old}) RETURNING id`,
      [tenantId],
    );
    await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, talk_exchange_id, deleted_at)
       VALUES ($1, current_date + 46, 'weekend', 'public_talk', $2, now() - interval '5 days') RETURNING id`,
      [tenantId, lined],
    );
    // Cards still named by an entry, a part, or a card merged into them.
    const card = (merged: string | null = null) =>
      one(
        `INSERT INTO visiting_speakers (congregation_id, first_name, merged_into_id, deleted_at)
         VALUES ($1, 'Карточка', $2, ${merged ? 'NULL' : old}) RETURNING id`,
        [tenantId, merged],
      );
    const cardOfEntry = await card();
    await h.sql(
      `INSERT INTO talk_exchange (congregation_id, direction, date, visiting_speaker_id)
       VALUES ($1, 'incoming', current_date - 10, $2)`,
      [tenantId, cardOfEntry],
    );
    const cardOfPart = await card();
    await h.sql(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, visiting_speaker_id)
       VALUES ($1, current_date - 10, 'weekend', 'public_talk', $2)`,
      [tenantId, cardOfPart],
    );
    const cardMergedInto = await card();
    await card(cardMergedInto);
    // The speaker the visit took off a weekend slot: it puts him back.
    const cardOfVisit = await card();
    const slot = await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, speaker_name)
       VALUES ($1, current_date + 60, 'weekend', 'public_talk', 'Районный') RETURNING id`,
      [tenantId],
    );
    await h.sql(
      `UPDATE special_events SET co_revert_data = $2::jsonb WHERE id = $1`,
      [
        visit,
        JSON.stringify([
          { op: 'deleted', id: hidden },
          { op: 'speaker', id: slot, prev: { visitingSpeakerId: cardOfVisit } },
        ]),
      ],
    );
    // One-day absences (no end): one 40 days ago goes, yesterday's stays.
    const pub = await h.addPublisher({ firstName: 'Один', lastName: 'День' });
    const oneDay = (start: string) =>
      one(
        `INSERT INTO absences (congregation_id, publisher_id, start_date, end_date)
         VALUES ($1, $2, ${start}, NULL) RETURNING id`,
        [tenantId, pub],
      );
    const dayLongAgo = await oneDay('current_date - 100');
    const dayYesterday = await oneDay('current_date - 60');
    // Another congregation's one-day absence 40 days ago.
    const pubOther = await h.addPublisher({
      firstName: 'Чужой',
      lastName: 'День',
    });
    await h.sql(`UPDATE publishers SET congregation_id = $1 WHERE id = $2`, [
      otherTenant,
      pubOther,
    ]);
    const otherDay = await one(
      `INSERT INTO absences (congregation_id, publisher_id, start_date, end_date)
       VALUES ($1, $2, current_date - 100, NULL) RETURNING id`,
      [otherTenant, pubOther],
    );
    // A publisher card and a sign-in deleted 40 days ago: never erased here.
    const cardGone = await h.addPublisher({
      firstName: 'Удалён',
      lastName: 'Давно',
    });
    await h.sql(`UPDATE publishers SET deleted_at = ${old} WHERE id = $1`, [
      cardGone,
    ]);
    const [{ id: userGone }] = await h.sql<{ id: string }>(
      `SELECT id FROM users WHERE congregation_id = $1 LIMIT 1`,
      [tenantId],
    );
    const userWas = await h.sql(`SELECT deleted_at FROM users WHERE id = $1`, [
      userGone,
    ]);
    await h.sql(`UPDATE users SET deleted_at = ${old} WHERE id = $1`, [
      userGone,
    ]);
    // A part someone was told about, taken off him 40 days ago: the mark is
    // how he hears it is gone. A removal still waiting for the programme
    // notice of a meeting to come. And one of long ago, already said.
    const told = await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, deleted_at)
       VALUES ($1, current_date + 4, 'midweek', 'bible_reading', ${old}) RETURNING id`,
      [tenantId],
    );
    await h.sql(
      `INSERT INTO assignment_notices (congregation_id, user_id, item_type, item_id, meeting_date, meeting_kind, label_key)
       VALUES ($1, $2, 'part', $3, current_date + 4, 'midweek', 'bible_reading')`,
      [tenantId, userGone, told],
    );
    const waiting = await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, changed_since_publish, deleted_at)
       VALUES ($1, current_date + 4, 'midweek', 'cbs_reader', true, ${old}) RETURNING id`,
      [tenantId],
    );
    const saidLongAgo = await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, changed_since_publish, deleted_at)
       VALUES ($1, current_date - 60, 'midweek', 'cbs_reader', true, ${old}) RETURNING id`,
      [tenantId],
    );
    // Another congregation's part deleted 40 days ago.
    const otherPart = await one(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, deleted_at)
       VALUES ($1, current_date - 20, 'weekend', 'reader', ${old}) RETURNING id`,
      [otherTenant],
    );

    const svc = h.app.get(RetentionService);
    const preview = await svc.preview(tenantId);
    await svc.applyDated(tenantId);
    await h.sql(`UPDATE users SET deleted_at = $2 WHERE id = $1`, [
      userGone,
      (userWas[0] as { deleted_at: string | null }).deleted_at,
    ]);

    for (const [table, id] of [
      ['assignments', hidden],
      ['talk_exchange', setAside],
      ['talk_exchange', overseers],
      ['talk_exchange', lined],
      ['visiting_speakers', cardOfEntry],
      ['visiting_speakers', cardOfPart],
      ['visiting_speakers', cardMergedInto],
      ['absences', dayYesterday],
      ['assignments', otherPart],
      ['visiting_speakers', cardOfVisit],
      ['absences', otherDay],
      ['publishers', cardGone],
      ['users', userGone],
      ['assignments', told],
      ['assignments', waiting],
    ] as const)
      expect([table, id, await exists(table, id)]).toEqual([table, id, true]);
    expect(await exists('absences', dayLongAgo)).toBe(false);
    expect(await exists('assignments', saidLongAgo)).toBe(false);
    // The preview counted none of them, and says why.
    const row = (key: string) => preview.find((r) => r.key === key)!;
    expect(row('deleted:assignments').kept).toMatch(/визит/);
    expect(row('deleted:talk-exchange').kept).toBeTruthy();
    expect(row('deleted:visiting-speakers').kept).toBeTruthy();

    // The visit is taken away: the hidden part comes back to the week.
    const event = await h.app
      .get(DataSource)
      .getRepository(SpecialEvent)
      .findOneByOrFail({ id: visit });
    await h.app.get(CoVisitTemplateService).revert(event);
    const [back] = await h.sql<{ deleted_at: string | null }>(
      `SELECT deleted_at FROM assignments WHERE id = $1`,
      [hidden],
    );
    expect(back).toEqual({ deleted_at: null });
    // …and the speaker it had taken off his slot is his again.
    const [onSlot] = await h.sql<{ visiting_speaker_id: string | null }>(
      `SELECT visiting_speaker_id FROM assignments WHERE id = $1`,
      [slot],
    );
    expect(onSlot).toEqual({ visiting_speaker_id: cardOfVisit });
  });

  it('a line taken out of a standing visit goes after thirty days, its neighbours stay', async () => {
    const visit = await one(
      `INSERT INTO special_events (congregation_id, title, date, type)
       VALUES ($1, 'Визит', current_date + 300, 'circuit_overseer_visit') RETURNING id`,
      [tenantId],
    );
    const line = (deleted: string) =>
      one(
        `INSERT INTO co_visit_items (congregation_id, special_event_id, kind, item_date, deleted_at)
         VALUES ($1, $2, 'pastoral', current_date + 301, ${deleted}) RETURNING id`,
        [tenantId, visit],
      );
    const living = await line('NULL');
    const lately = await line(`now() - interval '10 days'`);
    const longAgo = await line(`now() - interval '40 days'`);
    await h.app.get(RetentionService).applyDated(tenantId);
    expect([
      await exists('special_events', visit),
      await exists('co_visit_items', living),
      await exists('co_visit_items', lately),
      await exists('co_visit_items', longAgo),
    ]).toEqual([true, true, true, false]);
  });

  it('announcements go thirty days after their week — read, unread and deleted alike', async () => {
    const put = (cong: string, back: number, deleted = false) =>
      one(
        `INSERT INTO meeting_announcements (congregation_id, week_start_date, event_type, position, text, deleted_at)
         VALUES ($1, (date_trunc('week', current_date)::date - $2 * 7), 'midweek', ${++position}, 'x', ${deleted ? 'now()' : 'NULL'}) RETURNING id`,
        [cong, back],
      );
    let position = 900;
    const thisWeek = await put(tenantId, 0);
    const inTime = await put(tenantId, 3);
    const past = await put(tenantId, 7);
    const pastDeleted = await put(tenantId, 7, true);
    const others = await put(otherTenant, 7);
    const done = await h.app.get(RetentionService).applyCounted(tenantId);
    expect(done.announcements).toBe(2);
    const left = await Promise.all(
      [thisWeek, inTime, past, pastDeleted, others].map((id) =>
        exists('meeting_announcements', id),
      ),
    );
    expect(left).toEqual([true, true, false, false, true]);
  });

  it('what was said of an event still ahead is remembered without its words', async () => {
    const event = (days: number) =>
      one(
        `INSERT INTO special_events (congregation_id, title, date, type)
         VALUES ($1, 'Конгресс', current_date + $2::int, 'circuit_assembly') RETURNING id`,
        [tenantId, days],
      );
    const ahead = await event(60);
    const over = await event(-45);
    const soon = await event(70);
    const week = `(date_trunc('week', current_date)::date - 49)`;
    for (const [id, kind, gone] of [
      [ahead, 'midweek', 'NULL'],
      [ahead, 'weekend', 'NULL'],
      [over, 'midweek', 'NULL'],
    ])
      await h.sql(
        `INSERT INTO meeting_announcements (congregation_id, week_start_date, event_type, position, text, source_key, deleted_at)
         VALUES ($1, ${week}, $2, 950, 'x', $3, ${gone})`,
        [tenantId, kind, `convention:ahead:${id}.${kind}`],
      );
    // Postponed after they were said: these two must come again, so nothing
    // is remembered of them.
    for (const [key, byRule] of [
      [`convention:next:${ahead}.midweek`, false],
      [`rule:assembly_screens:${soon}.midweek`, true],
    ] as const)
      await h.sql(
        `INSERT INTO meeting_announcements (congregation_id, week_start_date, event_type, position, text, source_key, by_rule)
         VALUES ($1, ${week}, 'midweek', 960, 'x', $2, $3)`,
        [tenantId, key, byRule],
      );
    for (const id of [ahead, over])
      await h.sql(
        `INSERT INTO announcement_dismissals (congregation_id, source_key, week_start_date) VALUES ($1, $2, ${week})`,
        [tenantId, `rule:assembly_screens:${id}`],
      );
    const keys = async () =>
      (
        await h.sql<{ source_key: string }>(
          `SELECT source_key FROM announcement_dismissals WHERE congregation_id = $1 ORDER BY 1`,
          [tenantId],
        )
      ).map((r) => r.source_key);
    const svc = h.app.get(RetentionService);
    await svc.applyCounted(tenantId);
    const kept = [
      `convention:ahead:${ahead}`,
      `rule:assembly_screens:${ahead}`,
    ];
    expect(await keys()).toEqual(kept);
    // The next night changes nothing; once the event is over they go too.
    await svc.applyCounted(tenantId);
    expect(await keys()).toEqual(kept);
    await h.sql(
      `UPDATE special_events SET date = current_date - 45 WHERE id = $1`,
      [ahead],
    );
    await svc.applyCounted(tenantId);
    expect(await keys()).toEqual([]);
  });

  it('the preview says which rules remove', async () => {
    const rows = (await h.as('admin').get('/retention/preview')).body as {
      key: string;
      on?: boolean;
    }[];
    const on = rows.filter((r) => r.on).map((r) => r.key);
    expect(on).toEqual(
      expect.arrayContaining([
        'absences',
        'announcements',
        'deleted:co-visit-items',
        'deleted:assignments',
        'deleted:absences',
        'deleted:special-events',
        'deleted:talk-exchange',
        'deleted:visiting-speakers',
      ]),
    );
    expect(on).not.toContain('deleted:publishers');
    expect(on).not.toContain('deleted:users');
    expect(on).not.toContain('assignments');
  });
});
