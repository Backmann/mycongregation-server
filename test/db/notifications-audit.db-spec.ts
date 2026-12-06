import { Harness, startHarness } from './harness';

/**
 * The notifications audit of 6 December 2026, on the real database:
 * one's own assignments and one's group's cleaning cannot be switched off
 * (R-37), and an administrator sees how much the congregation was told over
 * 30 days, in counts only (R-42).
 */
describe('notifications after the audit (real database)', () => {
  let h: Harness;
  let cong: string;
  let admin: string;
  let pub: string;

  beforeAll(async () => {
    h = await startHarness();
    pub = await h.addUser({ login: 'napub1', role: 'publisher' });
    cong = (
      await h.sql<{ id: string }>(`SELECT id FROM congregations LIMIT 1`)
    )[0].id;
    admin = (
      await h.sql<{ id: string }>(
        `SELECT id FROM users WHERE login_name = 'dbtest-admin'`,
      )
    )[0].id;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("one's own assignments and cleaning stay on; other switches still work", async () => {
    for (const category of ['assignments', 'cleaning']) {
      const res = await h
        .as('napub1')
        .patch('/me/notification-preferences', { category, enabled: false });
      expect(res.status).toBe(200);
      expect(res.body[category]).toBe(true);
    }
    const off = await h.as('napub1').patch('/me/notification-preferences', {
      category: 'reports',
      enabled: false,
    });
    expect(off.body.reports).toBe(false);

    const rows = await h.sql<{ category: string }>(
      `SELECT category FROM notification_preferences WHERE user_id = $1 ORDER BY 1`,
      [pub],
    );
    expect(rows).toEqual([{ category: 'reports' }]);
  });

  it('counts what was said over 30 days, for an administrator only', async () => {
    const add = (userId: string, kind: string, status: string, daysAgo = 1) =>
      h.sql(
        `INSERT INTO notification_outbox
           (congregation_id, user_id, title, body, kind, status, created_at)
         VALUES ($1, $2, 't', 'b', $3, $4, now() - ($5 || ' days')::interval)`,
        [cong, userId, kind, status, String(daysAgo)],
      );
    // Only what this test puts in is counted: signing in here says «Новый
    // вход» on its own since 6 December 2026 (the founding administrator is
    // signed in twice — by the bootstrap and by his password).
    await h.sql(`DELETE FROM notification_outbox`);
    await add(admin, 'assignment_reminder', 'sent');
    await add(admin, 'assignment_reminder', 'sent');
    await add(admin, 'cleaning_weekly_day', 'sent');
    await add(pub, 'report_reminder', 'no_device');
    // Not counted: a test send, one still waiting for the morning, and one
    // from before the window.
    await add(pub, 'test', 'sent');
    await add(pub, 'assignment_reminder', 'pending');
    await add(pub, 'assignment_reminder', 'sent', 40);

    const res = await h.as('dbtest-admin').get('/notifications/volume');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      days: 30,
      total: 4,
      undelivered: 1,
      people: 2,
      averagePerPerson: 2,
      mostForOne: 3,
    });
    expect(res.body.byCategory).toMatchObject({
      assignments: 2,
      cleaning: 1,
      reports: 1,
      ministry: 0,
    });

    expect((await h.as('napub1').get('/notifications/volume')).status).toBe(
      403,
    );
  });
});
