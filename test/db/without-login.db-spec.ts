import request from 'supertest';
import { JwtService } from '@nestjs/jwt';
import { Harness, PASSWORD, startHarness } from './harness';
import { addMonths } from '../../src/users/without-login.service';

/**
 * Users screen, release 2 (R-25, 10 December 2026): cards with no sign-in,
 * «Вход не нужен» for a year, and an administrator's «Выйти там» on one
 * device of somebody else's.
 */
describe('cards with no sign-in and «Вход не нужен» (real database)', () => {
  let h: Harness;
  let tenant = '';
  let zoya = '';
  let inna = '';
  let boris = '';
  let gone = '';
  let withLogin = '';
  const list = async () => {
    const r = await h.as('admin').get('/users/without-login');
    expect(r.status).toBe(200);
    return r.body as {
      count: number;
      notNeeded: number;
      rows: {
        publisherId: string;
        displayName: string;
        groupName: string | null;
        nextPartWeek: string | null;
        notNeeded: { reason: string; until: string; expired: boolean } | null;
      }[];
    };
  };
  const ids = async () => (await list()).rows.map((r) => r.publisherId);
  const monday = (weeksAhead: number) => {
    const t = new Date();
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7) + 7 * weeksAhead);
    return t.toISOString().slice(0, 10);
  };

  beforeAll(async () => {
    h = await startHarness();
    tenant = (
      await h.sql<{ id: string }>(`SELECT id FROM congregations LIMIT 1`)
    )[0].id;
    const [group] = await h.sql<{ id: string }>(
      `INSERT INTO service_groups (congregation_id, name) VALUES ($1, 'Группа 2') RETURNING id`,
      [tenant],
    );
    zoya = await h.addPublisher({
      firstName: 'Зоя',
      lastName: 'Зимина',
      gender: 'sister',
      serviceGroupId: group.id,
    });
    inna = await h.addPublisher({
      firstName: 'Инна',
      lastName: 'Калинина',
      gender: 'sister',
    });
    boris = await h.addPublisher({ firstName: 'Борис', lastName: 'Лаптев' });
    gone = await h.addPublisher({ firstName: 'Ушедший', lastName: 'Брат' });
    await h.sql(`UPDATE publishers SET removed_at = now() WHERE id = $1`, [
      gone,
    ]);
    withLogin = await h.addPublisher({ firstName: 'Есть', lastName: 'Вход' });
    await h.addUser({
      login: 'wl.brat',
      role: 'publisher',
      publisherId: withLogin,
    });
    // A published part in two weeks for Зоя, an older one long ago for Борис.
    await h.sql(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, publisher_id, status)
       VALUES ($1, $2, 'midweek', 'bible_reading', $3, 'published'),
              ($1, $4, 'midweek', 'bible_reading', $5, 'published')`,
      [tenant, monday(2), zoya, monday(-10), boris],
    );
    await h.addUser({ login: 'wl.elder', role: 'elder' });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('lists the cards with no sign-in — not a removed one, not one with a sign-in', async () => {
    const all = await ids();
    expect(all).toEqual(expect.arrayContaining([zoya, inna, boris]));
    expect(all).not.toContain(gone);
    expect(all).not.toContain(withLogin);
  });

  it('a part coming first; the group and the week are said', async () => {
    const r = await list();
    expect(r.rows[0].publisherId).toBe(zoya);
    expect(r.rows[0].groupName).toBe('Группа 2');
    expect(r.rows[0].nextPartWeek).toBe(monday(2));
    // A part long past is no part coming.
    expect(
      r.rows.find((x) => x.publisherId === boris)?.nextPartWeek,
    ).toBeNull();
  });

  it('a part as the assistant counts; a draft, a cancelled or a deleted one does not', async () => {
    await h.sql(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, assistant_publisher_id, status)
       VALUES ($1, $2, 'midweek', 'starting_conversation', $3, 'published')`,
      [tenant, monday(3), inna],
    );
    await h.sql(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, publisher_id, status, deleted_at)
       VALUES ($1, $2, 'midweek', 'bible_reading', $3, 'draft', NULL),
              ($1, $2, 'midweek', 'talk', $3, 'cancelled', NULL),
              ($1, $2, 'midweek', 'gems', $3, 'published', now())`,
      [tenant, monday(1), boris],
    );
    const r = await list();
    expect(r.rows.find((x) => x.publisherId === inna)?.nextPartWeek).toBe(
      monday(3),
    );
    expect(
      r.rows.find((x) => x.publisherId === boris)?.nextPartWeek,
    ).toBeNull();
  });

  it('another congregation’s card is not there and cannot be marked', async () => {
    const [other] = await h.sql<{ id: string }>(
      `INSERT INTO congregations (name, country, language, timezone) SELECT 'Другое собрание', country, language, timezone FROM congregations LIMIT 1 RETURNING id`,
    );
    const [foreign] = await h.sql<{ id: string }>(
      `INSERT INTO publishers (congregation_id, first_name, last_name, display_name, gender)
       VALUES ($1, 'Чужой', 'Брат', 'Брат Чужой', 'brother') RETURNING id`,
      [other.id],
    );
    expect(await ids()).not.toContain(foreign.id);
    expect(
      (
        await h
          .as('admin')
          .put(`/users/without-login/${foreign.id}/not-needed`, {
            reason: 'child',
          })
      ).status,
    ).toBe(404);
    expect(
      (
        await h
          .as('admin')
          .delete(`/users/without-login/${foreign.id}/not-needed`)
      ).status,
    ).toBe(404);
    const [card] = await h.sql<{ reason: string | null }>(
      `SELECT login_not_needed_reason AS reason FROM publishers WHERE id = $1`,
      [foreign.id],
    );
    expect(card.reason).toBeNull();
  });

  it('a group that was deleted is not named', async () => {
    const [g] = await h.sql<{ id: string }>(
      `INSERT INTO service_groups (congregation_id, name, deleted_at) VALUES ($1, 'Удалённая', now()) RETURNING id`,
      [tenant],
    );
    const lost = await h.addPublisher({ firstName: 'Без', lastName: 'Группы' });
    await h.sql(`UPDATE publishers SET service_group_id = $1 WHERE id = $2`, [
      g.id,
      lost,
    ]);
    const r = await list();
    expect(r.rows.find((x) => x.publisherId === lost)?.groupName).toBeNull();
  });

  it('the users list says who is a pioneer', async () => {
    await h.sql(
      `UPDATE publishers SET pioneer_type = 'regular' WHERE id = $1`,
      [withLogin],
    );
    const r = await h.as('admin').get('/users');
    const rows = r.body as { publisherId: string | null; pioneer?: boolean }[];
    expect(rows.find((x) => x.publisherId === withLogin)?.pioneer).toBe(true);
    expect(rows.filter((x) => x.pioneer).length).toBe(1);
  });

  it('only an administrator sees it', async () => {
    expect((await h.as('wl.elder').get('/users/without-login')).status).toBe(
      403,
    );
    expect(
      (
        await h
          .as('wl.elder')
          .put(`/users/without-login/${inna}/not-needed`, { reason: 'child' })
      ).status,
    ).toBe(403);
  });

  it('«Вход не нужен» takes the card out of the count for a year', async () => {
    const before = await list();
    const r = await h
      .as('admin')
      .put(`/users/without-login/${inna}/not-needed`, { reason: 'child' });
    expect(r.status).toBe(200);
    const after = await list();
    expect(after.count).toBe(before.count - 1);
    expect(after.notNeeded).toBe(before.notNeeded + 1);
    const row = after.rows.find((x) => x.publisherId === inna)!;
    expect(row.notNeeded?.reason).toBe('child');
    expect(row.notNeeded?.expired).toBe(false);
    // Twelve months from today, by the congregation's own calendar.
    const [{ today }] = await h.sql<{ today: string }>(
      `SELECT to_char((now() AT TIME ZONE c.timezone)::date, 'YYYY-MM-DD') AS today
         FROM congregations c WHERE c.id = $1`,
      [tenant],
    );
    expect(row.notNeeded!.until).toBe(addMonths(today, 12));
    // The marked ones go last.
    expect(after.rows[after.rows.length - 1].publisherId).toBe(inna);
    const j = await h
      .as('admin')
      .get(`/journal?entityType=publisher&personId=${inna}&limit=20`);
    expect(
      (j.body.items ?? j.body).some(
        (e: { detail: Record<string, unknown> | null }) =>
          e.detail?.loginNotNeeded === 'child',
      ),
    ).toBe(true);
  });

  it('only a word from the list, never free text', async () => {
    const r = await h
      .as('admin')
      .put(`/users/without-login/${boris}/not-needed`, {
        reason: 'болеет',
      });
    expect(r.status).toBe(400);
  });

  it('not on a card that has a sign-in', async () => {
    const r = await h
      .as('admin')
      .put(`/users/without-login/${withLogin}/not-needed`, {
        reason: 'declined',
      });
    expect(r.status).toBe(409);
  });

  it('when the year is over it counts again, marked «look again»', async () => {
    const before = await list();
    await h.sql(
      `UPDATE publishers SET login_not_needed_until = DATE '2020-01-01' WHERE id = $1`,
      [inna],
    );
    const after = await list();
    expect(after.count).toBe(before.count + 1);
    expect(
      after.rows.find((x) => x.publisherId === inna)?.notNeeded?.expired,
    ).toBe(true);
  });

  it('«Снять» takes the mark off', async () => {
    const r = await h
      .as('admin')
      .delete(`/users/without-login/${inna}/not-needed`);
    expect(r.status).toBe(200);
    expect(
      (await list()).rows.find((x) => x.publisherId === inna)?.notNeeded,
    ).toBeNull();
  });

  it('a sign-in linked to the card later takes the mark off too', async () => {
    const zero = await h.addPublisher({ firstName: 'Ноль', lastName: 'Связь' });
    await h
      .as('admin')
      .put(`/users/without-login/${zero}/not-needed`, { reason: 'declined' })
      .expect(200);
    const orphan = await h.addUser({ login: 'wl.orphan', role: 'publisher' });
    const r = await h
      .as('admin')
      .patch(`/users/${orphan}/publisher`, { publisherId: zero });
    expect(r.status).toBeLessThan(300);
    const [card] = await h.sql<{ reason: string | null }>(
      `SELECT login_not_needed_reason AS reason FROM publishers WHERE id = $1`,
      [zero],
    );
    expect(card.reason).toBeNull();
  });

  it('access given later takes the mark off with it', async () => {
    await h
      .as('admin')
      .put(`/users/without-login/${boris}/not-needed`, { reason: 'no_device' })
      .expect(200);
    const g = await h.as('admin').post(`/publishers/${boris}/access`, {
      loginName: 'laptev.b',
      password: PASSWORD,
    });
    expect(g.status).toBeLessThan(300);
    const [card] = await h.sql<{ reason: string | null; until: string | null }>(
      `SELECT login_not_needed_reason AS reason, login_not_needed_until AS until FROM publishers WHERE id = $1`,
      [boris],
    );
    expect(card).toEqual({ reason: null, until: null });
    expect(await ids()).not.toContain(boris);
  });
});

describe('an administrator ends one device of somebody else (real database)', () => {
  let h: Harness;
  let user = '';
  const api = () => request(h.app.getHttpServer());
  const signIn = async () => {
    const res = await api()
      .post('/api/auth/login')
      .send({ login: 'one.brat', password: PASSWORD });
    expect(res.status).toBe(200);
    return res.body as { accessToken: string; refreshToken: string };
  };
  const me = (accessToken: string) =>
    api().get('/api/auth/me').set('Authorization', `Bearer ${accessToken}`);
  const fidOf = (t: { accessToken: string }) =>
    (new JwtService().decode(t.accessToken) as { fid: string }).fid;

  beforeAll(async () => {
    h = await startHarness();
    user = await h.addUser({ login: 'one.brat', role: 'publisher' });
    await h.addUser({ login: 'one.elder', role: 'elder' });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('that device is out at once; the other stays', async () => {
    const phone = await signIn();
    const computer = await signIn();
    const r = await h
      .as('admin')
      .post(`/users/${user}/sessions/${fidOf(phone)}/end`);
    expect(r.status).toBeLessThan(300);
    expect((await me(phone.accessToken)).status).toBe(401);
    expect((await me(computer.accessToken)).status).toBe(200);
    // In the journal, where the person's history on the screen reads it.
    const j = await h
      .as('admin')
      .get(`/journal?entityType=user&personId=${user}&limit=20`);
    expect(
      (j.body.items ?? j.body).some(
        (e: { detail: Record<string, unknown> | null }) =>
          e.detail?.signedOutThere === 1,
      ),
    ).toBe(true);
  });

  it('somebody else’s sign-in is not found — and his codes stay alive', async () => {
    await h.addUser({ login: 'one.other', role: 'publisher' });
    const other = await api()
      .post('/api/auth/login')
      .send({ login: 'one.other', password: PASSWORD });
    const made = await api()
      .post('/api/auth/sign-in-codes')
      .set('Authorization', `Bearer ${other.body.accessToken}`);
    expect(made.status).toBe(201);
    const r = await h
      .as('admin')
      .post(`/users/${user}/sessions/${fidOf(other.body)}/end`);
    expect(r.status).toBe(404);
    const st = await api()
      .get(`/api/auth/sign-in-codes/${made.body.id}`)
      .set('Authorization', `Bearer ${other.body.accessToken}`);
    expect(st.body.state).toBe('waiting');
    expect((await me(other.body.accessToken)).status).toBe(200);
  });

  it('not one’s own — that is «Где вы вошли»', async () => {
    const [admin] = await h.sql<{ id: string }>(
      `SELECT id FROM users WHERE login_name = 'dbtest-admin'`,
    );
    const r = await h
      .as('admin')
      .post(
        `/users/${admin.id}/sessions/00000000-0000-4000-8000-000000000000/end`,
      );
    expect(r.status).toBe(403);
  });

  it('a sign-in that is not his is not found', async () => {
    const r = await h
      .as('admin')
      .post(`/users/${user}/sessions/00000000-0000-4000-8000-000000000000/end`);
    expect(r.status).toBe(404);
  });

  it('not by an elder who is not an administrator', async () => {
    const t = await signIn();
    const r = await h
      .as('one.elder')
      .post(`/users/${user}/sessions/${fidOf(t)}/end`);
    expect(r.status).toBe(403);
    expect((await me(t.accessToken)).status).toBe(200);
  });
});
