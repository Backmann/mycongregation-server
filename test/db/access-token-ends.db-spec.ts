import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { Harness, PASSWORD, startHarness } from './harness';

/**
 * An ended sign-in stops its access token at once (6 December 2026). The
 * token lives fifteen minutes and used to keep working that long after its
 * sign-in was ended: a stolen phone thrown out by «Выйти на всех
 * устройствах» kept reading. A renewal must not stop it.
 */
describe('an ended sign-in stops its access token at once (real database)', () => {
  let h: Harness;
  let user = '';
  const api = () => request(h.app.getHttpServer());
  const signIn = async () => {
    const res = await api()
      .post('/api/auth/login')
      .send({ login: 'tok.brat', password: PASSWORD });
    expect(res.status).toBe(200);
    return res.body as { accessToken: string; refreshToken: string };
  };
  const me = (accessToken: string) =>
    api().get('/api/auth/me').set('Authorization', `Bearer ${accessToken}`);

  beforeAll(async () => {
    h = await startHarness();
    user = await h.addUser({ login: 'tok.brat', role: 'publisher' });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a renewal keeps the token of the same sign-in working', async () => {
    const t = await signIn();
    const next = await api()
      .post('/api/auth/refresh')
      .send({ refreshToken: t.refreshToken });
    expect(next.status).toBe(200);
    expect((await me(t.accessToken)).status).toBe(200);
    expect((await me(next.body.accessToken)).status).toBe(200);
  });

  it('signing out', async () => {
    const t = await signIn();
    expect((await me(t.accessToken)).status).toBe(200);
    await api().post('/api/auth/logout').send({ refreshToken: t.refreshToken });
    expect((await me(t.accessToken)).status).toBe(401);
  });

  it('signing out after renewals ends the chain — every token of it', async () => {
    const t = await signIn();
    const r1 = await api()
      .post('/api/auth/refresh')
      .send({ refreshToken: t.refreshToken });
    const r2 = await api()
      .post('/api/auth/refresh')
      .send({ refreshToken: r1.body.refreshToken });
    expect(r2.status).toBe(200);
    await api()
      .post('/api/auth/logout')
      .send({ refreshToken: r2.body.refreshToken });
    for (const a of [t, r1.body, r2.body]) {
      expect((await me(a.accessToken)).status).toBe(401);
    }
  });

  it('«Выйти там» from another device, and only that one', async () => {
    const there = await signIn();
    const here = await signIn();
    const fid = (new JwtService().decode(there.accessToken) as { fid: string })
      .fid;
    const r = await api()
      .delete(`/api/auth/sessions/${fid}`)
      .set('Authorization', `Bearer ${here.accessToken}`);
    expect(r.status).toBeLessThan(300);
    expect((await me(there.accessToken)).status).toBe(401);
    expect((await me(here.accessToken)).status).toBe(200);
  });

  it('«Выйти на всех других устройствах»', async () => {
    const there = await signIn();
    const here = await signIn();
    await api()
      .post('/api/auth/sessions/end-others')
      .set('Authorization', `Bearer ${here.accessToken}`);
    expect((await me(there.accessToken)).status).toBe(401);
    expect((await me(here.accessToken)).status).toBe(200);
  });

  it('«Выйти на всех устройствах» by an administrator', async () => {
    const t = await signIn();
    const r = await h.as('admin').post(`/users/${user}/sessions/end`);
    expect([200, 201]).toContain(r.status);
    expect((await me(t.accessToken)).status).toBe(401);
  });

  it('a token that names no sign-in is not taken', async () => {
    const t = await signIn();
    const p = new JwtService().decode(t.accessToken) as Record<string, unknown>;
    const { fid: _fid, iat: _iat, exp: _exp, ...rest } = p;
    void _fid;
    void _iat;
    void _exp;
    const bare = new JwtService().sign(rest, {
      secret: process.env.JWT_SECRET,
      expiresIn: '15m',
    });
    expect((await me(t.accessToken)).status).toBe(200);
    expect((await me(bare)).status).toBe(401);
  });
  it("a new password of one's own ends every other sign-in, keeps this one", async () => {
    const there = await signIn();
    const here = await signIn();
    const r = await api()
      .patch('/api/auth/me/password')
      .set('Authorization', `Bearer ${here.accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: 'Own-New-Pass-55k!' });
    expect(r.status).toBe(204);
    expect((await me(there.accessToken)).status).toBe(401);
    expect(
      (
        await api()
          .post('/api/auth/refresh')
          .send({ refreshToken: there.refreshToken })
      ).status,
    ).toBe(401);
    expect((await me(here.accessToken)).status).toBe(200);
    expect(
      (
        await api()
          .post('/api/auth/refresh')
          .send({ refreshToken: here.refreshToken })
      ).status,
    ).toBe(200);
    // Back to the old one for the tests after this.
    const back = await api()
      .patch('/api/auth/me/password')
      .set('Authorization', `Bearer ${here.accessToken}`)
      .send({ currentPassword: 'Own-New-Pass-55k!', newPassword: PASSWORD });
    expect(back.status).toBe(204);
  });

  it('a new password set by an administrator', async () => {
    const t = await signIn();
    const r = await h
      .as('admin')
      .post(`/users/${user}/reset-password`)
      .send({ password: 'Another-Pass-77q!' });
    expect(r.status).toBeLessThan(300);
    expect((await me(t.accessToken)).status).toBe(401);
  });
});
