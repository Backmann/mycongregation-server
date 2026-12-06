import { todayIn } from '../../src/common/congregation-clock';
import { Harness, startHarness } from './harness';

/**
 * The people side of the 23 October 2026 sync audit, against a real database.
 * Each case is the sequence that was reproduced on the stand that day.
 */
describe('people: departure, sign-in, pioneer spells (real database)', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  describe('a departed elder', () => {
    let cardId: string;
    let userId: string;

    beforeAll(async () => {
      cardId = await h.addPublisher({
        firstName: 'Андреас',
        lastName: 'Келлер',
        appointment: 'elder',
        baptismDate: '2001-05-12',
      });
      userId = await h.addUser({
        login: 'keller',
        role: 'elder',
        publisherId: cardId,
      });
      for (const type of ['secretary', 'service_overseer']) {
        const r = await h
          .as('admin')
          .post('/responsibilities', { type, userId });
        expect([200, 201]).toContain(r.status);
      }
      // He is signed in on a device before he leaves.
      const me = await h.as('keller').get('/auth/me');
      expect(me.status).toBe(200);
    });

    it('the window is told what leaves with him', async () => {
      const r = await h.as('admin').get(`/publishers/${cardId}/removal-impact`);
      expect(r.status).toBe(200);
      expect(r.body.account).toMatchObject({
        active: true,
        role: 'elder',
        closable: true,
      });
      expect([...r.body.responsibilities].sort()).toEqual([
        'secretary',
        'service_overseer',
      ]);
    });

    it('loses his responsibilities and his sign-in — all at once', async () => {
      const r = await h.as('admin').post(`/publishers/${cardId}/remove`, {
        reason: 'moved',
        closeAccount: true,
      });
      expect([200, 201]).toContain(r.status);

      const [card] = await h.sql<{ gone: boolean }>(
        `SELECT deleted_at IS NOT NULL AS gone FROM publishers WHERE id = $1`,
        [cardId],
      );
      expect(card.gone).toBe(true);
      const held = await h.sql(
        `SELECT 1 FROM responsibilities WHERE user_id = $1`,
        [userId],
      );
      expect(held).toHaveLength(0);
      const [user] = await h.sql<{ is_active: boolean }>(
        `SELECT is_active FROM users WHERE id = $1`,
        [userId],
      );
      expect(user.is_active).toBe(false);
      // Ended, not deleted: «Где вы вошли» and the journal keep the rows
      // (users audit, 6 December 2026); none of them can renew.
      const sessions = await h.sql(
        `SELECT 1 FROM refresh_sessions
          WHERE user_id = $1 AND (revoked_at IS NULL OR expires_at > now())`,
        [userId],
      );
      expect(sessions).toHaveLength(0);
    });

    it('can no longer sign in', async () => {
      const res = await h.as(null).post('/auth/login', {
        login: 'keller',
        password: 'Db-Test-Pass-9xQ!',
      });
      expect(res.status).toBe(401);
    });

    it('his sign-in can be moved to another card without a server error, and takes that card’s role', async () => {
      const other = await h.addPublisher({
        firstName: 'Андреас',
        lastName: 'Келлер-2',
      });
      const r = await h
        .as('admin')
        .patch(`/users/${userId}/publisher`, { publisherId: other });
      expect(r.status).toBe(200);
      const [user] = await h.sql<{ role: string }>(
        `SELECT role FROM users WHERE id = $1`,
        [userId],
      );
      expect(user.role).toBe('publisher');
      const [old] = await h.sql<{ user_id: string | null }>(
        `SELECT user_id FROM publishers WHERE id = $1`,
        [cardId],
      );
      expect(old.user_id).toBeNull();
    });
  });

  // Until 6 December 2026 the sign-in stayed open unless a box was ticked,
  // and a departed card could still read the congregation's data (users
  // audit, Д1). The box is gone; an older app still sends it, unticked.
  it('a departure closes the sign-in even when an older app sends the box unticked', async () => {
    const card = await h.addPublisher({
      firstName: 'Марк',
      lastName: 'Фогт',
      appointment: 'ministerial_servant',
      baptismDate: '2010-03-01',
    });
    const userId = await h.addUser({
      login: 'fogt',
      role: 'ministerial_servant',
      publisherId: card,
    });
    await h
      .as('admin')
      .post('/responsibilities', { type: 'attendant_overseer', userId });
    const r = await h.as('admin').post(`/publishers/${card}/remove`, {
      reason: 'other',
      closeAccount: false,
    });
    expect([200, 201]).toContain(r.status);
    const [user] = await h.sql<{ is_active: boolean }>(
      `SELECT is_active FROM users WHERE id = $1`,
      [userId],
    );
    expect(user.is_active).toBe(false);
    expect(
      await h.sql(`SELECT 1 FROM responsibilities WHERE user_id = $1`, [
        userId,
      ]),
    ).toHaveLength(0);
  });

  describe('pioneer spells follow the card', () => {
    it('a card made as a regular pioneer has its spell at once', async () => {
      const id = await h.addPublisher({
        firstName: 'Тест',
        lastName: 'Пионеров',
        baptismDate: '2015-01-01',
        pioneerType: 'regular',
        pioneerSince: '2025-09-01',
      });
      const spells = await h.sql<{
        pioneer_type: string;
        start_month: string;
        end_month: string | null;
      }>(
        `SELECT pioneer_type, to_char(start_month,'YYYY-MM-DD') AS start_month, end_month
           FROM pioneer_spells WHERE publisher_id = $1`,
        [id],
      );
      expect(spells).toEqual([
        { pioneer_type: 'regular', start_month: '2025-09-01', end_month: null },
      ]);
    });

    it('changing the kind with the old date is refused, and nothing is rewritten', async () => {
      const id = await h.addPublisher({
        firstName: 'Юрген',
        lastName: 'Беккер',
        baptismDate: '2000-01-01',
        pioneerType: 'regular',
        pioneerSince: '2024-09-01',
      });
      const r = await h.as('admin').patch(`/publishers/${id}`, {
        pioneerType: 'special',
        pioneerSince: '2024-09-01',
      });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('PIONEER_KIND_CHANGE_DATE');
      const [card] = await h.sql<{ pioneer_type: string }>(
        `SELECT pioneer_type FROM publishers WHERE id = $1`,
        [id],
      );
      expect(card.pioneer_type).toBe('regular');
      const spells = await h.sql(
        `SELECT 1 FROM pioneer_spells WHERE publisher_id = $1`,
        [id],
      );
      expect(spells).toHaveLength(1);
    });

    it('changing the kind from a later month keeps the past as it was', async () => {
      const id = await h.addPublisher({
        firstName: 'Кай',
        lastName: 'Брандт',
        baptismDate: '2000-01-01',
        pioneerType: 'regular',
        pioneerSince: '2024-09-01',
      });
      const r = await h.as('admin').patch(`/publishers/${id}`, {
        pioneerType: 'special',
        pioneerSince: '2026-11-01',
      });
      expect(r.status).toBe(200);
      const spells = await h.sql<{ k: string; s: string; e: string | null }>(
        `SELECT pioneer_type AS k, to_char(start_month,'YYYY-MM') AS s, to_char(end_month,'YYYY-MM') AS e
           FROM pioneer_spells WHERE publisher_id = $1 ORDER BY start_month`,
        [id],
      );
      expect(spells).toEqual([
        { k: 'regular', s: '2024-09', e: '2026-10' },
        { k: 'special', s: '2026-11', e: null },
      ]);
    });

    it('«the kind was wrong all along» corrects the open spell without splitting it', async () => {
      const id = await h.addPublisher({
        firstName: 'Пауль',
        lastName: 'Майер',
        baptismDate: '2000-01-01',
        pioneerType: 'regular',
        pioneerSince: '2024-09-01',
      });
      const r = await h
        .as('admin')
        .post(`/publishers/${id}/pioneer-kind-correction`, {
          pioneerType: 'special',
        });
      expect(r.status).toBe(200);
      const spells = await h.sql<{ k: string; s: string; e: string | null }>(
        `SELECT pioneer_type AS k, to_char(start_month,'YYYY-MM') AS s, end_month AS e
           FROM pioneer_spells WHERE publisher_id = $1`,
        [id],
      );
      expect(spells).toEqual([{ k: 'special', s: '2024-09', e: null }]);
    });
    // ---- the history on the card, and ending it (30 October 2026) ----
    const ym = (n: number) => {
      const d = new Date();
      d.setUTCDate(15);
      d.setUTCMonth(d.getUTCMonth() + n);
      return d.toISOString().slice(0, 7);
    };

    it('ending pioneering keeps the last month the secretary names', async () => {
      const id = await h.addPublisher({
        firstName: 'Ида',
        lastName: 'Фукс',
        gender: 'sister',
        baptismDate: '2000-01-01',
        pioneerType: 'regular',
        pioneerSince: '2020-09-01',
      });
      const r = await h.as('admin').patch(`/publishers/${id}`, {
        pioneerType: 'none',
        pioneerSince: null,
        pioneerEndMonth: ym(-2),
      });
      expect(r.status).toBe(200);
      const spells = await h.sql<{ s: string; e: string | null }>(
        `SELECT to_char(start_month,'YYYY-MM') AS s, to_char(end_month,'YYYY-MM') AS e
           FROM pioneer_spells WHERE publisher_id = $1`,
        [id],
      );
      expect(spells).toEqual([{ s: '2020-09', e: ym(-2) }]);
      const journal = await h.sql<{ f: string[] }>(
        `SELECT changed_fields AS f FROM audit_logs WHERE entity_id = $1 AND 'pioneerHistory' = ANY(changed_fields)`,
        [id],
      );
      expect(journal).toHaveLength(1);
    });

    it('a last month before the start, or still to come, is refused and nothing changes', async () => {
      const id = await h.addPublisher({
        firstName: 'Ула',
        lastName: 'Ланге',
        gender: 'sister',
        baptismDate: '2000-01-01',
        pioneerType: 'regular',
        pioneerSince: '2024-09-01',
      });
      for (const [month, code] of [
        ['2024-08', 'PIONEER_END_BEFORE_START'],
        [ym(1), 'PIONEER_END_FUTURE'],
      ]) {
        const r = await h.as('admin').patch(`/publishers/${id}`, {
          pioneerType: 'none',
          pioneerEndMonth: month,
        });
        expect(r.status).toBe(400);
        expect(r.body.code).toBe(code);
      }
      const [card] = await h.sql<{ t: string }>(
        `SELECT pioneer_type AS t FROM publishers WHERE id = $1`,
        [id],
      );
      expect(card.t).toBe('regular');
    });

    it('the history takes earlier stretches, refuses a month twice, and sums them', async () => {
      const id = await h.addPublisher({
        firstName: 'Хельга',
        lastName: 'Майер',
        gender: 'sister',
        baptismDate: '1980-01-01',
        pioneerType: 'regular',
        pioneerSince: '2012-03-01',
      });
      const add = await h
        .as('admin')
        .post(`/publishers/${id}/pioneer-history`, {
          kind: 'special',
          start: '1999-09',
          end: '2003-08',
        });
      expect(add.status).toBe(201);
      const clash = await h
        .as('admin')
        .post(`/publishers/${id}/pioneer-history`, {
          kind: 'regular',
          start: '2003-01',
          end: '2004-01',
        });
      expect(clash.body.code).toBe('PIONEER_SPELL_OVERLAP');
      const got = await h.as('admin').get(`/publishers/${id}/pioneer-history`);
      expect(got.body.knownFrom).toBe('1999-09');
      expect(got.body.spells.map((s: { kind: string }) => s.kind)).toEqual([
        'regular',
        'special',
      ]);
      expect(got.body.totalMonths).toBe(48 + got.body.spells[0].months);
    });

    it('point 9: the decision frees the year on the review and the S-21, and is noted', async () => {
      // The congregation's own day (Europe/Berlin in the harness), not UTC:
      // between 23:00 and 24:00 UTC the two differ (failed on main, 14 November 2026).
      const today = todayIn(new Date(), 'Europe/Berlin');
      const sy =
        Number(today.slice(5, 7)) >= 9
          ? Number(today.slice(0, 4)) + 1
          : Number(today.slice(0, 4));
      const id = await h.addPublisher({
        firstName: 'Хельга',
        lastName: 'Беккер',
        gender: 'sister',
        birthDate: '1960-03-01',
        baptismDate: '1980-01-01',
        pioneerType: 'regular',
        pioneerSince: '2005-09-01',
      });
      const before = await h
        .as('admin')
        .get(`/publishers/${id}/pioneer-history`);
      expect(before.body.eligibility).toMatchObject({
        ageOk: true,
        yearsOk: true,
        eligible: true,
      });
      const set = await h
        .as('admin')
        .put(`/publishers/${id}/pioneer-no-quota`, { decidedOn: today });
      expect(set.status).toBe(200);
      expect(set.body.spells[0].noQuotaDecidedOn).toBe(today);

      const review = await h
        .as('admin')
        .get(`/service-reports/pioneer-year-review?year=${sy}&window=year`);
      const row = review.body.rows.find(
        (r: { publisherId: string }) => r.publisherId === id,
      );
      expect(row).toMatchObject({
        noQuota: today,
        short: false,
        toMinimum: null,
      });

      const s21 = await h
        .as('admin')
        .get(`/service-reports/s21/${id}?year=${sy}`);
      expect(s21.status).toBe(200);
      expect(s21.body.noQuota).toBe(today);
      expect(s21.body.publisher.pioneerType).toBe('regular');
      expect(s21.body.remarks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'noQuota', date: today }),
        ]),
      );
      // Ten years before his pioneering: no pioneer mark on that card.
      const old = await h
        .as('admin')
        .get(`/service-reports/s21/${id}?year=1995`);
      expect(old.body.publisher.pioneerType).toBe('none');

      // Taken back today: this year stays free.
      const end = await h
        .as('admin')
        .delete(`/publishers/${id}/pioneer-no-quota`);
      expect(end.body.spells[0].noQuotaEndedOn).toBe(today);
      const again = await h
        .as('admin')
        .get(`/service-reports/pioneer-year-review?year=${sy}&window=year`);
      expect(
        again.body.rows.find(
          (r: { publisherId: string }) => r.publisherId === id,
        ).noQuota,
      ).toBe(today);
      const journal = await h.sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_logs WHERE entity_id = $1 AND 'pioneerNoQuota' = ANY(changed_fields)`,
        [id],
      );
      expect(journal[0].n).toBe(2);
    });

    it('the card’s «since» cannot move back into a stretch of the history', async () => {
      const id = await h.addPublisher({
        firstName: 'Марта',
        lastName: 'Кун',
        gender: 'sister',
        baptismDate: '1990-01-01',
        pioneerType: 'regular',
        pioneerSince: '2020-09-01',
      });
      await h.as('admin').post(`/publishers/${id}/pioneer-history`, {
        kind: 'regular',
        start: '2010-01',
        end: '2015-06',
      });
      const r = await h
        .as('admin')
        .patch(`/publishers/${id}`, { pioneerSince: '2014-01-01' });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('PIONEER_SPELL_OVERLAP');
      // Just after the stretch is fine.
      const ok = await h
        .as('admin')
        .patch(`/publishers/${id}`, { pioneerSince: '2015-07-01' });
      expect(ok.status).toBe(200);
    });

    it('the impact names months already sent with him on a pioneer line', async () => {
      const id = await h.addPublisher({
        firstName: 'Йорг',
        lastName: 'Винтер',
        baptismDate: '2000-01-01',
        pioneerType: 'regular',
        pioneerSince: '2020-09-01',
      });
      const [cong] = await h.sql<{ c: string }>(
        `SELECT congregation_id AS c FROM publishers WHERE id = $1`,
        [id],
      );
      await h.sql(
        `INSERT INTO report_snapshots (congregation_id, kind, period, figures, members)
         VALUES ($1, 'monthly', $2, '{}'::jsonb, $3::jsonb)`,
        [cong.c, ym(-2), JSON.stringify({ 'reported:regular': [id] })],
      );
      const r = await h
        .as('admin')
        .get(`/publishers/${id}/pioneer-end-impact?lastMonth=${ym(-3)}`);
      expect(r.status).toBe(200);
      expect(r.body.sentAsPioneer).toEqual([ym(-2)]);
    });
  });
});
