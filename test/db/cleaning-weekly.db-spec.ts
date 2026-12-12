import { todayIn } from '../../src/common/congregation-clock';
import { Harness, startHarness } from './harness';

/**
 * THE WEEKLY CLEANING MADE VISIBLE (cleaning R-02…R-06, 5 December 2026).
 *
 *  ov    — the overseer of group «Уборка А»
 *  as    — its assistant
 *  mem   — a publisher of the group
 *  other — a publisher of another group
 *  co    — the cleaning coordinator
 */
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const mondayOf = (d: string) =>
  addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

describe('the weekly cleaning (real database)', () => {
  let h: Harness;
  let tenant: string;
  let groupA: string;
  let groupB: string;
  const users: Record<string, string> = {};
  const today = todayIn(new Date(), 'Europe/Berlin');
  const thisWeek = mondayOf(today);
  const nextWeek = addDays(thisWeek, 7);

  const slot = async (week: string, slotType: string, group: string) =>
    h.sql(
      `INSERT INTO cleaning_assignments (congregation_id, week_start_date, slot_type, service_group_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ON CONSTRAINT uq_cleaning_slot DO UPDATE SET service_group_id = EXCLUDED.service_group_id`,
      [tenant, week, slotType, group],
    );

  beforeAll(async () => {
    h = await startHarness();
    tenant = (
      await h.sql<{ id: string }>(`SELECT id FROM congregations LIMIT 1`)
    )[0].id;
    await h.sql(
      `UPDATE congregations SET timezone = 'Europe/Berlin' WHERE id = $1`,
      [tenant],
    );
    // The congregation meets, so the weeks have meetings to clean after.
    await h.sql(
      `INSERT INTO meeting_settings (congregation_id, effective_from, midweek_dow, midweek_time, weekend_dow, weekend_time, address, microphone_slots)
       VALUES ($1, '2020-01-01', 3, '19:00', 7, '10:00', 'Saal', 2)`,
      [tenant],
    );
    const card: Record<string, string> = {};
    for (const w of ['ov', 'as', 'mem', 'other', 'co']) {
      card[w] = await h.addPublisher({
        firstName: w,
        lastName: 'Уборка',
        appointment: 'publisher',
        baptismDate: '2000-01-01',
      });
      users[w] = await h.addUser({
        login: `cw${w}user`,
        role: 'publisher',
        publisherId: card[w],
      });
    }
    await h.sql(
      `INSERT INTO responsibilities (congregation_id, type, user_id) VALUES ($1, 'cleaning_coordinator', $2)`,
      [tenant, users.co],
    );
    [{ id: groupA }] = await h.sql<{ id: string }>(
      `INSERT INTO service_groups (congregation_id, name, overseer_publisher_id, assistant_publisher_id)
       VALUES ($1, 'Уборка А', $2, $3) RETURNING id`,
      [tenant, card.ov, card.as],
    );
    [{ id: groupB }] = await h.sql<{ id: string }>(
      `INSERT INTO service_groups (congregation_id, name) VALUES ($1, 'Уборка Б') RETURNING id`,
      [tenant],
    );
    await h.sql(
      `UPDATE publishers SET service_group_id = $1 WHERE id = ANY($2::uuid[])`,
      [groupA, [card.ov, card.as, card.mem]],
    );
    await h.sql(`UPDATE publishers SET service_group_id = $1 WHERE id = $2`, [
      groupB,
      card.other,
    ]);
  });
  afterAll(async () => {
    await h?.close();
  });

  // Saturday of next week, 15:00 in Berlin (13:00 or 14:00 UTC).
  const saturday = () => {
    const d = addDays(nextWeek, 5);
    const winter = Number(d.slice(5, 7)) < 4 || Number(d.slice(5, 7)) > 10;
    return `${d}T${winter ? '14' : '13'}:00:00.000Z`;
  };

  it('the assistant chooses the day; a member of the group cannot (R-02)', async () => {
    await slot(nextWeek, 'thorough', groupA);
    const body = { weekStartDate: nextWeek, plannedAt: saturday() };
    expect(
      (await h.as('cwmemuser').patch('/cleaning/thorough-plan', body)).status,
    ).toBe(403);
    expect(
      (await h.as('cwotheruser').patch('/cleaning/thorough-plan', body)).status,
    ).toBe(403);
    const res = await h.as('cwasuser').patch('/cleaning/thorough-plan', body);
    expect(res.status).toBe(200);
  });

  it('the whole group hears the day, and the journal keeps who chose it (R-03, R-04)', async () => {
    const told = await h.sql<{ user_id: string }>(
      `SELECT user_id FROM notification_outbox WHERE kind = 'cleaning_weekly_day'`,
    );
    expect(told.map((r) => r.user_id).sort()).toEqual(
      [users.ov, users.as, users.mem].sort(),
    );
    const [row] = await h.sql<{ id: string }>(
      `SELECT id FROM cleaning_assignments WHERE congregation_id = $1 AND week_start_date = $2 AND slot_type = 'thorough'`,
      [tenant, nextWeek],
    );
    const audit = await h.sql<{ actor_user_id: string }>(
      `SELECT actor_user_id FROM audit_logs WHERE entity_type = 'cleaning' AND entity_id = $1 AND action = 'UPDATE'`,
      [row.id],
    );
    expect(audit.map((a) => a.actor_user_id)).toContain(users.as);
  });

  it('the same day again tells nobody twice', async () => {
    const before = await h.sql(
      `SELECT 1 FROM notification_outbox WHERE kind = 'cleaning_weekly_day'`,
    );
    await h
      .as('cwovuser')
      .patch('/cleaning/thorough-plan', {
        weekStartDate: nextWeek,
        plannedAt: saturday(),
      })
      .expect(200);
    const after = await h.sql(
      `SELECT 1 FROM notification_outbox WHERE kind = 'cleaning_weekly_day'`,
    );
    expect(after.length).toBe(before.length);
  });

  it('the same day set again after it was taken off is told again (review)', async () => {
    const count = async () =>
      (
        await h.sql(
          `SELECT 1 FROM notification_outbox WHERE kind = 'cleaning_weekly_day'`,
        )
      ).length;
    const n0 = await count();
    const as = h.as('cwovuser');
    await as
      .patch('/cleaning/thorough-plan', {
        weekStartDate: nextWeek,
        plannedAt: null,
      })
      .expect(200);
    await as
      .patch('/cleaning/thorough-plan', {
        weekStartDate: nextWeek,
        plannedAt: saturday(),
      })
      .expect(200);
    // Three people, twice: taken off, then set again.
    expect((await count()) - n0).toBe(6);
  });

  it('a week is given by its Monday (review)', async () => {
    const tuesday = addDays(thisWeek, 1);
    expect(
      (
        await h.as('cwmemuser').patch('/cleaning/thorough-done', {
          weekStartDate: tuesday,
          done: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (await h.as('cwcouser').get(`/cleaning/fill-preview?from=${tuesday}`))
        .status,
    ).toBe(400);
  });

  it('«Убрано»: the overseer or his assistant, from the first day of the week (R-14)', async () => {
    await slot(thisWeek, 'thorough', groupA);
    // Somebody of another group, and now an ordinary member of this one.
    for (const who of ['cwotheruser', 'cwmemuser']) {
      expect(
        (
          await h.as(who).patch('/cleaning/thorough-done', {
            weekStartDate: thisWeek,
            done: true,
          })
        ).status,
      ).toBe(403);
    }
    const res = await h.as('cwovuser').patch('/cleaning/thorough-done', {
      weekStartDate: thisWeek,
      done: true,
      shortage: '  перчатки  ',
    });
    expect(res.status).toBe(200);
    expect(res.body.doneAt).toBeTruthy();
    expect(res.body.shortage).toBe('перчатки');
    // A second «done» without a note keeps the note (review).
    const again = await h.as('cwasuser').patch('/cleaning/thorough-done', {
      weekStartDate: thisWeek,
      done: true,
    });
    expect(again.body.shortage).toBe('перчатки');
    expect(
      (
        await h.as('cwovuser').patch('/cleaning/thorough-done', {
          weekStartDate: nextWeek,
          done: true,
        })
      ).status,
    ).toBe(400);
  });

  it('the group sees who said «Убрано» and what ran out (R-14)', async () => {
    const sum = await h.as('cwmemuser').get('/congregation-summary');
    const w = sum.body.cleaning.weekly;
    expect(w.weekStart).toBe(thisWeek);
    expect(w.doneAt).toBeTruthy();
    expect(w.shortage).toBe('перчатки');
    expect(w.doneBy).toEqual({ name: 'Уборка ov', leader: true });
    // A member may say nothing: canPick is the button.
    expect(w.canPick).toBe(false);
    const ov = await h.as('cwovuser').get('/congregation-summary');
    expect(ov.body.cleaning.weekly.canPick).toBe(true);
  });

  it('«my assignments» shows the week marked, as the card does (12 December 2026)', async () => {
    const mine = await h.as('cwmemuser').get('/me/assignments');
    const item = (
      mine.body.items as {
        kind: string;
        label: string;
        weekStartDate: string;
        doneAt?: string;
      }[]
    ).find(
      (i) =>
        i.kind === 'cleaning' &&
        i.label === 'thorough' &&
        i.weekStartDate === thisWeek,
    );
    expect(item?.doneAt).toBeTruthy();
  });

  it('the coordinator marks it after a word with the group; the list says so (R-14)', async () => {
    const back = await h.as('cwasuser').patch('/cleaning/thorough-done', {
      weekStartDate: thisWeek,
      done: false,
    });
    expect(back.body.doneAt).toBeNull();
    expect(back.body.shortage).toBeNull();
    await h
      .as('cwcouser')
      .patch('/cleaning/thorough-done', { weekStartDate: thisWeek, done: true })
      .expect(200);
    const r = await h
      .as('cwcouser')
      .get(`/cleaning/range?weekStart=${thisWeek}&weekEnd=${nextWeek}`);
    const row = (
      r.body as {
        slotType: string;
        doneBy: { name: string | null; leader: boolean } | null;
      }[]
    ).find((x) => x.slotType === 'thorough');
    expect(row?.doneBy).toEqual({ name: 'Уборка co', leader: false });
  });

  it('«Нужно сделать»: the leaders see «choose the day», the coordinator the gaps (R-03, R-05)', async () => {
    const week3 = addDays(thisWeek, 14);
    await h.sql(
      `DELETE FROM cleaning_assignments WHERE congregation_id = $1 AND week_start_date = $2`,
      [tenant, week3],
    );
    // Next week's day is set above; take it off to ask again.
    await h
      .as('cwcouser')
      .patch('/cleaning/thorough-plan', {
        weekStartDate: nextWeek,
        plannedAt: null,
      })
      .expect(200);
    const kinds = async (who: string) =>
      (await h.as(who).get('/me/pending')).body.items.map(
        (i: { kind: string }) => i.kind,
      );
    expect(await kinds('cwasuser')).toContain('cleaning_day');
    expect(await kinds('cwovuser')).toContain('cleaning_day');
    expect(await kinds('cwmemuser')).not.toContain('cleaning_day');
    expect(await kinds('cwcouser')).toContain('cleaning_gaps');
    expect(await kinds('cwmemuser')).not.toContain('cleaning_gaps');
  });

  it('«Заполнить квартал»: each slot keeps its turn, filled weeks stay (R-05)', async () => {
    const from = addDays(thisWeek, 7 * 20);
    const groups = (
      await h.sql<{ id: string }>(
        `SELECT id FROM service_groups WHERE congregation_id = $1 AND deleted_at IS NULL ORDER BY name ASC`,
        [tenant],
      )
    ).map((g) => g.id);
    const ia = groups.indexOf(groupA);
    // Group A had the weekly cleaning last; the week after next is filled.
    const before = addDays(from, -7);
    const third = addDays(from, 14);
    await slot(before, 'thorough', groupA);
    // After the meetings too: both turns would now name the same next group.
    await slot(before, 'after_meeting', groupA);
    await slot(third, 'thorough', groupB);
    expect(
      (await h.as('cwmemuser').get(`/cleaning/fill-preview?from=${from}`))
        .status,
    ).toBe(403);
    const res = await h
      .as('cwcouser')
      .get(`/cleaning/fill-preview?from=${from}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(13);
    const t = res.body.map(
      (w: { thorough: { serviceGroupId: string; existing: boolean } }) =>
        w.thorough,
    );
    // The next group cleans after the meetings; the weekly one goes on to
    // the group after it (never both to one group in one week).
    expect(t[0]).toEqual({
      serviceGroupId: groups[(ia + 2) % groups.length],
      existing: false,
    });
    expect(t[2]).toEqual({ serviceGroupId: groupB, existing: true });
    // After a filled week the turn goes on from it.
    const ib = groups.indexOf(groupB);
    expect([
      groups[(ib + 1) % groups.length],
      groups[(ib + 2) % groups.length],
    ]).toContain(t[3].serviceGroupId);

    expect(
      (res.body as { afterMeeting: unknown }[]).filter((w) => w.afterMeeting)
        .length,
    ).toBeGreaterThan(0);
    // A new weekly cleaning never falls to the group that cleans after the
    // meetings that same week.
    for (const w of res.body as {
      afterMeeting: { serviceGroupId: string } | null;
      thorough: { serviceGroupId: string; existing: boolean };
    }[]) {
      if (!w.thorough.existing && w.afterMeeting)
        expect(w.thorough.serviceGroupId).not.toBe(
          w.afterMeeting.serviceGroupId,
        );
    }

    // Writing: only empty weeks, a filled one counted as skipped.
    const items = [
      { weekStartDate: from, slotType: 'thorough', serviceGroupId: groupA },
      {
        weekStartDate: third,
        slotType: 'thorough',
        serviceGroupId: groupA,
      },
    ];
    const w = await h.as('cwcouser').post('/cleaning/fill', { items });
    expect(w.status).toBe(201);
    expect(w.body).toEqual({ written: 1, skipped: 1 });
    const [kept] = await h.sql<{ service_group_id: string }>(
      `SELECT service_group_id FROM cleaning_assignments WHERE congregation_id = $1 AND week_start_date = $2 AND slot_type = 'thorough'`,
      [tenant, third],
    );
    expect(kept.service_group_id).toBe(groupB);
  });
});
