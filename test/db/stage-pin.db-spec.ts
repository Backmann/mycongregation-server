import request from 'supertest';
import { Harness, PASSWORD, startHarness } from './harness';
import { UsersService } from '../../src/users/users.service';

/**
 * The stage screen's menu digits can no longer be run through by a script
 * (3 December 2026). Four digits are 10 000 choices; until now only the
 * global 300 a minute stood in the way, because the limit written on the
 * route was under a name the guard never reads.
 */
describe('stage menu digits: wrong ones are counted per screen (real database)', () => {
  let h: Harness;
  let stageId = '';
  let token = '';
  const unlock = (pin: string) =>
    request(h.app.getHttpServer())
      .post('/api/auth/stage/unlock')
      .set('Authorization', `Bearer ${token}`)
      .send({ pin });

  beforeAll(async () => {
    h = await startHarness();
    const made = await h.as('admin').post('/users', {
      loginName: 'pin.scena',
      password: PASSWORD,
      role: 'stage',
      displayLabel: 'Сцена',
      stagePin: '4321',
    });
    expect(made.status).toBe(201);
    stageId = made.body.id ?? made.body.user?.id;
    const inn = await request(h.app.getHttpServer())
      .post('/api/auth/login')
      .send({ login: 'pin.scena', password: PASSWORD });
    expect(inn.status).toBe(200);
    token = inn.body.accessToken;
  });
  afterAll(async () => {
    await h?.close();
  });

  it('the right digits open; right ones never count', async () => {
    for (let i = 0; i < 8; i++) {
      expect((await unlock('4321')).status).toBe(200);
    }
  });

  it('five wrong in a minute, then a wait — even for the right digits', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await unlock('0000')).status).toBe(403);
    }
    expect((await unlock('4321')).status).toBe(429);
  });

  it('a burst sent at once gets no more than five wrong tries compared', async () => {
    const auth = h.app.get(UsersService);
    (
      auth as unknown as { stagePinWrong: Map<string, number[]> }
    ).stagePinWrong.delete(stageId);
    // One listening server: supertest otherwise opens one per request.
    const srv = h.app.getHttpServer() as import('http').Server;
    if (!srv.listening) {
      await new Promise<void>((done) => srv.listen(0, '127.0.0.1', done));
    }
    const burst = await Promise.all(
      Array.from({ length: 20 }, () => unlock('0000')),
    );
    expect(burst.filter((r) => r.status === 403)).toHaveLength(5);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(15);
  });

  it('twenty wrong in an hour, spread out, also make it wait', async () => {
    const auth = h.app.get(UsersService);
    const wrong = (auth as unknown as { stagePinWrong: Map<string, number[]> })
      .stagePinWrong;
    // Twenty, each more than a minute ago: the minute is clear, the hour not.
    const now = Date.now();
    wrong.set(
      stageId,
      Array.from({ length: 20 }, (_, i) => now - 2 * 60_000 - i * 1000),
    );
    expect((await unlock('4321')).status).toBe(429);
    // Nineteen: the right digits open again.
    wrong.set(stageId, wrong.get(stageId)!.slice(1));
    expect((await unlock('4321')).status).toBe(200);
  });

  it('new digits from an administrator open a locked screen at once', async () => {
    for (let i = 0; i < 5; i++) await unlock('0000');
    expect((await unlock('4321')).status).toBe(429);
    expect(
      (
        await h
          .as('admin')
          .patch(`/users/${stageId}/stage`, { stagePin: '5678' })
      ).status,
    ).toBe(200);
    expect((await unlock('5678')).status).toBe(200);
  });
});
