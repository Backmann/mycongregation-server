import { AuditLogService } from '../../src/audit-log/audit-log.service';
import { Harness, startHarness } from './harness';

/**
 * A role of the pioneer school's own, removed by the bin (1 December 2026):
 * the removal is journalled — it was the one removal in the application
 * that left no trace — and «Отменить» puts the very role back, with its
 * helper and the helper's absence at our meeting.
 */
describe('a pioneer school role taken back (real database)', () => {
  let h: Harness;
  let schoolId = '';
  let helperId = '';
  let publisherId = '';
  const WED = '2083-04-07';

  beforeAll(async () => {
    h = await startHarness();
    await h.as('admin').post('/meeting-settings', {
      effectiveFrom: '2026-01-05',
      midweekDow: 3,
      midweekTime: '19:00',
      weekendDow: 7,
      weekendTime: '10:00',
      address: 'Musterstraße 1, 59065 Hamm',
      confirmPast: true,
    });
    publisherId = await h.addPublisher({
      firstName: 'Тимо',
      lastName: 'Ланг',
      baptismDate: '2012-01-01',
    });
    helperId = (
      await h.as('admin').post('/pioneer-school/helpers', {
        firstName: 'Тимо',
        lastName: 'Ланг',
        publisherId,
      })
    ).body.id;
    schoolId = (
      await h.as('admin').post('/pioneer-school', {
        title: 'Школа',
        startDate: '2083-04-05',
        endDate: '2083-04-11',
      })
    ).body.id;
    await h.as('admin').get(`/pioneer-school/${schoolId}`);
  });
  afterAll(async () => {
    await h?.close();
  });

  const dayId = async (date: string) =>
    (
      await h.sql<{ id: string }>(
        `SELECT id FROM pioneer_school_days WHERE school_id = $1 AND date = $2`,
        [schoolId, date],
      )
    )[0].id;
  const add = async (label: string, helper: string | null = null) => {
    const r = await h.as('admin').post(`/pioneer-school/${schoolId}/duties`, {
      dayId: await dayId(WED),
      customLabel: label,
      helperId: helper,
    });
    expect([200, 201]).toContain(r.status);
    return r.body.id as string;
  };
  const awayOn = async () =>
    (
      await h.sql<{ d: string }>(
        `SELECT to_char(start_date, 'YYYY-MM-DD') AS d FROM absences
          WHERE publisher_id = $1 AND pioneer_school_duty_id IS NOT NULL
            AND deleted_at IS NULL`,
        [publisherId],
      )
    ).map((r) => r.d);
  const role = (id: string) =>
    h.sql<{ label: string; helper: string | null; slot: number }>(
      `SELECT custom_label AS label, helper_id AS helper, slot_index AS slot
         FROM pioneer_school_duties WHERE id = $1`,
      [id],
    );

  it('removed: journalled; back: the very role, its helper and his absence', async () => {
    const id = await add('Чай', helperId);
    expect(await awayOn()).toEqual([WED]);
    expect(
      (await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`))
        .status,
    ).toBe(204);
    expect(await role(id)).toHaveLength(0);
    expect(await awayOn()).toEqual([]);
    const journal = await h.sql<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_type = 'pioneer_school_duty' AND entity_id = $1`,
      [id],
    );
    expect(journal.map((j) => j.action)).toEqual(['CREATE', 'DELETE']);

    const back = await h
      .as('admin')
      .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
    expect(back.status).toBeLessThan(300);
    expect(await role(id)).toEqual([
      expect.objectContaining({ label: 'Чай', helper: helperId }),
    ]);
    expect(await awayOn()).toEqual([WED]);
    // Twice is once.
    expect(
      (
        await h
          .as('admin')
          .post(`/pioneer-school/${schoolId}/duties/${id}/restore`)
      ).status,
    ).toBeLessThan(300);
    expect(await role(id)).toHaveLength(1);
  });

  it('a tap that stopped halfway is finished by the next: absence and entry', async () => {
    const id = await add('Микрофон класса', helperId);
    const [row] = await h.sql<{ day: string; slot: number }>(
      `SELECT day_id AS day, slot_index AS slot FROM pioneer_school_duties WHERE id = $1`,
      [id],
    );
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    // The row is back but its absence and «RESTORE» never came.
    await h.sql(
      `INSERT INTO pioneer_school_duties
         (id, congregation_id, day_id, duty_type, slot_index, custom_label, helper_id)
       SELECT $1, congregation_id, id, 'custom', $3, 'Микрофон класса', $4
         FROM pioneer_school_days WHERE id = $2`,
      [id, row.day, row.slot, helperId],
    );
    // Its own: the first role of the day carries his one absence (sync rule),
    // so the first test's role is taken off for this one.
    await h.sql(`DELETE FROM pioneer_school_duties WHERE custom_label = 'Чай'`);
    expect(await awayOn()).toEqual([]);
    const back = await h
      .as('admin')
      .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
    expect(back.status).toBeLessThan(300);
    expect(await awayOn()).toEqual([WED]);
    const journal = await h.sql<{ action: string }>(
      `SELECT action FROM audit_logs WHERE entity_type = 'pioneer_school_duty'
          AND entity_id = $1 ORDER BY created_at`,
      [id],
    );
    expect(journal.map((j) => j.action)).toEqual([
      'CREATE',
      'DELETE',
      'RESTORE',
    ]);
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
  });

  it('back and changed since: a late second tap is no refusal', async () => {
    const id = await add('Табличка');
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    await h
      .as('admin')
      .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
    await h
      .as('admin')
      .patch(`/pioneer-school/${schoolId}/duties/${id}`, { helperId });
    const again = await h
      .as('admin')
      .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
    expect(again.status).toBeLessThan(300);
    expect((await role(id))[0].helper).toBe(helperId);
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
  });

  it('not through another school: the role belongs to its own', async () => {
    const id = await add('Вход');
    const otherSchool = (
      await h.as('admin').post('/pioneer-school', {
        title: 'Другая',
        startDate: '2084-04-03',
        endDate: '2084-04-09',
      })
    ).body.id as string;
    const r = await h
      .as('admin')
      .post(`/pioneer-school/${otherSchool}/duties/${id}/restore`);
    expect(r.status).toBe(404);
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
  });

  it('a helper whose card went inactive does not keep the role from coming back', async () => {
    const id = await add('Стулья', helperId);
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    await h.sql(`UPDATE publishers SET status = 'inactive' WHERE id = $1`, [
      publisherId,
    ]);
    try {
      const back = await h
        .as('admin')
        .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
      expect(back.status).toBeLessThan(300);
      expect((await role(id))[0].helper).toBe(helperId);
    } finally {
      await h.sql(`UPDATE publishers SET status = NULL WHERE id = $1`, [
        publisherId,
      ]);
      await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    }
  });

  it('its number given to a new role since: back under the next one', async () => {
    const id = await add('Касса');
    const slot = (await role(id))[0].slot;
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    const other = await add('Гардероб');
    expect((await role(other))[0].slot).toBe(slot);
    const back = await h
      .as('admin')
      .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
    expect(back.status).toBeLessThan(300);
    expect((await role(id))[0].slot).toBeGreaterThan(slot);
  });

  it('too late after ten minutes', async () => {
    const id = await add('Цветы');
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    await h.sql(
      `UPDATE audit_logs SET created_at = created_at - interval '11 minutes'
        WHERE entity_id = $1 AND action = 'DELETE'`,
      [id],
    );
    const r = await h
      .as('admin')
      .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('SCHOOL_ROLE_NOT_RESTORABLE');
  });

  it('only who edits the school may bring one back', async () => {
    const id = await add('Встреча');
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    const elder = await h.addPublisher({
      firstName: 'Старейшина',
      lastName: 'Тест',
      baptismDate: '1990-01-01',
    });
    await h.addUser({
      login: 'school.elder',
      role: 'elder',
      publisherId: elder,
    });
    const r = await h
      .as('school.elder')
      .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
    expect(r.status).toBe(403);
  });

  it('its helper removed meanwhile: the role comes back without him', async () => {
    const other = await h.addPublisher({
      firstName: 'Ула',
      lastName: 'Берг',
      baptismDate: '2011-01-01',
    });
    const gone = (
      await h.as('admin').post('/pioneer-school/helpers', {
        firstName: 'Ула',
        lastName: 'Берг',
        publisherId: other,
      })
    ).body.id as string;
    const id = await add('Парковка', gone);
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    expect(
      (await h.as('admin').delete(`/pioneer-school/helpers/${gone}`)).status,
    ).toBe(200);
    const back = await h
      .as('admin')
      .post(`/pioneer-school/${schoolId}/duties/${id}/restore`);
    expect(back.status).toBeLessThan(300);
    expect(await role(id)).toEqual([
      expect.objectContaining({ label: 'Парковка', helper: null }),
    ]);
  });

  it('his removal from the list keeps him on a past day, as removal itself does', async () => {
    const pastId = (
      await h.as('admin').post('/pioneer-school', {
        title: 'Прошлая школа',
        startDate: '2025-04-07',
        endDate: '2025-04-13',
      })
    ).body.id as string;
    await h.as('admin').get(`/pioneer-school/${pastId}`);
    const day = (
      await h.sql<{ id: string }>(
        `SELECT id FROM pioneer_school_days WHERE school_id = $1 AND date = '2025-04-09'`,
        [pastId],
      )
    )[0].id;
    const other = await h.addPublisher({
      firstName: 'Карл',
      lastName: 'Вест',
      baptismDate: '2010-01-01',
    });
    const was = (
      await h.as('admin').post('/pioneer-school/helpers', {
        firstName: 'Карл',
        lastName: 'Вест',
        publisherId: other,
      })
    ).body.id as string;
    const made = await h.as('admin').post(`/pioneer-school/${pastId}/duties`, {
      dayId: day,
      customLabel: 'Звук',
      helperId: was,
    });
    expect([200, 201]).toContain(made.status);
    const id = made.body.id as string;
    await h.as('admin').delete(`/pioneer-school/${pastId}/duties/${id}`);
    expect(
      (await h.as('admin').delete(`/pioneer-school/helpers/${was}`)).status,
    ).toBe(200);
    const back = await h
      .as('admin')
      .post(`/pioneer-school/${pastId}/duties/${id}/restore`);
    expect(back.status).toBeLessThan(300);
    expect(await role(id)).toEqual([
      expect.objectContaining({ label: 'Звук', helper: was }),
    ]);
  });

  it('a snapshot is let go after a day; the entry stays', async () => {
    const id = await add('Уборка');
    await h.as('admin').delete(`/pioneer-school/${schoolId}/duties/${id}`);
    await h.sql(
      `UPDATE audit_logs SET created_at = created_at - interval '2 days'
        WHERE entity_id = $1 AND action = 'DELETE'`,
      [id],
    );
    await h.app.get(AuditLogService).forgetDutySnapshots();
    const [entry] = await h.sql<{
      before: string | null;
      after: string | null;
    }>(
      `SELECT before_json AS before, after_json AS after FROM audit_logs
        WHERE entity_id = $1 AND action = 'DELETE'`,
      [id],
    );
    expect(entry.before).toBeNull();
    expect(entry.after).not.toBeNull();
  });
});
