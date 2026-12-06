import request from 'supertest';
import { Harness, PASSWORD, startHarness } from './harness';

/**
 * «Безопасность входа» — release 1 of the users audit (6 December 2026),
 * against a real database:
 *
 * - a departure closes the sign-in always (the box was a way to forget it),
 *   ends its sessions at once, and a restore within 30 days opens it again;
 * - an administrator ends all sign-ins of a person, or sees where he is;
 * - a person ends all his other sign-ins from one device;
 * - a password sign-in is told on the other devices;
 * - making or unmaking an administrator is told to the administrators, the
 *   coordinator of the body of elders and the person, not to the one who did.
 */
describe('sign-in security (real database)', () => {
  let h: Harness;
  const api = () => request(h.app.getHttpServer());
  const signIn = async (login: string) => {
    const res = await api()
      .post('/api/auth/login')
      .send({ login, password: PASSWORD });
    expect(res.status).toBe(200);
    return res.body as { accessToken: string; refreshToken: string };
  };
  const renew = (refreshToken: string) =>
    api().post('/api/auth/refresh').send({ refreshToken });
  const userOf = async (login: string) =>
    (
      await h.sql<{
        id: string;
        is_active: boolean;
        closed: Date | null;
      }>(
        `SELECT id, is_active, closed_on_departure_at AS closed
           FROM users WHERE login_name = $1`,
        [login],
      )
    )[0];
  const outbox = (userId: string, kind: string) =>
    h.sql<{ type: string; key: string }>(
      `SELECT data->>'type' AS type, dedupe_key AS key
         FROM notification_outbox WHERE user_id = $1 AND kind = $2`,
      [userId, kind],
    );
  let adminId = '';
  const elderCard = (lastName: string) =>
    h.addPublisher({
      firstName: 'Старейшина',
      lastName,
      appointment: 'elder',
      baptismDate: '1995-01-01',
    });
  /** An elder's sign-in, raised to administrator by the owner. */
  const addAdmin = async (login: string) => {
    const id = await h.addUser({
      login,
      role: 'elder',
      publisherId: await elderCard(login),
    });
    const r = await h.as('admin').patch(`/users/${id}/role`, { role: 'admin' });
    expect(r.status).toBe(200);
    return id;
  };

  beforeAll(async () => {
    h = await startHarness();
    adminId = (await userOf('dbtest-admin')).id;
  });
  afterAll(async () => {
    await h?.close();
  });

  describe('a departure closes the sign-in', () => {
    it('always, with no box, and ends every session at once', async () => {
      const card = await h.addPublisher({ firstName: 'Лео', lastName: 'Ухо' });
      const id = await h.addUser({
        login: 'sec.leaver',
        role: 'publisher',
        publisherId: card,
      });
      const { refreshToken } = await signIn('sec.leaver');

      const r = await h
        .as('admin')
        .post(`/publishers/${card}/remove`, { reason: 'moved' });
      expect([200, 201]).toContain(r.status);

      const u = await userOf('sec.leaver');
      expect(u.is_active).toBe(false);
      expect(u.closed).not.toBeNull();
      const open = await h.sql(
        `SELECT 1 FROM refresh_sessions
          WHERE user_id = $1 AND (revoked_at IS NULL OR expires_at > now())`,
        [id],
      );
      expect(open).toHaveLength(0);
      expect((await renew(refreshToken)).status).toBe(401);
      const login = await api()
        .post('/api/auth/login')
        .send({ login: 'sec.leaver', password: PASSWORD });
      expect(login.status).toBe(401);
    });

    it('a restore within 30 days opens it again', async () => {
      const card = await h.addPublisher({
        firstName: 'Ина',
        lastName: 'Возврат',
      });
      await h.addUser({
        login: 'sec.back',
        role: 'publisher',
        publisherId: card,
      });
      await h
        .as('admin')
        .post(`/publishers/${card}/remove`, { reason: 'other' });
      expect((await userOf('sec.back')).is_active).toBe(false);

      const r = await h.as('admin').post(`/publishers/${card}/restore`);
      expect([200, 201]).toContain(r.status);
      const u = await userOf('sec.back');
      expect(u.is_active).toBe(true);
      expect(u.closed).toBeNull();
      await signIn('sec.back');
    });

    it('a restore after 30 days leaves it closed', async () => {
      const card = await h.addPublisher({
        firstName: 'Ола',
        lastName: 'Поздно',
      });
      await h.addUser({
        login: 'sec.late',
        role: 'publisher',
        publisherId: card,
      });
      await h
        .as('admin')
        .post(`/publishers/${card}/remove`, { reason: 'other' });
      await h.sql(
        `UPDATE users SET closed_on_departure_at = now() - interval '31 days'
          WHERE login_name = 'sec.late'`,
      );
      await h.as('admin').post(`/publishers/${card}/restore`);
      expect((await userOf('sec.late')).is_active).toBe(false);
    });

    it('a sign-in closed by an administrator before stays closed after a restore', async () => {
      const card = await h.addPublisher({
        firstName: 'Ян',
        lastName: 'Закрыт',
      });
      const id = await h.addUser({
        login: 'sec.shut',
        role: 'publisher',
        publisherId: card,
      });
      expect(
        (await h.as('admin').patch(`/users/${id}/deactivate`)).status,
      ).toBe(200);
      await h
        .as('admin')
        .post(`/publishers/${card}/remove`, { reason: 'other' });
      await h.as('admin').post(`/publishers/${card}/restore`);
      const u = await userOf('sec.shut');
      expect(u.is_active).toBe(false);
      expect(u.closed).toBeNull();
    });

    it('activating by hand clears the mark: a later restore does not touch it', async () => {
      const card = await h.addPublisher({ firstName: 'Эд', lastName: 'Рука' });
      const id = await h.addUser({
        login: 'sec.hand',
        role: 'publisher',
        publisherId: card,
      });
      await h
        .as('admin')
        .post(`/publishers/${card}/remove`, { reason: 'other' });
      expect((await h.as('admin').patch(`/users/${id}/activate`)).status).toBe(
        200,
      );
      expect((await userOf('sec.hand')).closed).toBeNull();
    });

    it('an administrator’s own card leaves with his sign-in open', async () => {
      const card = await h.addPublisher({ firstName: 'Ов', lastName: 'Нер' });
      const link = await h
        .as('admin')
        .patch(`/users/${adminId}/publisher`, { publisherId: card });
      expect(link.status).toBe(200);
      const r = await h
        .as('admin')
        .post(`/publishers/${card}/remove`, { reason: 'other' });
      expect([200, 201]).toContain(r.status);
      expect((await userOf('dbtest-admin')).is_active).toBe(true);
      expect((await h.as('admin').get('/auth/me')).status).toBe(200);
    });
  });

  describe('an administrator ends all sign-ins of a person', () => {
    let id = '';
    beforeAll(async () => {
      id = await h.addUser({ login: 'sec.lost', role: 'publisher' });
    });

    it('sees where he is signed in', async () => {
      await signIn('sec.lost');
      const r = await h.as('admin').get(`/users/${id}/sessions`);
      expect(r.status).toBe(200);
      expect(r.body.length).toBeGreaterThanOrEqual(1);
    });

    it('ends them, keeps the password, journals it and tells him', async () => {
      const { refreshToken } = await signIn('sec.lost');
      const before = await h.sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_logs WHERE entity_id = $1`,
        [id],
      );
      const r = await h.as('admin').post(`/users/${id}/sessions/end`);
      expect([200, 201]).toContain(r.status);
      expect(r.body.ended).toBeGreaterThanOrEqual(1);
      expect((await renew(refreshToken)).status).toBe(401);
      await signIn('sec.lost'); // the password is the same
      const after = await h.sql<{ n: number; actor: string }>(
        `SELECT count(*)::int AS n, max(actor_user_id::text) AS actor
           FROM audit_logs WHERE entity_id = $1`,
        [id],
      );
      expect(after[0].n).toBe(before[0].n + 1);
      expect(after[0].actor).toBe(adminId);
      const told = await outbox(id, 'sign_in');
      expect(told.some((t) => t.key.startsWith('signed-out-all:'))).toBe(true);
    });

    it('not for his own account', async () => {
      const r = await h.as('admin').post(`/users/${adminId}/sessions/end`);
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('SESSIONS_OWN');
      expect((await h.as('admin').get('/auth/me')).status).toBe(200);
    });

    it('not for the owner', async () => {
      await addAdmin('sec.admin2');
      await h.sql(
        `UPDATE users SET is_owner = true WHERE login_name = 'dbtest-admin'`,
      );
      const r = await h.as('sec.admin2').post(`/users/${adminId}/sessions/end`);
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('OWNER_PROTECTED');
    });

    it('not for somebody who is not an administrator', async () => {
      await h.addUser({ login: 'sec.plain', role: 'publisher' });
      const r = await h.as('sec.plain').post(`/users/${id}/sessions/end`);
      expect(r.status).toBe(403);
      expect(
        (await h.as('sec.plain').get(`/users/${id}/sessions`)).status,
      ).toBe(403);
    });
  });

  it('a person ends his other sign-ins and keeps this one', async () => {
    await h.addUser({ login: 'sec.two', role: 'publisher' });
    const there = await signIn('sec.two');
    const here = await signIn('sec.two');
    const r = await api()
      .post('/api/auth/sessions/end-others')
      .set('Authorization', `Bearer ${here.accessToken}`);
    expect([200, 201]).toContain(r.status);
    expect(r.body.ended).toBe(1);
    expect((await renew(there.refreshToken)).status).toBe(401);
    expect((await renew(here.refreshToken)).status).toBe(200);
  });

  it('ends every other sign-in, beyond the twelve the list shows', async () => {
    await h.addUser({ login: 'sec.many', role: 'publisher' });
    const all: { accessToken: string; refreshToken: string }[] = [];
    for (let i = 0; i < 14; i++) all.push(await signIn('sec.many'));
    const here = all[all.length - 1];
    const r = await api()
      .post('/api/auth/sessions/end-others')
      .set('Authorization', `Bearer ${here.accessToken}`);
    expect(r.body.ended).toBe(13);
    const alive = await h.sql<{ n: number }>(
      `SELECT count(DISTINCT family_id)::int AS n FROM refresh_sessions s
         JOIN users u ON u.id = s.user_id
        WHERE u.login_name = 'sec.many'
          AND s.revoked_at IS NULL AND s.expires_at > now()`,
    );
    expect(alive[0].n).toBe(1);
    expect((await renew(here.refreshToken)).status).toBe(200);
  });

  it('a password sign-in is told on the other devices, and only then', async () => {
    const id = await h.addUser({ login: 'sec.new', role: 'publisher' });
    await signIn('sec.new');
    expect(await outbox(id, 'sign_in')).toHaveLength(0);
    await signIn('sec.new');
    const told = await outbox(id, 'sign_in');
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ type: 'sign_in_new' });
    expect(told[0].key).toMatch(/^sign-in-pw:/);
  });

  it('an app that names no build is listed as old, a browser is not', async () => {
    const app = await h.addUser({ login: 'sec.oldapp', role: 'publisher' });
    const web = await h.addUser({ login: 'sec.web', role: 'publisher' });
    await h.sql(
      `UPDATE users SET client_platform = 'android', client_kind = 'app',
              client_app_version = NULL, client_seen_at = now() WHERE id = $1`,
      [app],
    );
    await h.sql(
      `UPDATE users SET client_platform = 'windows', client_kind = 'browser',
              client_app_version = NULL, client_seen_at = now() WHERE id = $1`,
      [web],
    );
    const r = await h.as('admin').get('/users');
    expect(r.status).toBe(200);
    const list = (r.body.items ?? r.body) as {
      id: string;
      lastClient: { outdated: boolean | null } | null;
    }[];
    expect(list.find((u) => u.id === app)?.lastClient?.outdated).toBe(true);
    expect(list.find((u) => u.id === web)?.lastClient?.outdated).not.toBe(true);
  });

  describe('making or unmaking an administrator is told', () => {
    let coordinator = '';
    beforeAll(async () => {
      coordinator = await h.addUser({
        login: 'sec.coord',
        role: 'elder',
        publisherId: await elderCard('Координатор'),
      });
      const r = await h.as('admin').post('/responsibilities', {
        type: 'body_coordinator',
        userId: coordinator,
      });
      expect([200, 201]).toContain(r.status);
    });
    const told = async (userId: string) =>
      (await outbox(userId, 'security_admin')).filter(
        (t) => t.type === 'admin_changed',
      ).length;

    it('a new administrator account', async () => {
      const r = await h.as('admin').post('/users', {
        loginName: 'sec.newadmin',
        password: PASSWORD,
        role: 'admin',
        publisherId: await elderCard('Новый'),
      });
      expect(r.status).toBe(201);
      const target = (await userOf('sec.newadmin')).id;
      expect(await told(target)).toBe(1);
      expect(await told(coordinator)).toBeGreaterThanOrEqual(1);
      expect(await told(adminId)).toBe(0); // he did it
    });

    it('a role raised and lowered', async () => {
      const target = await h.addUser({
        login: 'sec.raised',
        role: 'elder',
        publisherId: await elderCard('Поднятый'),
      });
      const actor = (await userOf('sec.newadmin')).id;
      const coordBefore = await told(coordinator);
      const ownerBefore = await told(adminId);
      const actorBefore = await told(actor);

      const up = await h
        .as('sec.newadmin')
        .patch(`/users/${target}/role`, { role: 'admin' });
      expect(up.status).toBe(200);
      expect(await told(target)).toBe(1);
      expect(await told(coordinator)).toBe(coordBefore + 1);
      expect(await told(adminId)).toBe(ownerBefore + 1);
      expect(await told(actor)).toBe(actorBefore);
      // An administrator's tap opens the list of sign-ins; the coordinator,
      // who is not one, is not sent to a screen that would turn him away.
      const lists = await h.sql<{ user_id: string; list: string | null }>(
        `SELECT user_id, data->>'list' AS list FROM notification_outbox
          WHERE kind = 'security_admin' AND dedupe_key LIKE $1`,
        [`admin-role:${target}:on:%`],
      );
      expect(lists.find((r) => r.user_id === adminId)?.list).toBe('1');
      expect(lists.find((r) => r.user_id === coordinator)?.list).toBeNull();

      const down = await h
        .as('sec.newadmin')
        .patch(`/users/${target}/role`, { role: 'elder' });
      expect(down.status).toBe(200);
      expect(await told(target)).toBe(2);
      expect(await told(coordinator)).toBe(coordBefore + 2);
    });

    it('an administrator who leaves is told as one gone, and as one back on a restore', async () => {
      const card = await elderCard('Уходящий');
      const target = await h.addUser({
        login: 'sec.goneadmin',
        role: 'elder',
        publisherId: card,
      });
      expect(
        (await h.as('admin').patch(`/users/${target}/role`, { role: 'admin' }))
          .status,
      ).toBe(200);
      const before = await told(coordinator);
      const r = await h.as('admin').post(`/publishers/${card}/remove`, {
        reason: 'moved',
        date: '2026-12-01',
        note: 'Город',
      });
      expect([200, 201]).toContain(r.status);
      expect((await userOf('sec.goneadmin')).is_active).toBe(false);
      expect(await told(coordinator)).toBe(before + 1);
      const back = await h.as('admin').post(`/publishers/${card}/restore`);
      expect([200, 201]).toContain(back.status);
      expect((await userOf('sec.goneadmin')).is_active).toBe(true);
      expect(await told(coordinator)).toBe(before + 2);
    });

    it('a closed sign-in is not told', async () => {
      // sec.admin2 is an administrator: told of every change while open.
      const closed = (await userOf('sec.admin2')).id;
      expect(
        (await h.as('admin').patch(`/users/${closed}/deactivate`)).status,
      ).toBe(200);
      const before = await told(closed);
      const target = await h.addUser({
        login: 'sec.another',
        role: 'elder',
        publisherId: await elderCard('Другой'),
      });
      const r = await h
        .as('admin')
        .patch(`/users/${target}/role`, { role: 'admin' });
      expect(r.status).toBe(200);
      expect(await told(target)).toBe(1);
      expect(await told(closed)).toBe(before);

      // Nor the person himself, raised while his sign-in is closed: a phone
      // still holding it should not learn who rules now.
      const shut = await h.addUser({
        login: 'sec.shutelder',
        role: 'elder',
        publisherId: await elderCard('Закрытый'),
      });
      await h.as('admin').patch(`/users/${shut}/deactivate`);
      const raised = await h
        .as('admin')
        .patch(`/users/${shut}/role`, { role: 'admin' });
      expect(raised.status).toBe(200);
      expect(await told(shut)).toBe(0);
    });

    it('a change that does not cross the line says nothing', async () => {
      const target = await h.addUser({ login: 'sec.ms', role: 'publisher' });
      const r = await h
        .as('admin')
        .patch(`/users/${target}/role`, { role: 'elder' });
      expect(r.status).toBe(200);
      expect(await told(target)).toBe(0);
    });
  });
});
