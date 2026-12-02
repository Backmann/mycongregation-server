import { Harness, startHarness } from './harness';
import { RetentionService } from '../../src/retention/retention.service';

/**
 * Undo stage 1 (2 December 2026): «Отменить» after deleting an elders' task,
 * a past pioneer spell, a «do not call» address, a meeting with the pioneers
 * or another congregation. Each comes back as the very row, by the same
 * right and rules as the deletion, journalled; twice is once.
 */
describe('undoing a deletion: stage 1 (real database)', () => {
  let h: Harness;
  let congregationId = '';
  let elderCard = '';
  let pioneerCard = '';
  let spellCard = '';

  const journal = async (id: string) =>
    (
      await h.sql<{ action: string }>(
        `SELECT action FROM audit_logs WHERE entity_id = $1 AND action <> 'DENY' ORDER BY created_at`,
        [id],
      )
    ).map((r) => r.action);
  const kept = async (table: string, id: string) =>
    (
      await h.sql(
        `SELECT 1 FROM ${table} WHERE id = $1 AND deleted_at IS NOT NULL`,
        [id],
      )
    ).length === 1;

  const year = new Date().getUTCFullYear();
  const today = new Date().toISOString().slice(0, 10);
  const soon = [`${year}-12-12`, `${year + 1}-01-20`].find((d) => d > today)!;

  beforeAll(async () => {
    h = await startHarness();
    [{ id: congregationId }] = await h.sql<{ id: string }>(
      `SELECT id FROM congregations`,
    );
    elderCard = await h.addPublisher({
      firstName: 'Старейшина',
      lastName: 'Тест',
      gender: 'brother',
      appointment: 'elder',
      baptismDate: '1990-01-01',
    });
    const elder = await h.addUser({
      login: 'elder.one',
      role: 'elder',
      publisherId: elderCard,
    });
    pioneerCard = await h.addPublisher({
      firstName: 'Пионер',
      lastName: 'Тест',
      gender: 'sister',
      baptismDate: '2000-01-01',
      pioneerType: 'regular',
      pioneerSince: '2015-09-01',
    });
    await h.addUser({
      login: 'pioneer.one',
      role: 'publisher',
      publisherId: pioneerCard,
    });
    spellCard = await h.addPublisher({
      firstName: 'Бывшая',
      lastName: 'Пионерка',
      gender: 'sister',
      baptismDate: '1985-01-01',
    });
    const keeper = await h.addUser({
      login: 'keeper.one',
      role: 'ministerial_servant',
      publisherId: await h.addPublisher({
        firstName: 'Хранитель',
        lastName: 'Тест',
        gender: 'brother',
        appointment: 'ministerial_servant',
        baptismDate: '1995-01-01',
      }),
    });
    await h.sql(
      `INSERT INTO responsibilities (congregation_id, type, user_id) VALUES ($1, 'territory_servant', $2)`,
      [congregationId, keeper],
    );
    void elder;
  });
  afterAll(async () => {
    await h?.close();
  });

  describe('an elders’ task', () => {
    it('comes back with its words and brothers, journalled, once', async () => {
      const made = await h.as('admin').post('/tasks', {
        title: 'Проверить огнетушители',
        details: 'в зале и в подсобке',
        assigneeKind: 'people',
        assigneePublisherIds: [elderCard],
      });
      expect(made.status).toBe(201);
      const id = (made.body as { id: string }).id;
      expect((await h.as('admin').delete(`/tasks/${id}`)).status).toBeLessThan(
        300,
      );
      const listed = async () =>
        ((await h.as('elder.one').get('/tasks')).body as { id: string }[]).some(
          (t) => t.id === id,
        );
      expect(await listed()).toBe(false);
      expect(await kept('elder_tasks', id)).toBe(true);

      const back = await h.as('elder.one').post(`/tasks/${id}/restore`);
      expect(back.status).toBeLessThan(300);
      expect(back.body).toMatchObject({ id, restored: true });
      const row = (
        (await h.as('elder.one').get('/tasks')).body as {
          id: string;
          title: string;
          details: string;
          assignees: { id: string }[];
        }[]
      ).find((t) => t.id === id)!;
      expect(row).toMatchObject({
        title: 'Проверить огнетушители',
        details: 'в зале и в подсобке',
      });
      expect(row.assignees.map((a) => a.id)).toEqual([elderCard]);
      expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
      // Twice is once.
      const again = await h.as('elder.one').post(`/tasks/${id}/restore`);
      expect(again.body).toMatchObject({ id, restored: false });
      expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
    });

    it('is not brought back over the same reminder the app raised again', async () => {
      // Raised the way the app raises one: kind and turn set, no author.
      const raised = async () =>
        (
          await h.sql<{ id: string }>(
            `INSERT INTO elder_tasks (congregation_id, title, kind, kind_period, status)
             VALUES ($1, 'x', 'possible_duplicate', 'p-2026-12', 'open') RETURNING id`,
            [congregationId],
          )
        )[0];
      const first = await raised();
      await h.as('admin').delete(`/tasks/${first.id}`);
      // A deleted reminder does not hold its turn: the app may raise it
      // again, as it could when a delete erased it.
      await raised();
      const back = await h.as('admin').post(`/tasks/${first.id}/restore`);
      expect(back.status).toBe(409);
      expect(back.body.code).toBe('TASK_RAISED_AGAIN');
      expect(await kept('elder_tasks', first.id)).toBe(true);
    });

    it('not to a brother who can no longer be given a task', async () => {
      const brother = await h.addPublisher({
        firstName: 'Уходящий',
        lastName: 'Брат',
        gender: 'brother',
        appointment: 'elder',
        baptismDate: '1980-01-01',
      });
      const made = await h.as('admin').post('/tasks', {
        title: 'Поручение',
        assigneeKind: 'people',
        assigneePublisherIds: [brother],
      });
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/tasks/${id}`);
      await h.sql(`UPDATE publishers SET status = 'inactive' WHERE id = $1`, [
        brother,
      ]);
      const back = await h.as('admin').post(`/tasks/${id}/restore`);
      expect(back.body.code).toBe('PERSON_NOT_ASSIGNABLE');
      expect(await kept('elder_tasks', id)).toBe(true);
    });

    it('a publisher cannot bring one back', async () => {
      const made = await h.as('admin').post('/tasks', { title: 'Тайна' });
      const id = (made.body as { id: string }).id;
      await h.as('admin').delete(`/tasks/${id}`);
      expect(
        (await h.as('pioneer.one').post(`/tasks/${id}/restore`)).status,
      ).toBe(403);
      expect(await kept('elder_tasks', id)).toBe(true);
    });
  });

  describe('a past pioneer spell', () => {
    const history = async () =>
      (await h.as('admin').get(`/publishers/${spellCard}/pioneer-history`))
        .body as { spells: { id: string; kind: string }[] };

    it('comes back with its months, once', async () => {
      const add = await h
        .as('admin')
        .post(`/publishers/${spellCard}/pioneer-history`, {
          kind: 'regular',
          start: '2005-09',
          end: '2009-08',
        });
      expect(add.status).toBe(201);
      const id = (await history()).spells[0].id;
      const del = await h
        .as('admin')
        .delete(`/publishers/${spellCard}/pioneer-history/${id}`);
      expect(del.status).toBeLessThan(300);
      expect((await history()).spells).toHaveLength(0);
      expect(await kept('pioneer_spells', id)).toBe(true);

      const back = await h
        .as('admin')
        .post(`/publishers/${spellCard}/pioneer-history/${id}/restore`);
      expect(back.status).toBeLessThan(300);
      expect(
        (back.body as { spells: { id: string }[] }).spells.map((s) => s.id),
      ).toEqual([id]);
      const twice = await h
        .as('admin')
        .post(`/publishers/${spellCard}/pioneer-history/${id}/restore`);
      expect(twice.status).toBeLessThan(300);
      expect((await history()).spells).toHaveLength(1);
      await h.sql(`DELETE FROM pioneer_spells WHERE id = $1`, [id]);
    });

    it('does not come back over months written since', async () => {
      await h.as('admin').post(`/publishers/${spellCard}/pioneer-history`, {
        kind: 'regular',
        start: '2010-09',
        end: '2012-08',
      });
      const id = (await history()).spells[0].id;
      await h
        .as('admin')
        .delete(`/publishers/${spellCard}/pioneer-history/${id}`);
      await h.as('admin').post(`/publishers/${spellCard}/pioneer-history`, {
        kind: 'special',
        start: '2011-09',
        end: '2013-08',
      });
      const back = await h
        .as('admin')
        .post(`/publishers/${spellCard}/pioneer-history/${id}/restore`);
      expect(back.body.code).toBe('PIONEER_SPELL_OVERLAP');
      expect(await kept('pioneer_spells', id)).toBe(true);
      // A deleted spell holds no month: the card merge's overlap and the
      // visit folder read only living ones.
      const live = await h.sql(
        `SELECT 1 FROM pioneer_spells WHERE publisher_id = $1 AND deleted_at IS NULL`,
        [spellCard],
      );
      expect(live).toHaveLength(1);
    });
  });

  describe('a «do not call» address', () => {
    let territoryId = '';
    beforeAll(async () => {
      const r = await h
        .as('keeper.one')
        .post('/territories/import/territories', {
          items: [
            {
              number: 'U01',
              locality: 'Ahlen',
              geometry: {
                type: 'Polygon',
                coordinates: [
                  [
                    [7, 51],
                    [7.01, 51],
                    [7.01, 51.01],
                    [7, 51.01],
                    [7, 51],
                  ],
                ],
              },
            },
          ],
        });
      expect(r.status).toBe(201);
      [{ id: territoryId }] = await h.sql<{ id: string }>(
        `SELECT id FROM territories WHERE number = 'U01'`,
      );
      expect(
        (await h.as('keeper.one').post('/territories/verify')).status,
      ).toBe(200);
    });
    const addresses = async () =>
      (
        (await h.as('keeper.one').get(`/territories/${territoryId}`)).body as {
          noCalls: { id: string; address: string }[];
        }
      ).noCalls;

    it('comes back, unseen while deleted, once', async () => {
      const n = await h
        .as('keeper.one')
        .post(`/territories/${territoryId}/no-calls`, { address: 'Weg 7' });
      expect(n.status).toBe(201);
      const id = n.body.id as string;
      await h.as('keeper.one').delete(`/territories/no-calls/${id}`);
      expect(await addresses()).toEqual([]);
      expect(await kept('territory_no_calls', id)).toBe(true);
      // The list's count reads living addresses only.
      const desk = await h.as('keeper.one').get('/territories/desk');
      expect(desk.status).toBe(200);
      expect(
        (desk.body as { noCalls: Record<string, number> }).noCalls[
          territoryId
        ] ?? 0,
      ).toBe(0);

      const back = await h
        .as('keeper.one')
        .post(`/territories/no-calls/${id}/restore`);
      expect(back.status).toBe(200);
      expect(back.body).toMatchObject({ id, address: 'Weg 7' });
      expect((await addresses()).map((a) => a.id)).toEqual([id]);
      await h.as('keeper.one').post(`/territories/no-calls/${id}/restore`);
      expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
      await h.sql(`DELETE FROM territory_no_calls WHERE id = $1`, [id]);
    });

    it('not when noted again since, nor long after the delete', async () => {
      const add = async (address: string) =>
        (
          await h
            .as('keeper.one')
            .post(`/territories/${territoryId}/no-calls`, { address })
        ).body.id as string;
      const first = await add('Weg 8');
      await h.as('keeper.one').delete(`/territories/no-calls/${first}`);
      const second = await add('Weg 8');
      const twice = await h
        .as('keeper.one')
        .post(`/territories/no-calls/${first}/restore`);
      expect(twice.body.code).toBe('TERRITORY_NO_CALL_TWICE');

      await h.as('keeper.one').delete(`/territories/no-calls/${second}`);
      await h.sql(
        `UPDATE territory_no_calls SET deleted_at = now() - interval '11 minutes' WHERE id = $1`,
        [second],
      );
      const late = await h
        .as('keeper.one')
        .post(`/territories/no-calls/${second}/restore`);
      expect(late.body.code).toBe('NO_CALL_UNDO_EXPIRED');
      expect(await kept('territory_no_calls', second)).toBe(true);
    });

    it('not onto a territory put away since', async () => {
      const n = await h
        .as('keeper.one')
        .post(`/territories/${territoryId}/no-calls`, { address: 'Weg 9' });
      const id = n.body.id as string;
      await h.as('keeper.one').delete(`/territories/no-calls/${id}`);
      await h.sql(`UPDATE territories SET archived_at = now() WHERE id = $1`, [
        territoryId,
      ]);
      const back = await h
        .as('keeper.one')
        .post(`/territories/no-calls/${id}/restore`);
      expect(back.status).toBe(404);
      expect(await kept('territory_no_calls', id)).toBe(true);
      await h.sql(`UPDATE territories SET archived_at = NULL WHERE id = $1`, [
        territoryId,
      ]);
    });

    it('a deleted address is kept a day, not thirty: only the undo needs it', async () => {
      const add = async (address: string) =>
        (
          await h
            .as('keeper.one')
            .post(`/territories/${territoryId}/no-calls`, { address })
        ).body.id as string;
      const old = await add('Weg 10');
      const fresh = await add('Weg 11');
      await h.as('keeper.one').delete(`/territories/no-calls/${old}`);
      await h.as('keeper.one').delete(`/territories/no-calls/${fresh}`);
      await h.sql(
        `UPDATE territory_no_calls SET deleted_at = now() - interval '2 days' WHERE id = $1`,
        [old],
      );
      await h.app.get(RetentionService).applyDated(congregationId);
      const left = async (id: string) =>
        (await h.sql(`SELECT 1 FROM territory_no_calls WHERE id = $1`, [id]))
          .length;
      expect(await left(old)).toBe(0);
      expect(await left(fresh)).toBe(1);
    });
  });

  describe('a meeting with the pioneers', () => {
    const keysOf = async (id: string) =>
      (
        await h.sql<{ key: string }>(
          `SELECT dedupe_key AS key FROM notification_outbox WHERE dedupe_key LIKE $1 ORDER BY created_at`,
          [`pioneer-meeting:${id}:%`],
        )
      ).map((r) => r.key.split(':')[2]);

    it('stands again, and those told it was cancelled hear it is on', async () => {
      const made = await h.as('admin').post('/pioneer-meetings', {
        date: soon,
        timeStart: '11:30',
        conductors: [{ publisherId: elderCard }],
      });
      expect(made.status).toBe(201);
      const id = made.body.id as string;
      await h.as('admin').delete(`/pioneer-meetings/${id}`);
      expect((await h.as('admin').get(`/pioneer-meetings/${id}`)).status).toBe(
        404,
      );
      const back = await h.as('admin').post(`/pioneer-meetings/${id}/restore`);
      expect(back.status).toBe(200);
      expect(back.body).toMatchObject({ id });
      expect((await h.as('admin').get(`/pioneer-meetings/${id}`)).status).toBe(
        200,
      );
      expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
      const news = await keysOf(id);
      expect(news.filter((n) => n === 'restored').length).toBeGreaterThan(0);
      // The pioneer and the conductor both hear it.
      const told = await h.sql<{ login: string }>(
        `SELECT DISTINCT u.login_name AS login FROM notification_outbox o
           JOIN users u ON u.id = o.user_id
          WHERE o.dedupe_key LIKE $1`,
        [`pioneer-meeting:${id}:restored:%`],
      );
      expect(told.map((t) => t.login).sort()).toEqual([
        'elder.one',
        'pioneer.one',
      ]);

      // Cancelled again: told again, not swallowed by the first notice.
      await h.as('admin').delete(`/pioneer-meetings/${id}`);
      expect((await keysOf(id)).filter((n) => n === 'cancelled').length).toBe(
        2 * news.filter((n) => n === 'cancelled').length,
      );
      // Twice is once.
      await h.as('admin').post(`/pioneer-meetings/${id}/restore`);
      const r2 = await h.as('admin').post(`/pioneer-meetings/${id}/restore`);
      expect(r2.status).toBe(200);
      expect((await journal(id)).filter((a) => a === 'RESTORE')).toHaveLength(
        2,
      );
    });

    it('only those who arrange it, and not beside one arranged since', async () => {
      // The season's meeting from the case before, deleted once more.
      const [{ id: old }] = await h.sql<{ id: string }>(
        `SELECT id FROM pioneer_meetings WHERE deleted_at IS NULL`,
      );
      await h.as('admin').delete(`/pioneer-meetings/${old}`);
      expect(
        (await h.as('pioneer.one').post(`/pioneer-meetings/${old}/restore`))
          .status,
      ).toBe(403);
      const made = await h.as('admin').post('/pioneer-meetings', {
        date: soon,
        timeStart: '15:00',
        conductors: [{ publisherId: elderCard }],
      });
      expect(made.status).toBe(201);
      const back = await h.as('admin').post(`/pioneer-meetings/${old}/restore`);
      expect(back.body.code).toBe('PIONEER_MEETING_SEASON_TAKEN');
      expect(await kept('pioneer_meetings', old)).toBe(true);
    });
  });

  describe('another congregation', () => {
    it('comes back with its speakers still pointing at it', async () => {
      const made = await h.as('admin').post('/external-congregations', {
        name: 'Нордштадт',
        city: 'Hamm',
      });
      expect(made.status).toBe(201);
      const id = made.body.id as string;
      const speaker = await h.as('admin').post('/visiting-speakers', {
        firstName: 'Гость',
        lastName: 'Докладчик',
        externalCongregationId: id,
      });
      expect(speaker.status).toBe(201);
      expect(
        (await h.as('admin').delete(`/external-congregations/${id}`)).status,
      ).toBe(204);
      const back = await h
        .as('admin')
        .post(`/external-congregations/${id}/restore`);
      expect(back.status).toBe(200);
      expect(back.body).toMatchObject({ id, name: 'Нордштадт' });
      const [s] = await h.sql<{ c: string }>(
        `SELECT external_congregation_id AS c FROM visiting_speakers WHERE id = $1`,
        [speaker.body.id],
      );
      expect(s.c).toBe(id);
      expect(await journal(id)).toEqual(['CREATE', 'DELETE', 'RESTORE']);
      expect(
        (
          await h
            .as('pioneer.one')
            .post(`/external-congregations/${id}/restore`)
        ).status,
      ).toBe(403);
    });
  });
});
