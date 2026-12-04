import request from 'supertest';
import { Harness, PASSWORD, startHarness } from './harness';

/**
 * An ended sign-in stays ended (3 December 2026). A spent refresh token may
 * be replayed for a minute — the reply that carried its successor can be
 * lost — but that minute is for a token that was spent, not for one whose
 * sign-in was ended on purpose: signing out, a new password, or «выйти там».
 * Before, all three only stamped `revoked_at`, which the replay minute
 * forgives, and the forgiven refresh began a fresh, unended chain.
 */
describe('an ended sign-in cannot renew itself (real database)', () => {
  let h: Harness;
  let user = '';
  const api = () => request(h.app.getHttpServer());
  const signIn = async () => {
    const res = await api()
      .post('/api/auth/login')
      .send({ login: 'end.brat', password: PASSWORD });
    expect(res.status).toBe(200);
    return res.body.refreshToken as string;
  };
  const renew = (refreshToken: string) =>
    api().post('/api/auth/refresh').send({ refreshToken });

  beforeAll(async () => {
    h = await startHarness();
    user = await h.addUser({ login: 'end.brat', role: 'publisher' });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a spent token is still forgiven within the minute (the lost reply)', async () => {
    const token = await signIn();
    expect((await renew(token)).status).toBe(200);
    expect((await renew(token)).status).toBe(200);
  });

  it('signing out ends it at once', async () => {
    const token = await signIn();
    expect(
      (await api().post('/api/auth/logout').send({ refreshToken: token }))
        .status,
    ).toBeLessThan(300);
    expect((await renew(token)).status).toBe(401);
  });

  it('a new password ends every sign-in at once — a just-spent token too', async () => {
    const token = await signIn();
    const spent = await signIn();
    const next = await renew(spent);
    expect(next.status).toBe(200);
    expect(
      (
        await h
          .as('admin')
          .post(`/users/${user}/reset-password`)
          .send({ password: 'Another-Pass-77q!' })
      ).status,
    ).toBeLessThan(300);
    expect((await renew(token)).status).toBe(401);
    expect((await renew(next.body.refreshToken)).status).toBe(401);
    // The spent one is inside its minute: it must not be forgiven either.
    expect((await renew(spent)).status).toBe(401);
  });
});
