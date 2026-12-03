import request from 'supertest';
import { Harness, PASSWORD, startHarness } from './harness';
import { UsersService } from '../../src/users/users.service';
import { MailService } from '../../src/mail/mail.service';

/**
 * «Войти на другом устройстве» (3 December 2026), on the real database: a
 * code made where one is signed in lets one in elsewhere, once, for ten
 * minutes; it is checked before it is spent; typing is forgiven (case,
 * spaces, a dash, a Russian keyboard); a new code ends the old one; an
 * administrator can make one for somebody; a sign-in can be ended from
 * another device; five wrong codes make an address wait.
 */
describe('sign-in on another device by code (real database)', () => {
  let h: Harness;
  let cong = '';
  let user = '';

  const ANDROID_APP = 'platform=android; kind=app; os=14; app=1.1.0';
  const make = async (who = 'kod.brat') => {
    const res = await h.as(who).post('/auth/sign-in-codes');
    expect(res.status).toBe(201);
    return res.body as { id: string; code: string; expiresAt: string };
  };
  const check = (code: string) => h.as(null).post('/auth/code/check', { code });
  const redeem = (code: string, client = ANDROID_APP) =>
    h.as(null).post('/auth/code/redeem', { code }).set('x-client', client);
  const status = async (id: string, who = 'kod.brat') =>
    (await h.as(who).get(`/auth/sign-in-codes/${id}`)).body as {
      state: string;
      usedPlatform: string | null;
      usedKind: string | null;
    };
  /** The same code as a person on a Russian keyboard might type it. */
  const sloppy = (code: string) =>
    code
      .toLowerCase()
      .replace(/a/g, 'а')
      .replace(/k/g, 'к')
      .replace(/m/g, 'м')
      .replace(/x/g, 'х')
      .replace(/-/g, ' ');

  beforeAll(async () => {
    h = await startHarness();
    [{ congregation_id: cong }] = await h.sql<{ congregation_id: string }>(
      `SELECT congregation_id FROM users LIMIT 1`,
    );
    const card = await h.addPublisher({ firstName: 'Код', lastName: 'Брат' });
    user = await h.addUser({
      login: 'kod.brat',
      role: 'publisher',
      publisherId: card,
    });
    await h.addUser({ login: 'kod.other', role: 'publisher' });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('checked first and not spent; spent once where chosen; the showing device learns where', async () => {
    const { id, code } = await make();
    expect((await check(code)).status).toBe(200);
    expect((await check(code)).status).toBe(200);
    expect((await status(id)).state).toBe('waiting');

    const inn = await redeem(code);
    expect(inn.status).toBe(200);
    expect(inn.body.accessToken).toEqual(expect.any(String));
    expect(inn.body.refreshToken).toEqual(expect.any(String));
    // The new device is in: its token opens the account.
    const me = await request(h.app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${inn.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.id ?? me.body.user?.id).toBe(user);

    expect(await status(id)).toMatchObject({
      state: 'used',
      usedPlatform: 'android',
      usedKind: 'app',
    });
    const again = await redeem(code);
    expect([again.status, again.body.code]).toEqual([400, 'SIGN_IN_CODE_OLD']);
    // The person is told, in the words of his language.
    const [told] = await h.sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM notification_outbox WHERE kind = 'sign_in' AND user_id = $1`,
      [user],
    );
    expect(Number(told.n)).toBeGreaterThan(0);
  });

  it('two devices typing the same code at once: only one gets in', async () => {
    for (let round = 0; round < 3; round++) {
      const { code } = await make();
      const both = await Promise.all([
        redeem(code),
        redeem(code),
        redeem(code),
      ]);
      expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    }
  });

  it('typing is forgiven: small letters, a space for the dash, a Russian keyboard', async () => {
    const { code } = await make();
    expect((await check(sloppy(code))).status).toBe(200);
    expect((await redeem(` ${sloppy(code)} `)).status).toBe(200);
  });

  it('a new code ends the one before it; a called-off or outlived code lets nobody in', async () => {
    const first = await make();
    const second = await make();
    expect((await check(first.code)).status).toBe(400);
    expect((await status(first.id)).state).toBe('cancelled');

    expect(
      (await h.as('kod.brat').delete(`/auth/sign-in-codes/${second.id}`))
        .status,
    ).toBe(200);
    expect((await check(second.code)).status).toBe(400);

    const third = await make();
    await h.sql(
      `UPDATE sign_in_codes SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [third.id],
    );
    expect((await redeem(third.code)).status).toBe(400);
    expect((await status(third.id)).state).toBe('expired');
    // Somebody else's code is not his to look at.
    expect(
      (await h.as('kod.other').get(`/auth/sign-in-codes/${third.id}`)).status,
    ).toBe(404);
  });

  it('a switched-off sign-in is not let in by a code made before', async () => {
    const { code } = await make();
    await h.sql(`UPDATE users SET is_active = false WHERE id = $1`, [user]);
    expect((await redeem(code)).status).toBe(400);
    await h.sql(`UPDATE users SET is_active = true WHERE id = $1`, [user]);
  });

  it('an administrator makes one for somebody, journalled; nobody else may', async () => {
    expect(
      (await h.as('kod.other').post(`/users/${user}/sign-in-code`)).status,
    ).toBe(403);
    const made = await h.as('admin').post(`/users/${user}/sign-in-code`);
    expect(made.status).toBe(201);
    const left = new Date(made.body.expiresAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(25 * 60 * 1000);
    const [line] = await h.sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit_logs
        WHERE entity_type = 'user' AND entity_id = $1 AND action = 'UPDATE'
          AND congregation_id = $2`,
      [user, cong],
    );
    expect(Number(line.n)).toBeGreaterThan(0);
    expect(
      (await redeem(made.body.code, 'platform=windows; kind=browser')).status,
    ).toBe(200);
  });

  it('the person is written to, on the congregation’s clock, when an administrator makes him a code', async () => {
    await h.sql(
      `UPDATE users SET email = 'kod.brat@example.invalid' WHERE id = $1`,
      [user],
    );
    const mail = h.app.get(MailService);
    const spy = jest
      .spyOn(mail, 'sendSignInCodeByAdmin')
      .mockResolvedValue(undefined);
    const made = await h.as('admin').post(`/users/${user}/sign-in-code`);
    expect(made.status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(1);
    const [to, , until] = spy.mock.calls[0];
    expect(to).toBe('kod.brat@example.invalid');
    const [{ tz }] = await h.sql<{ tz: string | null }>(
      `SELECT timezone AS tz FROM congregations WHERE id = $1`,
      [cong],
    );
    expect(until).toBe(
      new Date(made.body.expiresAt).toLocaleTimeString('de-DE', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: tz ?? 'Europe/Berlin',
      }),
    );
    // No address: no letter, and the code is still made.
    spy.mockClear();
    await h.sql(`UPDATE users SET email = NULL WHERE id = $1`, [user]);
    expect(
      (await h.as('admin').post(`/users/${user}/sign-in-code`)).status,
    ).toBe(201);
    expect(spy).not.toHaveBeenCalled();
    // An administrator making one for himself through the same door: no
    // letter to himself.
    const [{ id: adminId }] = await h.sql<{ id: string }>(
      `SELECT id FROM users WHERE login_name = 'dbtest-admin'`,
    );
    await h.sql(
      `UPDATE users SET email = 'admin@example.invalid' WHERE id = $1`,
      [adminId],
    );
    expect(
      (await h.as('admin').post(`/users/${adminId}/sign-in-code`)).status,
    ).toBe(201);
    expect(spy).not.toHaveBeenCalled();
    // A letter that fails does not fail the code.
    spy.mockRejectedValueOnce(new Error('smtp down'));
    await h.sql(
      `UPDATE users SET email = 'kod.brat@example.invalid' WHERE id = $1`,
      [user],
    );
    expect(
      (await h.as('admin').post(`/users/${user}/sign-in-code`)).status,
    ).toBe(201);
    spy.mockRestore();
    await h.sql(`UPDATE users SET email = NULL WHERE id IN ($1, $2)`, [
      user,
      adminId,
    ]);
  });

  it('the owner’s account is not another administrator’s to open', async () => {
    await h.sql(
      `UPDATE users SET is_owner = true WHERE login_name = 'dbtest-admin'`,
    );
    const [{ id: owner }] = await h.sql<{ id: string }>(
      `SELECT id FROM users WHERE login_name = 'dbtest-admin'`,
    );
    await h.addUser({ login: 'kod.admin2', role: 'elder' });
    await h.sql(
      `UPDATE users SET role = 'admin' WHERE login_name = 'kod.admin2'`,
    );
    const refused = await h
      .as('kod.admin2')
      .post(`/users/${owner}/sign-in-code`);
    expect([refused.status, refused.body.code]).toEqual([
      403,
      'OWNER_PROTECTED',
    ]);
    // The owner himself may.
    expect(
      (await h.as('admin').post(`/users/${owner}/sign-in-code`)).status,
    ).toBe(201);
    // Somebody of another congregation is not found at all.
    expect(
      (
        await h
          .as('admin')
          .post('/users/00000000-0000-4000-8000-000000000001/sign-in-code')
      ).status,
    ).toBe(404);
  });

  it('a sign-in is ended from another device; only one’s own', async () => {
    const { id, code } = await make();
    const inn = await redeem(code, 'platform=windows; kind=browser');
    expect(inn.status).toBe(200);
    // The showing device is told which sign-in its code made.
    const made = (await h.as('kod.brat').get(`/auth/sign-in-codes/${id}`))
      .body as { sessionId: string | null };
    const places = (await h.as('kod.brat').get('/auth/sessions')).body as {
      id: string;
      platform: string;
      kind: string;
    }[];
    const windows = places.find(
      (p) => p.platform === 'windows' && p.kind === 'browser',
    );
    expect(windows).toBeDefined();
    expect(made.sessionId).toBe(windows!.id);
    expect(
      (await h.as('kod.other').delete(`/auth/sessions/${windows!.id}`)).status,
    ).toBe(404);
    expect(
      (await h.as('kod.brat').delete(`/auth/sessions/${windows!.id}`)).status,
    ).toBe(200);
    // That device cannot renew its sign-in any more.
    const renewed = await request(h.app.getHttpServer())
      .post('/api/auth/refresh')
      .send({ refreshToken: inn.body.refreshToken });
    expect(renewed.status).toBe(401);
  });

  describe('an ended sign-in takes its codes with it (review, 3 December 2026)', () => {
    const api = () => request(h.app.getHttpServer());
    /** A device signed in with the password: its own tokens and chain. */
    const device = async (login: string) => {
      const res = await api()
        .post('/api/auth/login')
        .send({ login, password: PASSWORD });
      expect(res.status).toBe(200);
      const access = res.body.accessToken as string;
      const places = (
        await api()
          .get('/api/auth/sessions')
          .set('Authorization', `Bearer ${access}`)
      ).body as { id: string; current: boolean }[];
      return {
        access,
        refresh: res.body.refreshToken as string,
        family: places.find((p) => p.current)!.id,
        makeCode: () =>
          api()
            .post('/api/auth/sign-in-codes')
            .set('Authorization', `Bearer ${access}`),
      };
    };

    beforeAll(async () => {
      await h.addUser({ login: 'kod.sestra', role: 'publisher' });
      await h.addUser({ login: 'kod.reset', role: 'publisher' });
    });

    it('a phone thrown out cannot make itself a code, nor end the others', async () => {
      const phone = await device('kod.sestra');
      const laptop = await device('kod.sestra');
      expect(
        (
          await api()
            .delete(`/api/auth/sessions/${phone.family}`)
            .set('Authorization', `Bearer ${laptop.access}`)
        ).status,
      ).toBe(200);
      // Its access token has minutes left, and they buy nothing.
      expect((await phone.makeCode()).status).toBe(401);
      expect(
        (
          await api()
            .delete(`/api/auth/sessions/${laptop.family}`)
            .set('Authorization', `Bearer ${phone.access}`)
        ).status,
      ).toBe(401);
    });

    it('a code made on a device ends when that device is signed out there', async () => {
      const phone = await device('kod.sestra');
      const laptop = await device('kod.sestra');
      const made = await phone.makeCode();
      expect(made.status).toBe(201);
      await api()
        .delete(`/api/auth/sessions/${phone.family}`)
        .set('Authorization', `Bearer ${laptop.access}`);
      const late = await check(made.body.code);
      expect([late.status, late.body.code]).toEqual([400, 'SIGN_IN_CODE_OLD']);
    });

    it('signing out on a device ends the codes it made', async () => {
      const phone = await device('kod.sestra');
      const made = await phone.makeCode();
      await api()
        .post('/api/auth/logout')
        .send({ refreshToken: phone.refresh });
      expect((await check(made.body.code)).body.code).toBe('SIGN_IN_CODE_OLD');
    });

    it('a code an administrator made for somebody outlives the administrator signing out', async () => {
      const [{ id }] = await h.sql<{ id: string }>(
        `SELECT id FROM users WHERE login_name = 'kod.sestra'`,
      );
      const desk = await device('dbtest-admin');
      const made = await api()
        .post(`/api/users/${id}/sign-in-code`)
        .set('Authorization', `Bearer ${desk.access}`);
      expect(made.status).toBe(201);
      await api().post('/api/auth/logout').send({ refreshToken: desk.refresh });
      expect((await check(made.body.code)).status).toBe(200);
    });

    it('a new password ends every code the person had', async () => {
      const [{ id }] = await h.sql<{ id: string }>(
        `SELECT id FROM users WHERE login_name = 'kod.reset'`,
      );
      const phone = await device('kod.reset');
      const made = await phone.makeCode();
      expect(made.status).toBe(201);
      expect(
        (
          await h
            .as('admin')
            .post(`/users/${id}/reset-password`)
            .send({ password: 'Another-Pass-77q!' })
        ).status,
      ).toBeLessThan(300);
      expect((await check(made.body.code)).body.code).toBe('SIGN_IN_CODE_OLD');
    });

    it('codes older than a day are forgotten at night', async () => {
      const phone = await device('kod.sestra');
      const made = await phone.makeCode();
      await h.sql(
        `UPDATE sign_in_codes SET created_at = now() - interval '2 days' WHERE id = $1`,
        [made.body.id],
      );
      const users = h.app.get(UsersService);
      await users.forgetDeadSessions();
      const [left] = await h.sql<{ n: string }>(
        `SELECT count(*)::text AS n FROM sign_in_codes WHERE id = $1`,
        [made.body.id],
      );
      expect(left.n).toBe('0');
    });
  });

  it('twenty codes that never existed from one address, then a wait — even for a right one; a burst does not slip past', async () => {
    // Everything above — used, called-off and outlived codes — was typed from
    // this same address and did not count: those are people, not guessing.
    const { code } = await make();
    const none = await check('ZZZZ-ZZZZ');
    expect([none.status, none.body.code]).toEqual([
      400,
      'SIGN_IN_CODE_INVALID',
    ]);
    // Sent all at once: the place is taken before the database is asked,
    // so exactly the nineteen left are refused as wrong and the rest wait.
    // One listening server for the burst: supertest otherwise opens and
    // closes one per request, and parallel ones reset each other.
    const srv = h.app.getHttpServer() as import('http').Server;
    if (!srv.listening) {
      await new Promise<void>((done) => srv.listen(0, '127.0.0.1', done));
    }
    const burst: request.Response[] = [];
    for (let round = 0; round < 5; round++) {
      burst.push(
        ...(await Promise.all(
          Array.from({ length: 5 }, () => check('ZZZZ-ZZZZ')),
        )),
      );
    }
    expect(burst.filter((r) => r.status === 400)).toHaveLength(19);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(6);
    const blocked = await check(code);
    expect([blocked.status, blocked.body.code]).toEqual([
      429,
      'SIGN_IN_CODE_WAIT',
    ]);
  });
});
