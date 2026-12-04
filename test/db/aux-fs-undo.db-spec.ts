import { Harness, startHarness } from './harness';

/**
 * «Отменить» after deleting an auxiliary pioneer period or a field service
 * meeting (30 November 2026). Both are kept when deleted; the same row comes
 * back by the rules a new one is made by, and those told of a deletion hear
 * it stands again.
 */
describe('undoing a deletion: auxiliary pioneers and field service meetings (real database)', () => {
  let h: Harness;
  let cong = '';
  let sister = '';
  let other = '';
  let conductor = '';
  let conductorUser = '';

  /** The Monday n weeks from now. */
  const monday = (weeksAhead: number): string => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 7 * weeksAhead);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  /** The first of the month n months from now. */
  const month = (ahead: number): string => {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + ahead);
    return d.toISOString().slice(0, 10);
  };
  const journal = async (id: string) =>
    (
      await h.sql<{ action: string }>(
        `SELECT action FROM audit_logs WHERE entity_id = $1 AND action <> 'DENY' ORDER BY created_at`,
        [id],
      )
    ).map((r) => r.action);
  const outbox = (userId: string, like: string) =>
    h.sql<{ key: string; title: string }>(
      `SELECT dedupe_key AS key, title FROM notification_outbox
        WHERE user_id = $1 AND dedupe_key LIKE $2 ORDER BY created_at`,
      [userId, like],
    );

  beforeAll(async () => {
    h = await startHarness();
    [{ congregation_id: cong }] = await h.sql<{ congregation_id: string }>(
      `SELECT congregation_id FROM users LIMIT 1`,
    );
    sister = await h.addPublisher({
      firstName: 'Подсобная',
      lastName: 'Сестра',
      appointment: 'publisher',
      baptismDate: '2001-01-01',
    });
    other = await h.addPublisher({
      firstName: 'Вторая',
      lastName: 'Сестра',
      appointment: 'publisher',
      baptismDate: '2002-01-01',
    });
    conductor = await h.addPublisher({
      firstName: 'Ведущий',
      lastName: 'Встречи',
      appointment: 'elder',
      baptismDate: '2000-01-01',
      capabilities: { fs_meeting_conductor: true },
    });
    conductorUser = await h.addUser({
      login: 'fs.conductor',
      role: 'elder',
      publisherId: conductor,
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  describe('an auxiliary pioneer period', () => {
    it('comes back as the same row, journalled, and is listed again', async () => {
      const made = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: sister,
        startMonth: month(3),
        endMonth: month(3),
        note: 'по заявлению',
      });
      expect(made.status).toBe(201);
      const id = (made.body as { id: string }).id;
      expect(
        (await h.as('admin').delete(`/auxiliary-pioneers/${id}`)).status,
      ).toBeLessThan(300);
      const listed = async () =>
        (
          (await h.as('admin').get('/auxiliary-pioneers/journal')).body as {
            id: string;
          }[]
        ).some((r) => r.id === id);
      expect(await listed()).toBe(false);
      // Kept, not erased.
      expect(
        await h.sql(
          `SELECT 1 FROM auxiliary_pioneers WHERE id = $1 AND deleted_at IS NOT NULL`,
          [id],
        ),
      ).toHaveLength(1);

      const back = await h
        .as('admin')
        .post(`/auxiliary-pioneers/${id}/restore`);
      expect(back.status).toBeLessThan(300);
      expect(back.body).toMatchObject({ id, note: 'по заявлению' });
      expect(await listed()).toBe(true);
      expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
      // Twice is once.
      expect(
        (await h.as('admin').post(`/auxiliary-pioneers/${id}/restore`)).status,
      ).toBeLessThan(300);
      expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
    });

    it('does not come back over a period made for the same months since', async () => {
      const first = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: sister,
        startMonth: month(5),
        endMonth: month(5),
      });
      const id = (first.body as { id: string }).id;
      await h.as('admin').delete(`/auxiliary-pioneers/${id}`);
      const second = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: sister,
        startMonth: month(5),
        endMonth: month(6),
      });
      expect(second.status).toBe(201);
      const back = await h
        .as('admin')
        .post(`/auxiliary-pioneers/${id}/restore`);
      expect(back.status).toBe(400);
      expect(back.body.code).toBe('AUX_OVERLAP');
      expect(
        await h.sql(
          `SELECT 1 FROM auxiliary_pioneers WHERE id = $1 AND deleted_at IS NULL`,
          [id],
        ),
      ).toHaveLength(0);
    });

    it('a period already begun comes back only for those who may delete one', async () => {
      const soCard = await h.addPublisher({
        firstName: 'Служебный',
        lastName: 'Надзиратель',
        appointment: 'elder',
        baptismDate: '1990-01-01',
      });
      const so = await h.addUser({
        login: 'aux.overseer',
        role: 'elder',
        publisherId: soCard,
      });
      expect(
        (
          await h.as('admin').post('/responsibilities', {
            type: 'service_overseer',
            userId: so,
          })
        ).status,
      ).toBeLessThan(300);
      const made = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: other,
        startMonth: month(0),
        endMonth: month(0),
      });
      expect(made.status).toBe(201);
      const id = (made.body as { id: string }).id;
      expect(
        (await h.as('admin').delete(`/auxiliary-pioneers/${id}`)).status,
      ).toBeLessThan(300);
      const refused = await h
        .as('aux.overseer')
        .post(`/auxiliary-pioneers/${id}/restore`);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('AUX_RESTORE_STARTED');
      // The administrator, who deleted it, may.
      expect(
        (await h.as('admin').post(`/auxiliary-pioneers/${id}/restore`)).status,
      ).toBeLessThan(300);
      // Not left in the way of the next test's months.
      await h.as('admin').delete(`/auxiliary-pioneers/${id}`);
    });

    it('what the application took away itself stays away', async () => {
      const made = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: other,
        startMonth: month(4),
        endMonth: month(4),
      });
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/auxiliary-pioneers/${id}`);
      // As closeActiveForPublisher journals its cut.
      await h.sql(
        `UPDATE audit_logs SET source = 'system', actor_user_id = NULL
          WHERE entity_id = $1 AND action = 'DELETE'`,
        [id],
      );
      const back = await h
        .as('admin')
        .post(`/auxiliary-pioneers/${id}/restore`);
      expect(back.status).toBe(409);
      expect(back.body.code).toBe('AUX_NOT_RESTORABLE');
    });

    it('does not come back for a person who has left', async () => {
      const gone = await h.addPublisher({
        firstName: 'Ушедшая',
        lastName: 'Сестра',
        appointment: 'publisher',
        baptismDate: '2004-01-01',
      });
      const made = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: gone,
        startMonth: month(4),
        endMonth: month(4),
      });
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/auxiliary-pioneers/${id}`);
      // Departed while the period lay deleted.
      await h.sql(
        `UPDATE publishers SET removed_at = now(), is_active = false WHERE id = $1`,
        [gone],
      );
      const back = await h
        .as('admin')
        .post(`/auxiliary-pioneers/${id}/restore`);
      expect(back.status).toBe(409);
      expect(back.body.code).toBe('AUX_PUBLISHER_GONE');
    });

    it('comes back for one who left once and has come back', async () => {
      const returned = await h.addPublisher({
        firstName: 'Вернувшаяся',
        lastName: 'Сестра',
        appointment: 'publisher',
        baptismDate: '2004-02-01',
      });
      // Departure history stays on the card after a return.
      await h.sql(
        `UPDATE publishers SET removed_at = now() - interval '300 days', restored_at = now() - interval '30 days' WHERE id = $1`,
        [returned],
      );
      const made = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: returned,
        startMonth: month(4),
        endMonth: month(4),
      });
      expect(made.status).toBe(201);
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/auxiliary-pioneers/${id}`);
      const back = await h
        .as('admin')
        .post(`/auxiliary-pioneers/${id}/restore`);
      expect(back.status).toBeLessThan(300);
    });

    it('does not come back into a month closed since — not even for the administrator', async () => {
      const made = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: sister,
        startMonth: month(0),
        endMonth: month(0),
      });
      expect(made.status).toBe(201);
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/auxiliary-pioneers/${id}`);
      await h.sql(
        `INSERT INTO report_month_closures (congregation_id, report_month) VALUES ($1, $2)`,
        [cong, month(0)],
      );
      try {
        const back = await h
          .as('admin')
          .post(`/auxiliary-pioneers/${id}/restore`);
        expect(back.status).toBe(403);
        expect(back.body.code).toBe('AUX_MONTH_CLOSED');
      } finally {
        await h.sql(
          `DELETE FROM report_month_closures WHERE congregation_id = $1 AND report_month = $2`,
          [cong, month(0)],
        );
      }
    });

    it('a deleted period does not keep a mistaken card from being erased', async () => {
      const mistake = await h.addPublisher({
        firstName: 'Ошибочная',
        lastName: 'Карточка',
        appointment: 'publisher',
        baptismDate: '2005-01-01',
      });
      const made = await h.as('admin').post('/auxiliary-pioneers', {
        publisherId: mistake,
        startMonth: month(6),
        endMonth: month(6),
      });
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/auxiliary-pioneers/${id}`);
      const purge = await h.as('admin').delete(`/publishers/${mistake}`);
      expect(purge.status).toBeLessThan(300);
    });

    it('a deleted period is no overlap when two cards are merged', async () => {
      const a = await h.addPublisher({
        firstName: 'Карточка',
        lastName: 'Двойная',
        appointment: 'publisher',
        baptismDate: '2003-01-01',
      });
      const b = await h.addPublisher({
        firstName: 'Карточка',
        lastName: 'Двойная',
        appointment: 'publisher',
        baptismDate: '2003-01-01',
      });
      await h.sql(
        `INSERT INTO auxiliary_pioneers (congregation_id, publisher_id, start_month, end_month, deleted_at)
         VALUES ($1, $2, '2031-03-01', '2031-03-01', NULL),
                ($1, $3, '2031-03-01', '2031-03-01', now())`,
        [cong, a, b],
      );
      const p = await h
        .as('admin')
        .post('/card-merge/preview', { keptId: a, mergedId: b });
      expect(p.status).toBe(201);
      expect(
        (p.body.conflicts as { key: string }[]).map((c) => c.key),
      ).not.toContain('auxiliary_pioneers');
    });
  });

  describe('a field service meeting', () => {
    const create = (body: Record<string, unknown>) =>
      h.as('admin').post('/field-service-meetings', {
        dayOfWeek: 6,
        startTime: '10:00',
        address: 'Зал',
        isGeneral: true,
        conductorPublisherId: conductor,
        ...body,
      });

    it('announced: comes back as the same meeting, the day no longer «removed», and the conductor hears it stands', async () => {
      const week = monday(5);
      const made = await create({ weekStartDate: week, topic: 'Тема' });
      expect(made.status).toBe(201);
      const id = (made.body as { id: string }).id;
      expect(
        (await h.as('admin').delete(`/field-service-meetings/${id}`)).status,
      ).toBe(204);
      const removedDays = () =>
        h.sql(
          `SELECT 1 FROM field_service_removed_days WHERE congregation_id = $1 AND date = $2::date + 5`,
          [cong, week],
        );
      expect(await removedDays()).toHaveLength(1);
      expect(
        await outbox(conductorUser, `field_service_change:${id}:cancelled:%`),
      ).toHaveLength(1);

      const back = await h
        .as('admin')
        .post(`/field-service-meetings/${id}/undelete`);
      expect(back.status).toBeLessThan(300);
      expect(back.body).toMatchObject({ id, topic: 'Тема' });
      expect(await removedDays()).toHaveLength(0);
      expect(
        await outbox(conductorUser, `field_service_change:${id}:restored:%`),
      ).toHaveLength(1);
      expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);

      // Deleted and brought back again: each time said again.
      await h.as('admin').delete(`/field-service-meetings/${id}`);
      await h.as('admin').post(`/field-service-meetings/${id}/undelete`);
      expect(
        await outbox(conductorUser, `field_service_change:${id}:cancelled:%`),
      ).toHaveLength(2);
      expect(
        await outbox(conductorUser, `field_service_change:${id}:restored:%`),
      ).toHaveLength(2);
    });

    it('a draft comes back as quietly as it went', async () => {
      const made = await create({ weekStartDate: monday(6), draft: true });
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/field-service-meetings/${id}`);
      const back = await h
        .as('admin')
        .post(`/field-service-meetings/${id}/undelete`);
      expect(back.status).toBeLessThan(300);
      expect(back.body.publishedAt).toBeNull();
      expect(
        await outbox(conductorUser, `field_service_change:${id}:%`),
      ).toHaveLength(0);
    });

    it('refused when the same meeting was put on that day since', async () => {
      const week = monday(7);
      const made = await create({ weekStartDate: week });
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/field-service-meetings/${id}`);
      expect((await create({ weekStartDate: week })).status).toBe(201);
      const back = await h
        .as('admin')
        .post(`/field-service-meetings/${id}/undelete`);
      expect(back.status).toBe(409);
      expect(back.body.code).toBe('FS_CONFLICT');
      expect(
        await h.sql(
          `SELECT 1 FROM field_service_meetings WHERE id = $1 AND deleted_at IS NULL`,
          [id],
        ),
      ).toHaveLength(0);
      // Confirmed by the planner, as when one is made beside another.
      const confirmed = await h
        .as('admin')
        .post(`/field-service-meetings/${id}/undelete`, {
          confirmConflicts: true,
        });
      expect(confirmed.status).toBeLessThan(300);
    });

    it('a meeting cancelled before it was deleted comes back cancelled, and nobody is told', async () => {
      const made = await create({ weekStartDate: monday(9) });
      const id = (made.body as { id: string }).id;
      expect(
        (
          await h
            .as('admin')
            .post(`/field-service-meetings/${id}/cancel`, { reason: 'дождь' })
        ).status,
      ).toBeLessThan(300);
      await h.as('admin').delete(`/field-service-meetings/${id}`);
      const before = (
        await outbox(conductorUser, `field_service_change:${id}:%`)
      ).length;
      const back = await h
        .as('admin')
        .post(`/field-service-meetings/${id}/undelete`);
      expect(back.status).toBeLessThan(300);
      expect(back.body.cancelledAt).not.toBeNull();
      expect(
        await outbox(conductorUser, `field_service_change:${id}:%`),
      ).toHaveLength(before);
    });

    it('only the planners may bring one back', async () => {
      const made = await create({ weekStartDate: monday(10) });
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/field-service-meetings/${id}`);
      const refused = await h
        .as('fs.conductor')
        .post(`/field-service-meetings/${id}/undelete`);
      expect(refused.status).toBe(403);
    });

    it('a territory that changed hands while it lay deleted is let go', async () => {
      const ring = [
        [7.2, 51.2],
        [7.21, 51.2],
        [7.21, 51.21],
        [7.2, 51.21],
        [7.2, 51.2],
      ];
      const [{ id: territory }] = await h.sql<{ id: string }>(
        `INSERT INTO territories (congregation_id, number, category, geometry)
         VALUES ($1, 'U1', 'residential', $2) RETURNING id`,
        [cong, JSON.stringify({ type: 'Polygon', coordinates: [ring] })],
      );
      const [{ id: holding }] = await h.sql<{ id: string }>(
        `INSERT INTO territory_assignments (congregation_id, territory_id, publisher_id, holder_name, assigned_on)
         VALUES ($1, $2, $3, 'Ведущий', current_date) RETURNING id`,
        [cong, territory, conductor],
      );
      const kept = (
        (await create({ weekStartDate: monday(11) })).body as { id: string }
      ).id;
      const moved = (
        (await create({ weekStartDate: monday(12) })).body as { id: string }
      ).id;
      await h.sql(
        `UPDATE field_service_meetings SET territory_id = $1 WHERE id = ANY($2::uuid[])`,
        [territory, [kept, moved]],
      );
      await h.as('admin').delete(`/field-service-meetings/${kept}`);
      // Still his: it comes back with it.
      await h.as('admin').post(`/field-service-meetings/${kept}/undelete`);
      await h.as('admin').delete(`/field-service-meetings/${moved}`);
      // Returned while the second lay deleted.
      await h.sql(
        `UPDATE territory_assignments SET returned_on = current_date WHERE id = $1`,
        [holding],
      );
      await h.as('admin').post(`/field-service-meetings/${moved}/undelete`);
      const rows = await h.sql<{ id: string; territory: string | null }>(
        `SELECT id, territory_id AS territory FROM field_service_meetings WHERE id = ANY($1::uuid[])`,
        [[kept, moved]],
      );
      const by = new Map(rows.map((r) => [r.id, r.territory]));
      expect(by.get(kept)).toBe(territory);
      expect(by.get(moved)).toBeNull();
    });

    it('a deleted meeting is in no week a reader loads', async () => {
      const week = monday(8);
      const made = await create({ weekStartDate: week });
      const id = (made.body as { id: string }).id;
      const stays = (
        (
          await create({
            weekStartDate: week,
            startTime: '15:00',
            confirmConflicts: true,
          })
        ).body as {
          id: string;
        }
      ).id;
      await h.as('admin').delete(`/field-service-meetings/${id}`);
      const r = await h
        .as('admin')
        .get(`/field-service-meetings?weekStart=${week}&drafts=1`);
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.body)).toContain(stays);
      expect(JSON.stringify(r.body)).not.toContain(id);
    });
  });
});
