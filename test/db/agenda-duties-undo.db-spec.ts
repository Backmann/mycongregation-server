import { Harness, startHarness } from './harness';
import { AuditLogService } from '../../src/audit-log/audit-log.service';

/**
 * «Отменить» after deleting a question from the elders' agenda or a duty
 * (1 December 2026). The agenda item is kept when deleted; a duty is put
 * back from the snapshot its deletion kept in the journal.
 */
describe('undoing a deletion: elders agenda and meeting duties (real database)', () => {
  let h: Harness;
  let cong = '';
  let brother = '';
  let brotherUser = '';

  /** Monday `weeks` from this one. */
  const monday = (weeks: number): string => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 7 * weeks);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const journal = async (id: string) =>
    (
      await h.sql<{ action: string }>(
        `SELECT action FROM audit_logs WHERE entity_id = $1 AND action <> 'DENY' ORDER BY created_at`,
        [id],
      )
    ).map((r) => r.action);

  beforeAll(async () => {
    h = await startHarness();
    [{ congregation_id: cong }] = await h.sql<{ congregation_id: string }>(
      `SELECT congregation_id FROM users LIMIT 1`,
    );
    await h.sql(
      `INSERT INTO meeting_settings (congregation_id, effective_from, midweek_dow, midweek_time, weekend_dow, weekend_time, address, microphone_slots)
       VALUES ($1, '2020-01-01', 3, '19:00', 7, '10:00', 'Saal', 2)`,
      [cong],
    );
    brother = await h.addPublisher({
      firstName: 'Брат',
      lastName: 'Микрофонов',
      appointment: 'ministerial_servant',
      baptismDate: '2000-01-01',
      capabilities: { duty_microphone: true, duty_security: true },
    });
    brotherUser = await h.addUser({
      login: 'duty.brother',
      role: 'publisher',
      publisherId: brother,
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  describe('a question of the agenda', () => {
    let meeting = '';
    const items = async () =>
      (await h.as('admin').get(`/tasks/meetings/${meeting}/items`)).body as {
        id: string;
        title: string;
      }[];

    beforeAll(async () => {
      const m = await h
        .as('admin')
        .post('/tasks/meetings', { date: '2083-05-12' });
      expect(m.status).toBe(201);
      meeting = (m.body as { id: string }).id;
    });

    it('comes back whole, in its place, and the journal says so', async () => {
      const ids: string[] = [];
      for (const title of ['Первый', 'Второй', 'Третий']) {
        const r = await h.as('admin').post(`/tasks/meetings/${meeting}/items`, {
          title,
          sourceText: `подробности: ${title}`,
          presenterPublisherId: brother,
          minutes: 15,
        });
        expect(r.status).toBe(201);
        ids.push((r.body as { id: string }).id);
      }
      const second = ids[1];
      await h.as('admin').delete(`/tasks/items/${second}`);
      expect((await items()).map((i) => i.title)).toEqual(['Первый', 'Третий']);
      // Kept, not erased.
      expect(
        await h.sql(
          `SELECT 1 FROM elders_meeting_items WHERE id = $1 AND deleted_at IS NOT NULL`,
          [second],
        ),
      ).toHaveLength(1);

      const back = await h.as('admin').post(`/tasks/items/${second}/restore`);
      expect(back.status).toBeLessThan(300);
      expect(back.body).toMatchObject({
        id: second,
        title: 'Второй',
        sourceText: 'подробности: Второй',
        presenterPublisherId: brother,
        minutes: 15,
      });
      expect((await items()).map((i) => i.title)).toEqual([
        'Первый',
        'Второй',
        'Третий',
      ]);
      expect(await journal(second)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
      // Twice is once.
      await h.as('admin').post(`/tasks/items/${second}/restore`);
      expect(await journal(second)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
    });

    it('only who may build the agenda may bring one back', async () => {
      const r = await h
        .as('admin')
        .post(`/tasks/meetings/${meeting}/items`, { title: 'Чужой' });
      const id = (r.body as { id: string }).id;
      await h.as('admin').delete(`/tasks/items/${id}`);
      // An elder — past the role guard — who does not build the agenda.
      const elderCard = await h.addPublisher({
        firstName: 'Старейшина',
        lastName: 'Рядовой',
        appointment: 'elder',
        baptismDate: '1985-01-01',
      });
      await h.addUser({
        login: 'plain.elder',
        role: 'elder',
        publisherId: elderCard,
      });
      const refused = await h
        .as('plain.elder')
        .post(`/tasks/items/${id}/restore`);
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('AGENDA_FORBIDDEN');
    });

    it('a presenter who may no longer take part is let go, the question kept', async () => {
      const gone = await h.addPublisher({
        firstName: 'Ушедший',
        lastName: 'Докладчик',
        appointment: 'elder',
        baptismDate: '1990-01-01',
      });
      const r = await h.as('admin').post(`/tasks/meetings/${meeting}/items`, {
        title: 'С докладчиком',
        presenterPublisherId: gone,
      });
      const id = (r.body as { id: string }).id;
      await h.as('admin').delete(`/tasks/items/${id}`);
      await h.sql(`UPDATE publishers SET status = 'inactive' WHERE id = $1`, [
        gone,
      ]);
      const back = await h.as('admin').post(`/tasks/items/${id}/restore`);
      expect(back.status).toBeLessThan(300);
      expect(back.body).toMatchObject({
        title: 'С докладчиком',
        presenterPublisherId: null,
      });
    });

    it('a deleted question does not move on when the meeting is closed', async () => {
      const a = (
        (await h.as('admin').post('/tasks/meetings', { date: '2083-07-14' }))
          .body as { id: string }
      ).id;
      const b = (
        (await h.as('admin').post('/tasks/meetings', { date: '2083-08-11' }))
          .body as { id: string }
      ).id;
      const add = async (title: string) =>
        (
          (await h.as('admin').post(`/tasks/meetings/${a}/items`, { title }))
            .body as { id: string }
        ).id;
      const kept = await add('Несделанный');
      const gone = await add('Удалённый');
      await h.as('admin').delete(`/tasks/items/${gone}`);
      const closed = await h
        .as('admin')
        .post(`/tasks/meetings/${a}/close`, { toMeetingId: b });
      expect(closed.status).toBeLessThan(300);
      const where = async (id: string) =>
        (
          await h.sql<{ meeting_id: string }>(
            `SELECT meeting_id FROM elders_meeting_items WHERE id = $1`,
            [id],
          )
        )[0].meeting_id;
      // The control moved; the deleted one stayed where it was deleted.
      expect(await where(kept)).toBe(b);
      expect(await where(gone)).toBe(a);
    });
  });

  describe('a duty', () => {
    const sheet = (week: string) =>
      h.sql<{
        id: string;
        duty_type: string;
        slot_index: number;
        sort_order: number;
        publisher_id: string | null;
        notes: string | null;
      }>(
        `SELECT id, duty_type, slot_index, sort_order, publisher_id, notes
           FROM duties WHERE week_start_date = $1 AND event_type = 'midweek'
          ORDER BY sort_order, slot_index, id`,
        [week],
      );
    const generate = (week: string) =>
      h.as('admin').post('/duties/generate', {
        weekStartDate: week,
        eventType: 'midweek',
      });

    it('the bin: the very row comes back, person, place, note and all, with the warnings of an assignment', async () => {
      const week = monday(6);
      expect((await generate(week)).status).toBeLessThan(300);
      const mic = (await sheet(week)).find(
        (r) => r.duty_type === 'microphone' && r.slot_index === 1,
      )!;
      expect(
        (
          await h.as('admin').patch(`/duties/${mic.id}/assign`, {
            publisherId: brother,
            notes: 'левый проход',
          })
        ).status,
      ).toBeLessThan(300);
      // The same brother on another place that evening: a warning on return.
      const sec = (await sheet(week)).find((r) => r.duty_type === 'security')!;
      await h
        .as('admin')
        .patch(`/duties/${sec.id}/assign`, { publisherId: brother });
      const before = await sheet(week);

      expect(
        (await h.as('admin').delete(`/duties/${mic.id}`)).status,
      ).toBeLessThan(300);
      expect((await sheet(week)).some((r) => r.id === mic.id)).toBe(false);

      const back = await h.as('admin').post(`/duties/${mic.id}/restore`);
      expect(back.status).toBeLessThan(300);
      expect(back.body.warnings).toContain('already_on_duty');
      expect(await sheet(week)).toEqual(before);
      expect(await journal(mic.id)).toEqual(['UPDATE', 'DELETE', 'RESTORE']);
      // Twice is once.
      expect(
        (await h.as('admin').post(`/duties/${mic.id}/restore`)).status,
      ).toBeLessThan(300);
      expect(await sheet(week)).toEqual(before);
    });

    it('a whole place comes back with everybody on it', async () => {
      const week = monday(7);
      await generate(week);
      const add = async () =>
        (
          await h.as('admin').post('/duties/custom', {
            weekStartDate: week,
            eventType: 'midweek',
            customLabel: 'Парковка',
            publisherId: brother,
          })
        ).body as { duty: { id: string } };
      const a = (await add()).duty.id;
      await add();
      const before = await sheet(week);
      expect((await h.as('admin').delete(`/duties/${a}/place`)).status).toBe(
        204,
      );
      expect((await sheet(week)).length).toBe(before.length - 2);
      const back = await h.as('admin').post(`/duties/${a}/restore`);
      expect(back.status).toBeLessThan(300);
      expect(await sheet(week)).toEqual(before);
    });

    it('not over a place filled since: nothing comes back, nothing is overwritten', async () => {
      const week = monday(8);
      await generate(week);
      const att = (await sheet(week)).find(
        (r) => r.duty_type === 'microphone' && r.slot_index === 0,
      )!;
      await h.as('admin').delete(`/duties/${att.id}`);
      // «Заполнить неделю» again: the slot is made anew.
      await generate(week);
      const now = await sheet(week);
      expect(
        now.some((r) => r.duty_type === 'microphone' && r.slot_index === 0),
      ).toBe(true);
      const back = await h.as('admin').post(`/duties/${att.id}/restore`);
      expect(back.status).toBe(409);
      expect(back.body.code).toBe('DUTY_SLOT_TAKEN');
      expect(await sheet(week)).toEqual(now);
    });

    it('only the duty coordinators may bring one back', async () => {
      const week = monday(9);
      await generate(week);
      const row = (await sheet(week))[0];
      await h.as('admin').delete(`/duties/${row.id}`);
      expect(
        (await h.as('duty.brother').post(`/duties/${row.id}/restore`)).status,
      ).toBe(403);
    });

    it('nothing to bring back for a duty never deleted', async () => {
      const week = monday(10);
      await generate(week);
      const row = (await sheet(week))[0];
      const r = await h.as('admin').post(`/duties/${row.id}/restore`);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('DUTY_NOT_RESTORABLE');
    });

    it('a place of its own whose number went to a new place comes back under the next one', async () => {
      const week = monday(13);
      await generate(week);
      const custom = (label: string) =>
        h.as('admin').post('/duties/custom', {
          weekStartDate: week,
          eventType: 'midweek',
          customLabel: label,
        });
      const first = (
        (await custom('Гардероб')).body as { duty: { id: string } }
      ).duty.id;
      await h.as('admin').delete(`/duties/${first}/place`);
      // A new place, another name, gets the freed number.
      expect((await custom('Касса')).status).toBe(201);
      const back = await h.as('admin').post(`/duties/${first}/restore`);
      expect(back.status).toBeLessThan(300);
      const rows = await h.sql<{
        id: string;
        custom_label: string;
        slot_index: number;
        sort_order: number;
      }>(
        `SELECT id, custom_label, slot_index, sort_order FROM duties
          WHERE week_start_date = $1 AND event_type = 'midweek' AND duty_type = 'custom'`,
        [week],
      );
      const g = rows.find((r) => r.id === first)!;
      const k = rows.find((r) => r.custom_label === 'Касса')!;
      // At the end, under its own number: the new place is not split.
      expect(g.sort_order).toBeGreaterThan(k.sort_order);
      expect(g.slot_index).not.toBe(k.slot_index);
    });

    it('a row of a place whose slot a brother added since took is refused', async () => {
      const week = monday(17);
      await generate(week);
      const add = async () =>
        (
          (
            await h.as('admin').post('/duties/custom', {
              weekStartDate: week,
              eventType: 'midweek',
              customLabel: 'Встреча гостей',
            })
          ).body as { duty: { id: string } }
        ).duty.id;
      await add();
      const second = await add();
      await h.as('admin').delete(`/duties/${second}`);
      // «Ещё брат»: the freed number goes to the new row of the same place.
      await add();
      const now = await sheet(week);
      const back = await h.as('admin').post(`/duties/${second}/restore`);
      expect(back.status).toBe(409);
      expect(back.body.code).toBe('DUTY_SLOT_TAKEN');
      expect(await sheet(week)).toEqual(now);
    });

    it('a snapshot is let go after a day; the entry stays', async () => {
      const week = monday(18);
      await generate(week);
      const row = (await sheet(week))[0];
      await h.as('admin').delete(`/duties/${row.id}`);
      await h.sql(
        `UPDATE audit_logs SET created_at = created_at - interval '2 days'
          WHERE entity_id = $1 AND action = 'DELETE'`,
        [row.id],
      );
      await h.app.get(AuditLogService).forgetDutySnapshots();
      const [entry] = await h.sql<{
        before: string | null;
        after: string | null;
      }>(
        `SELECT before_json AS before, after_json AS after FROM audit_logs
          WHERE entity_id = $1 AND action = 'DELETE'`,
        [row.id],
      );
      expect(entry.before).toBeNull();
      expect(entry.after).not.toBeNull();
    });

    it('not into a sheet changed under it: one row of a place renamed since', async () => {
      const week = monday(14);
      await generate(week);
      const add = async () =>
        (
          (
            await h.as('admin').post('/duties/custom', {
              weekStartDate: week,
              eventType: 'midweek',
              customLabel: 'Парковка',
            })
          ).body as { duty: { id: string } }
        ).duty.id;
      const a = await add();
      const b = await add();
      await h.as('admin').delete(`/duties/${a}`);
      await h
        .as('admin')
        .patch(`/duties/${b}/label`, { customLabel: 'Стоянка' });
      const now = await sheet(week);
      const back = await h.as('admin').post(`/duties/${a}/restore`);
      expect(back.status).toBe(409);
      expect(back.body.code).toBe('DUTY_SHEET_CHANGED');
      expect(await sheet(week)).toEqual(now);
    });

    it('«Отменить» is for the moment after: too late later', async () => {
      const week = monday(15);
      await generate(week);
      const row = (await sheet(week))[0];
      await h.as('admin').delete(`/duties/${row.id}`);
      await h.sql(
        `UPDATE audit_logs SET created_at = created_at - interval '11 minutes'
          WHERE entity_id = $1 AND action = 'DELETE'`,
        [row.id],
      );
      const r = await h.as('admin').post(`/duties/${row.id}/restore`);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('DUTY_UNDO_EXPIRED');
    });

    it('brought back and gone again without a word: not reported as back', async () => {
      const week = monday(16);
      await generate(week);
      const row = (await sheet(week))[0];
      await h.as('admin').delete(`/duties/${row.id}`);
      await h.as('admin').post(`/duties/${row.id}/restore`);
      // A template change takes rows away without a duty entry.
      await h.sql(`DELETE FROM duties WHERE id = $1`, [row.id]);
      const r = await h.as('admin').post(`/duties/${row.id}/restore`);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('DUTY_NOT_RESTORABLE');
    });

    it('an announced Memorial: taken off by the bin, he is told; brought back, told again', async () => {
      // The Memorial a week ahead, its programme announced.
      const week = monday(12);
      const date = new Date(`${week}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + 2);
      const day = date.toISOString().slice(0, 10);
      await h.sql(
        `INSERT INTO special_events (congregation_id, type, date, time, title, memorial_published_at)
         VALUES ($1, 'memorial', $2, '19:00', 'Вечеря', now())`,
        [cong, day],
      );
      const made = await h.as('admin').post('/duties/custom', {
        weekStartDate: week,
        eventType: 'memorial',
        customLabel: 'Встреча гостей',
        publisherId: brother,
      });
      expect(made.status).toBe(201);
      const id = (made.body as { duty: { id: string } }).duty.id;
      const told = (kind: string) =>
        h.sql(
          `SELECT 1 FROM notification_outbox WHERE user_id = $1 AND dedupe_key LIKE $2`,
          [brotherUser, `memorial:%${kind}%`],
        );
      const removedBefore = (await told(':off:')).length;
      const addedBefore = (await told(':add:')).length;
      await h.as('admin').delete(`/duties/${id}`);
      expect((await told(':off:')).length).toBe(removedBefore + 1);
      await h.as('admin').post(`/duties/${id}/restore`);
      expect((await told(':add:')).length).toBe(addedBefore + 1);
    });
  });
});
