import { DataSource } from 'typeorm';
import { meetingNow } from '../../src/release-window/release-window';
import { Harness, startHarness } from './harness';

/** No release while a meeting is held: the hours as the database has them. */
describe('the release window (real database)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
    const r = await h.as('admin').post('/meeting-settings', {
      effectiveFrom: '2026-01-05',
      midweekDow: 3,
      midweekTime: '19:00',
      weekendDow: 7,
      weekendTime: '10:00',
      address: 'Musterstraße 1, 59065 Hamm',
      confirmPast: true,
    });
    expect([200, 201]).toContain(r.status);
  });
  afterAll(async () => {
    await h?.close();
  });

  it('is closed on the evening of the meeting, by the congregation’s own clock', async () => {
    const db = h.app.get(DataSource);
    // Wednesday 7 April 2083; Berlin is two hours ahead of UTC then.
    const at = (utc: string) => meetingNow(db, new Date(`2083-04-07T${utc}Z`));
    expect(await at('16:29:00')).toBe(false);
    expect(await at('16:31:00')).toBe(true);
    expect(await at('19:29:00')).toBe(true);
    expect(await at('19:31:00')).toBe(false);
  });
});
