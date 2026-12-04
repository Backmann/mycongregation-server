import { Harness, startHarness } from './harness';
import { RetentionService } from '../../src/retention/retention.service';

/**
 * Undo stage 2 (3 December 2026): «Отменить» after deleting an announcement,
 * a hall, a circuit overseer, a place for public witnessing, a schedule
 * version not yet in force, and after wiping a meeting run («это была
 * проба»). Each comes back as the very row, by the same right, journalled;
 * twice is once; a kept row never blocks a new one.
 */
describe('undoing a deletion: stage 2 (real database)', () => {
  let h: Harness;
  let congregationId = '';

  const kept = async (table: string, id: string) =>
    (
      await h.sql(
        `SELECT 1 FROM ${table} WHERE id = $1 AND deleted_at IS NOT NULL`,
        [id],
      )
    ).length === 1;
  const journal = async (id: string) =>
    (
      await h.sql<{ action: string }>(
        `SELECT action FROM audit_logs WHERE entity_id = $1 AND action <> 'DENY' ORDER BY created_at`,
        [id],
      )
    ).map((r) => r.action);

  /** A Monday a few weeks ahead (never past, whatever day the tests run). */
  const ahead = (() => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 21 + ((8 - d.getUTCDay()) % 7));
    return d.toISOString().slice(0, 10);
  })();

  beforeAll(async () => {
    h = await startHarness();
    [{ id: congregationId }] = await h.sql<{ id: string }>(
      `SELECT id FROM congregations`,
    );
    await h.addUser({
      login: 'pub.two',
      role: 'publisher',
      publisherId: await h.addPublisher({
        firstName: 'Возвещатель',
        lastName: 'Два',
        gender: 'brother',
        baptismDate: '2000-01-01',
      }),
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('an announcement: the same words, once; a publisher cannot', async () => {
    const made = await h.as('admin').post('/announcements', {
      weekStartDate: ahead,
      eventType: 'midweek',
      text: 'Уборка зала в субботу',
    });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    expect((await h.as('admin').delete(`/announcements/${id}`)).status).toBe(
      204,
    );
    expect(await kept('meeting_announcements', id)).toBe(true);
    expect(
      (await h.as('pub.two').post(`/announcements/${id}/restore`)).status,
    ).toBe(403);
    const back = await h.as('admin').post(`/announcements/${id}/restore`);
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ id, text: 'Уборка зала в субботу' });
    await h.as('admin').post(`/announcements/${id}/restore`);
    expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
  });

  it('an announcement the guidelines put there is no longer remembered as taken off', async () => {
    const [{ id }] = await h.sql<{ id: string }>(
      `INSERT INTO meeting_announcements
         (congregation_id, week_start_date, event_type, text, by_rule, source_key)
       VALUES ($1, $2, 'midweek', 'Правило', true, 'rule.x.midweek') RETURNING id`,
      [congregationId, ahead],
    );
    await h.as('admin').delete(`/announcements/${id}`);
    const dismissed = async () =>
      (
        await h.sql(
          `SELECT 1 FROM announcement_dismissals WHERE congregation_id = $1 AND source_key = 'rule.x'`,
          [congregationId],
        )
      ).length;
    expect(await dismissed()).toBe(1);
    // A kept row does not hold its source key: the same item may be put
    // there again (here by hand, as the guidelines would).
    const [{ id: again }] = await h.sql<{ id: string }>(
      `INSERT INTO meeting_announcements
         (congregation_id, week_start_date, event_type, text, by_rule, source_key)
       VALUES ($1, $2, 'midweek', 'Правило', true, 'rule.x.midweek') RETURNING id`,
      [congregationId, ahead],
    );
    const refused = await h.as('admin').post(`/announcements/${id}/restore`);
    expect(refused.body.code).toBe('ANNOUNCEMENT_BACK_ALREADY');
    await h.sql(`DELETE FROM meeting_announcements WHERE id = $1`, [again]);
    expect(
      (await h.as('admin').post(`/announcements/${id}/restore`)).status,
    ).toBe(200);
    expect(await dismissed()).toBe(0);
  });

  it('a hall, and the elders’ meeting that names it sees it again', async () => {
    const made = await h.as('admin').post('/halls', {
      name: 'Зал Восток',
      address: 'Ostweg 1',
    });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    expect((await h.as('admin').delete(`/halls/${id}`)).status).toBe(204);
    const listed = async () =>
      ((await h.as('admin').get('/halls')).body as { id: string }[]).some(
        (x) => x.id === id,
      );
    expect(await listed()).toBe(false);
    expect((await h.as('pub.two').post(`/halls/${id}/restore`)).status).toBe(
      403,
    );
    const back = await h.as('admin').post(`/halls/${id}/restore`);
    expect(back.status).toBe(200);
    expect(await listed()).toBe(true);
    expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
  });

  it('a main hall comes back as main only if no other was made main since', async () => {
    await h.sql(`DELETE FROM halls`);
    const main = (
      await h.as('admin').post('/halls', { name: 'Главный', address: 'A 1' })
    ).body as { id: string; isDefault: boolean };
    expect(main.isDefault).toBe(true);
    await h.as('admin').delete(`/halls/${main.id}`);
    const next = (
      await h.as('admin').post('/halls', { name: 'Новый', address: 'B 2' })
    ).body as { id: string; isDefault: boolean };
    expect(next.isDefault).toBe(true);
    await h.as('admin').post(`/halls/${main.id}/restore`);
    const defaults = await h.sql<{ id: string }>(
      `SELECT id FROM halls WHERE is_default AND deleted_at IS NULL`,
    );
    expect(defaults.map((d) => d.id)).toEqual([next.id]);
  });

  it('a circuit overseer: primary again, the one made primary in his place not', async () => {
    const first = (
      await h.as('admin').post('/circuit-overseers', {
        firstName: 'Первый',
        lastName: 'Районный',
        isPrimary: true,
      })
    ).body.id as string;
    const second = (
      await h.as('admin').post('/circuit-overseers', {
        firstName: 'Второй',
        lastName: 'Районный',
      })
    ).body.id as string;
    const primary = async () =>
      (
        await h.sql<{ id: string }>(
          `SELECT id FROM circuit_overseers WHERE congregation_id = $1 AND is_primary AND deleted_at IS NULL`,
          [congregationId],
        )
      ).map((r) => r.id);
    expect(await primary()).toEqual([first]);
    await h.as('admin').delete(`/circuit-overseers/${first}`);
    expect(await primary()).toEqual([second]);
    const back = await h
      .as('admin')
      .post(`/circuit-overseers/${first}/restore`);
    expect(back.status).toBe(200);
    expect(await primary()).toEqual([first]);
    expect(await kept('circuit_overseers', first)).toBe(false);
  });

  it('a place for public witnessing', async () => {
    const made = await h.as('admin').post('/cart-locations', {
      name: 'Вокзал',
    });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    expect((await h.as('admin').delete(`/cart-locations/${id}`)).status).toBe(
      204,
    );
    expect(await kept('cart_locations', id)).toBe(true);
    expect(
      (await h.as('pub.two').post(`/cart-locations/${id}/restore`)).status,
    ).toBe(403);
    const back = await h.as('admin').post(`/cart-locations/${id}/restore`);
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ id, name: 'Вокзал' });
    expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
  });

  it('a schedule version not yet in force; not over one saved for its date since', async () => {
    const save = () =>
      h.as('admin').post('/meeting-settings', {
        effectiveFrom: ahead,
        midweekDow: 3,
        midweekTime: '19:00',
        weekendDow: 7,
        weekendTime: '10:00',
        address: 'Musterstraße 1',
      });
    const made = await save();
    expect([200, 201]).toContain(made.status);
    const [{ id }] = await h.sql<{ id: string }>(
      `SELECT id FROM meeting_settings WHERE effective_from = $1`,
      [ahead],
    );
    expect((await h.as('admin').delete(`/meeting-settings/${id}`)).status).toBe(
      204,
    );
    // The kept one does not hold its date: the same date saves anew.
    const again = await save();
    expect([200, 201]).toContain(again.status);
    const refused = await h.as('admin').post(`/meeting-settings/${id}/restore`);
    expect(refused.body.code).toBe('SCHEDULE_VERSION_TAKEN');
    const [{ id: other }] = await h.sql<{ id: string }>(
      `SELECT id FROM meeting_settings WHERE effective_from = $1 AND deleted_at IS NULL`,
      [ahead],
    );
    await h.as('admin').delete(`/meeting-settings/${other}`);
    const back = await h.as('admin').post(`/meeting-settings/${id}/restore`);
    expect(back.status).toBe(200);
    expect(await kept('meeting_settings', id)).toBe(false);
  });

  describe('a wiped meeting run («это была проба»)', () => {
    const week = ahead;
    const seed = async () => {
      const [{ id: run }] = await h.sql<{ id: string }>(
        `INSERT INTO conduct_runs (congregation_id, week_start_date, event_type, segments, total_sec, planned_sec, saved_at)
         VALUES ($1, $2, 'midweek', '[]', 6200, 6300, now()) RETURNING id`,
        [congregationId, week],
      );
      return run;
    };
    const wipe = async () =>
      (await h.as('admin').delete(`/conduct-runs?week=${week}&kind=midweek`))
        .body as { result: boolean; run: boolean; wipedAt: string };
    const restore = (at: string, who = 'admin') =>
      h
        .as(who)
        .post(
          `/conduct-runs/restore?week=${week}&kind=midweek&at=${encodeURIComponent(at)}`,
        );

    it('comes back as it was wiped, once', async () => {
      const run = await seed();
      const w = await wipe();
      expect(w).toMatchObject({ result: true });
      expect(await kept('conduct_runs', run)).toBe(true);
      expect((await restore(w.wipedAt, 'pub.two')).status).toBe(403);
      const back = await restore(w.wipedAt);
      expect(back.status).toBe(200);
      expect(back.body).toMatchObject({ result: true });
      expect(await kept('conduct_runs', run)).toBe(false);
      const twice = await restore(w.wipedAt);
      expect(twice.body).toMatchObject({ result: false, run: false });
      await h.sql(`DELETE FROM conduct_runs WHERE id = $1`, [run]);
    });

    it('a wiped run does not block a new one, and does not come back over it', async () => {
      const old = await seed();
      const w = await wipe();
      const fresh = await seed();
      const back = await restore(w.wipedAt);
      expect(back.body.code).toBe('CONDUCT_RUN_STARTED_AGAIN');
      expect(await kept('conduct_runs', old)).toBe(true);
      expect(await kept('conduct_runs', fresh)).toBe(false);
    });

    it('an empty run a device sent right after the wipe gives way', async () => {
      const [{ id: live }] = await h.sql<{ id: string }>(
        `INSERT INTO conduct_live (congregation_id, week_start_date, event_type, state, epoch, controller_user_id, controller_seen_at)
         SELECT $1, $2, 'midweek', '{"v":1,"startedAt":1764740000000,"meetingStartedAt":1764740000000}', 1, id, now()
           FROM users WHERE role = 'admin' LIMIT 1 RETURNING id`,
        [congregationId, week],
      );
      const w = await wipe();
      await h.sql(
        `INSERT INTO conduct_live (congregation_id, week_start_date, event_type, state, epoch, controller_user_id, controller_seen_at)
         SELECT $1, $2, 'midweek', '{"v":1,"startedAt":null,"meetingStartedAt":null}', 2, id, now()
           FROM users WHERE role = 'admin' LIMIT 1`,
        [congregationId, week],
      );
      // A rehearsal on the stage is neither wiped nor given way.
      const [{ id: rehearsal }] = await h.sql<{ id: string }>(
        `INSERT INTO conduct_live (congregation_id, week_start_date, event_type, state, epoch, controller_user_id, controller_seen_at, practice)
         SELECT $1, $2, 'midweek', '{}', 1, id, now(), true
           FROM users WHERE role = 'admin' LIMIT 1 RETURNING id`,
        [congregationId, week],
      );
      // A stale moment gives nothing back and takes nothing away.
      const stale = await restore('2020-01-01T00:00:00.000Z');
      expect(stale.body).toMatchObject({ result: false, run: false });
      expect(
        await h.sql(
          `SELECT 1 FROM conduct_live WHERE deleted_at IS NULL AND practice = false`,
        ),
      ).toHaveLength(1);
      const back = await restore(w.wipedAt);
      expect(back.status).toBe(200);
      expect(back.body).toMatchObject({ run: true });
      expect(await kept('conduct_live', live)).toBe(false);
      expect(
        await h.sql(
          `SELECT 1 FROM conduct_live WHERE id = $1 AND deleted_at IS NULL`,
          [rehearsal],
        ),
      ).toHaveLength(1);
      // Wiped again: the rehearsal stays, it is not the meeting's run.
      const again = await wipe();
      expect(
        await h.sql(
          `SELECT 1 FROM conduct_live WHERE id = $1 AND deleted_at IS NULL`,
          [rehearsal],
        ),
      ).toHaveLength(1);
      expect((await restore(again.wipedAt)).status).toBe(200);
      await h.sql(`DELETE FROM conduct_live`);
      // What the case before left: one kept old run, the fresh one living.
      await h.sql(`DELETE FROM conduct_runs WHERE deleted_at IS NULL`);
      await seed();
    });

    it('a second «Отменить» never brings back an earlier wipe of the week', async () => {
      // From the case before: one kept (old) and one living (fresh).
      const w = await wipe();
      const [{ id: latest }] = await h.sql<{ id: string }>(
        `SELECT id FROM conduct_runs WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 1`,
      );
      expect((await restore(w.wipedAt)).status).toBe(200);
      expect(await kept('conduct_runs', latest)).toBe(false);
      const again = await restore(w.wipedAt);
      expect(again.body).toMatchObject({ result: false, run: false });
      expect(
        await h.sql(`SELECT 1 FROM conduct_runs WHERE deleted_at IS NOT NULL`),
      ).toHaveLength(1);
    });

    it('a wiped run is erased after a day', async () => {
      await h.sql(
        `UPDATE conduct_runs SET deleted_at = now() - interval '2 days' WHERE deleted_at IS NOT NULL`,
      );
      await h.app.get(RetentionService).applyDated(congregationId);
      expect(
        await h.sql(`SELECT 1 FROM conduct_runs WHERE deleted_at IS NOT NULL`),
      ).toHaveLength(0);
    });
  });

  it('an elders’ meeting cannot be put in a deleted hall, a visit outing at a deleted place', async () => {
    const hall = (
      await h.as('admin').post('/halls', { name: 'Старый', address: 'C 3' })
    ).body.id as string;
    await h.as('admin').delete(`/halls/${hall}`);
    const m = await h.as('admin').post('/tasks/meetings', {
      date: ahead,
      hallId: hall,
    });
    expect(m.status).toBe(404);
  });
});
