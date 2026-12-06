import { todayIn } from '../../src/common/congregation-clock';
import { Harness, startHarness } from './harness';

/**
 * THE GENERAL CLEANING AND THE WEEKLY ONE (cleaning R-11…R-13, 5 December
 * 2026): a week with a general cleaning has no weekly one; «Убрано» after it;
 * the coordinator told when none is set before the Memorial.
 */
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const mondayOf = (d: string) =>
  addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

describe('the general cleaning covers the weekly one (real database)', () => {
  let h: Harness;
  let tenant: string;
  let groupA: string;
  let groupB: string;
  let general: string;
  const today = todayIn(new Date(), 'Europe/Berlin');
  const thisWeek = mondayOf(today);
  const covered = addDays(thisWeek, 14);
  const event = async (type: string, date: string, title: string) =>
    (
      await h.sql<{ id: string }>(
        `INSERT INTO special_events (congregation_id, title, type, date, time) VALUES ($1, $2, $3, $4, '09:00') RETURNING id`,
        [tenant, title, type, date],
      )
    )[0].id;

  beforeAll(async () => {
    h = await startHarness();
    tenant = (
      await h.sql<{ id: string }>(`SELECT id FROM congregations LIMIT 1`)
    )[0].id;
    await h.sql(
      `UPDATE congregations SET timezone = 'Europe/Berlin' WHERE id = $1`,
      [tenant],
    );
    const card: Record<string, string> = {};
    const user: Record<string, string> = {};
    for (const w of ['ov', 'co', 'mem']) {
      card[w] = await h.addPublisher({
        firstName: w,
        lastName: 'Генеральная',
        appointment: 'publisher',
        baptismDate: '2000-01-01',
      });
      user[w] = await h.addUser({
        login: `cg${w}user`,
        role: 'publisher',
        publisherId: card[w],
      });
    }
    await h.sql(
      `INSERT INTO responsibilities (congregation_id, type, user_id) VALUES ($1, 'cleaning_coordinator', $2)`,
      [tenant, user.co],
    );
    [{ id: groupA }] = await h.sql<{ id: string }>(
      `INSERT INTO service_groups (congregation_id, name, overseer_publisher_id) VALUES ($1, 'Генеральная А', $2) RETURNING id`,
      [tenant, card.ov],
    );
    [{ id: groupB }] = await h.sql<{ id: string }>(
      `INSERT INTO service_groups (congregation_id, name) VALUES ($1, 'Генеральная Б') RETURNING id`,
      [tenant],
    );
    await h.sql(
      `UPDATE publishers SET service_group_id = $1 WHERE id = ANY($2::uuid[])`,
      [groupA, [card.ov, card.mem]],
    );
    // A Memorial in five weeks, a general cleaning in two (Saturday).
    await event('memorial', addDays(thisWeek, 35), 'Вечеря');
    general = await event(
      'general_cleaning',
      addDays(covered, 5),
      'Генеральная уборка',
    );
    await h.sql(
      `INSERT INTO cleaning_assignments (congregation_id, week_start_date, slot_type, service_group_id) VALUES ($1, $2, 'thorough', $3)`,
      [tenant, covered, groupA],
    );
  });
  afterAll(async () => {
    await h?.close();
  });

  it('no day can be chosen for the weekly cleaning of a covered week', async () => {
    const res = await h.as('cgovuser').patch('/cleaning/thorough-plan', {
      weekStartDate: covered,
      plannedAt: `${addDays(covered, 3)}T16:00:00.000Z`,
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CLEANING_COVERED_BY_GENERAL');
  });

  it('the fill leaves a covered week without a weekly group, and the turn stays', async () => {
    const from = addDays(thisWeek, 7);
    const groups = (
      await h.sql<{ id: string }>(
        `SELECT id FROM service_groups WHERE congregation_id = $1 AND deleted_at IS NULL ORDER BY name ASC`,
        [tenant],
      )
    ).map((g) => g.id);
    await h.sql(
      `DELETE FROM cleaning_assignments WHERE congregation_id = $1 AND week_start_date = $2`,
      [tenant, covered],
    );
    await h.sql(
      `INSERT INTO cleaning_assignments (congregation_id, week_start_date, slot_type, service_group_id) VALUES ($1, $2, 'thorough', $3)
       ON CONFLICT ON CONSTRAINT uq_cleaning_slot DO UPDATE SET service_group_id = EXCLUDED.service_group_id`,
      [tenant, thisWeek, groupA],
    );
    await h.sql(
      `DELETE FROM cleaning_assignments WHERE congregation_id = $1 AND week_start_date = $2 AND slot_type = 'thorough'`,
      [tenant, from],
    );
    const res = await h
      .as('cgcouser')
      .get(`/cleaning/fill-preview?from=${from}`);
    expect(res.status).toBe(200);
    const w = res.body as {
      weekStartDate: string;
      thorough: { serviceGroupId: string | null };
      general: { eventId: string } | null;
    }[];
    const i = w.findIndex((x) => x.weekStartDate === covered);
    expect(w[i].general?.eventId).toBe(general);
    expect(w[i].thorough.serviceGroupId).toBeNull();
    // The week before and after: consecutive in the turn — none skipped.
    const ia = groups.indexOf(w[i - 1].thorough.serviceGroupId as string);
    expect(w[i + 1].thorough.serviceGroupId).toBe(
      groups[(ia + 1) % groups.length],
    );
    const filled = await h.as('cgcouser').post('/cleaning/fill', {
      items: [
        {
          weekStartDate: covered,
          slotType: 'thorough',
          serviceGroupId: groupB,
        },
      ],
    });
    expect(filled.body).toEqual({ written: 0, skipped: 1 });
  });

  it('the coordinator is told when no general cleaning is set before the Memorial', async () => {
    const kinds = async () =>
      (await h.as('cgcouser').get('/me/pending')).body.items.map(
        (i: { kind: string }) => i.kind,
      );
    expect(await kinds()).not.toContain('cleaning_general_missing');
    await h.sql(`UPDATE special_events SET deleted_at = now() WHERE id = $1`, [
      general,
    ]);
    expect(await kinds()).toContain('cleaning_general_missing');
    await h.sql(`UPDATE special_events SET deleted_at = NULL WHERE id = $1`, [
      general,
    ]);
  });

  it('«Убрано» after the general cleaning: its keepers, from its day', async () => {
    // Not yet its day.
    expect(
      (
        await h
          .as('cgcouser')
          .patch(`/special-events/${general}/cleaning-done`, {
            done: true,
          })
      ).status,
    ).toBe(400);
    await h.sql(`UPDATE special_events SET date = $2 WHERE id = $1`, [
      general,
      today,
    ]);
    expect(
      (
        await h
          .as('cgmemuser')
          .patch(`/special-events/${general}/cleaning-done`, {
            done: true,
          })
      ).status,
    ).toBe(403);
    const ok = await h
      .as('cgcouser')
      .patch(`/special-events/${general}/cleaning-done`, {
        done: true,
        shortage: ' перчатки M ',
      });
    expect(ok.status).toBe(200);
    expect(ok.body.cleaningShortage).toBe('перчатки M');
    expect(ok.body.cleaningDoneAt).toBeTruthy();
  });

  // Review of the cleaning section (6 December 2026): the mark and what ran
  // out are the keepers' (R-12); every reader of the event received them.
  it('«Убрано» and what ran out reach its keepers only', async () => {
    const reader = await h.as('cgmemuser').get(`/special-events/${general}`);
    expect(reader.status).toBe(200);
    expect(reader.body.cleaningDoneAt).toBeNull();
    expect(reader.body.cleaningShortage).toBeNull();
    expect(reader.body.cleaningDoneByUserId).toBeNull();
    const list = await h.as('cgmemuser').get(`/special-events?since=${today}`);
    const inList = list.body.find((e: { id: string }) => e.id === general);
    expect(inList.cleaningShortage).toBeNull();

    const keeper = await h.as('cgcouser').get(`/special-events/${general}`);
    expect(keeper.body.cleaningShortage).toBe('перчатки M');
    expect(keeper.body.cleaningDoneAt).toBeTruthy();
  });

  // Moved to a day not yet come, the mark would say that what has not
  // happened is done: it goes, and the journal says so.
  it('«Убрано» goes when the cleaning moves to a day not yet come', async () => {
    const later = addDays(today, 7);
    const moved = await h
      .as('cgcouser')
      .patch(`/special-events/${general}`, { date: later });
    expect(moved.status).toBe(200);
    const [row] = await h.sql<{
      cleaning_done_at: Date | null;
      cleaning_shortage: string | null;
    }>(
      `SELECT cleaning_done_at, cleaning_shortage FROM special_events WHERE id = $1`,
      [general],
    );
    expect(row).toEqual({ cleaning_done_at: null, cleaning_shortage: null });
    // The journal is sealed; that two entries name «done» — the mark and its
    // removal — is enough.
    const journal = await h.sql<{ n: string }>(
      `SELECT count(*) AS n FROM audit_logs
        WHERE entity_id = $1 AND changed_fields::text LIKE '%done%'`,
      [general],
    );
    expect(Number(journal[0].n)).toBe(2);
  });
});
