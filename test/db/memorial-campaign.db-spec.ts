import { Harness, startHarness } from './harness';
import {
  MEMORIAL_CAMPAIGN_DUE_DAYS,
  MemorialCampaignService,
} from '../../src/tasks/memorial-campaign.service';

/**
 * «Кампания приглашения на Вечерю» (Memorial R-40, 29 November 2026): six
 * weeks before the Memorial the service overseer and his assistant are asked
 * to create the campaign, due three weeks before; the task closes itself once
 * the campaign is there and opens again if it is taken away.
 */
describe('the Memorial: the invitation campaign task', () => {
  let h: Harness;
  let tenant: string;
  let overseerCard: string;
  let coordCard: string;
  let overseerRole: string;
  const today = new Date().toISOString().slice(0, 10);
  const add = (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const monday = (d: string) =>
    add(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
  // A Monday five weeks ahead: inside the six weeks.
  const DATE = add(monday(today), 35);
  const sync = () => h.app.get(MemorialCampaignService).sync(tenant);
  const tasks = () =>
    h.sql<{
      id: string;
      status: string;
      due_date: string;
      kind_period: string;
      done_by_id: string | null;
    }>(
      `SELECT id, status, to_char(due_date, 'YYYY-MM-DD') AS due_date, kind_period, done_by_id
         FROM elder_tasks WHERE congregation_id = $1 AND kind = 'memorial_campaign'
         ORDER BY created_at`,
      [tenant],
    );
  const assignees = (taskId: string) =>
    h.sql<{ publisher_id: string }>(
      `SELECT publisher_id FROM elder_task_assignees WHERE task_id = $1`,
      [taskId],
    );
  const event = async (body: Record<string, unknown>) => {
    const r = await h.as('admin').post('/special-events', body);
    expect(r.status).toBe(201);
    return (r.body as { id: string }).id;
  };
  const campaign = (date: string, endDate?: string) =>
    event({ type: 'campaign', title: 'Кампания', date, endDate });
  const remove = async (id: string) => {
    const r = await h.as('admin').delete(`/special-events/${id}`);
    expect([200, 204]).toContain(r.status);
  };
  const appoint = async (login: string, card: string, type: string) => {
    const user = await h.addUser({ login, role: 'elder', publisherId: card });
    const r = await h
      .as('admin')
      .post('/responsibilities', { type, userId: user });
    expect([200, 201]).toContain(r.status);
    return user;
  };

  beforeAll(async () => {
    h = await startHarness();
    tenant = (
      await h.sql<{ id: string }>(`SELECT id FROM congregations LIMIT 1`)
    )[0].id;
    const elder = (firstName: string) =>
      h.addPublisher({
        firstName,
        lastName: 'Старейшина',
        appointment: 'elder',
        baptismDate: '2000-01-01',
      });
    overseerCard = await elder('Служебный');
    coordCard = await elder('Координатор');
    overseerRole = await appoint('svc', overseerCard, 'service_overseer');
    await appoint('coord', coordCard, 'body_coordinator');
  });
  afterAll(async () => {
    await h?.close();
  });

  let memorialId: string;

  it('the service overseer gets it, due three weeks before', async () => {
    memorialId = await event({ type: 'memorial', title: 'Вечеря', date: DATE });
    // A campaign far from this Memorial is not its campaign.
    const summer = await campaign(add(DATE, -70), add(DATE, -50));

    expect(await sync()).toBe(1);
    const [t] = await tasks();
    const due = add(DATE, -MEMORIAL_CAMPAIGN_DUE_DAYS);
    expect([t.status, t.kind_period, t.due_date]).toEqual([
      'open',
      DATE,
      due < today ? today : due,
    ]);
    expect(await assignees(t.id)).toEqual([{ publisher_id: overseerCard }]);
    // Once raised, never twice.
    expect(await sync()).toBe(0);
    await remove(summer);
  });

  let campaignId: string;

  it('closes itself once the campaign is created', async () => {
    campaignId = await campaign(add(DATE, -21), DATE);
    await sync();
    const [t] = await tasks();
    expect([t.status, t.done_by_id]).toEqual(['done', null]);
  });

  it('opens again when the campaign is taken away', async () => {
    await remove(campaignId);
    await sync();
    expect((await tasks())[0].status).toBe('open');
  });

  it('closed by hand, it stays closed', async () => {
    const [t] = await tasks();
    await h.sql(
      `UPDATE elder_tasks SET status = 'done', done_at = now(), done_by_id = $2 WHERE id = $1`,
      [t.id, overseerCard],
    );
    await sync();
    expect((await tasks())[0].status).toBe('done');
    await h.sql(`DELETE FROM elder_tasks WHERE id = $1`, [t.id]);
    await h.sql(
      `DELETE FROM elder_task_calendar_log WHERE congregation_id = $1 AND kind = 'memorial_campaign'`,
      [tenant],
    );
  });

  it('is not raised at all when the campaign is already there', async () => {
    const early = await campaign(add(DATE, -40), DATE);
    expect(await sync()).toBe(0);
    expect(await tasks()).toEqual([]);
    await remove(early);
  });

  it('moved: the open one goes, the new day raises its own', async () => {
    expect(await sync()).toBe(1);
    const moved = add(DATE, 7);
    const r = await h
      .as('admin')
      .patch(`/special-events/${memorialId}`, { date: moved });
    expect(r.status).toBe(200);
    await sync();
    expect((await tasks()).map((t) => [t.status, t.kind_period])).toEqual([
      ['open', moved],
    ]);
    await remove(memorialId);
    await sync();
    expect(await tasks()).toEqual([]);
  });

  it('the service overseer keeps the campaign, and only the campaign', async () => {
    const svc = h.as('svc');
    // His own kind: created, changed, removed, brought back.
    const mine = await svc.post('/special-events', {
      type: 'campaign',
      title: 'Кампания',
      date: '2033-03-01',
      endDate: '2033-03-21',
    });
    expect(mine.status).toBe(201);
    const id = (mine.body as { id: string }).id;
    expect(
      (await svc.patch(`/special-events/${id}`, { endDate: '2033-03-22' }))
        .status,
    ).toBe(200);
    expect([200, 204]).toContain(
      (await svc.delete(`/special-events/${id}`)).status,
    );
    expect([200, 201]).toContain(
      (await svc.post(`/special-events/${id}/restore`, {})).status,
    );
    // Not turned into another kind.
    const turned = await svc.patch(`/special-events/${id}`, {
      type: 'memorial',
    });
    expect([turned.status, turned.body.code]).toEqual([
      403,
      'EVENT_CAMPAIGN_ONLY',
    ]);
    // No other kind of his making, and none of another's to touch.
    for (const type of [
      'memorial',
      'circuit_assembly',
      'general_cleaning',
      'other',
    ]) {
      const r = await svc.post('/special-events', {
        type,
        title: 'Чужое',
        date: '2033-04-02',
      });
      expect([type, r.status]).toEqual([type, 403]);
    }
    const theirs = await event({
      type: 'other',
      title: 'Другое',
      date: '2033-04-16',
    });
    expect(
      (await svc.patch(`/special-events/${theirs}`, { time: '11:00' })).status,
    ).toBe(403);
    expect(
      (await svc.patch(`/special-events/${theirs}`, { type: 'campaign' }))
        .status,
    ).toBe(403);
    expect((await svc.delete(`/special-events/${theirs}`)).status).toBe(403);
    // An elder with no such responsibility: nothing at all.
    const plain = await h.addPublisher({
      firstName: 'Просто',
      lastName: 'Старейшина',
      appointment: 'elder',
      baptismDate: '2000-01-01',
    });
    await h.addUser({ login: 'plain', role: 'elder', publisherId: plain });
    expect(
      (
        await h.as('plain').post('/special-events', {
          type: 'campaign',
          title: 'Кампания',
          date: '2033-05-01',
        })
      ).status,
    ).toBe(403);
  });

  it('a ministerial servant as assistant keeps campaigns, but not the 15-hour switch', async () => {
    const card = await h.addPublisher({
      firstName: 'Помощник',
      lastName: 'Служебного',
      appointment: 'ministerial_servant',
      baptismDate: '2000-01-01',
    });
    const user = await h.addUser({
      login: 'svchelp',
      role: 'ministerial_servant',
      publisherId: card,
    });
    const r = await h.as('admin').post('/responsibilities', {
      type: 'service_overseer_assistant',
      userId: user,
    });
    expect([200, 201]).toContain(r.status);
    const ms = h.as('svchelp');
    const body = {
      type: 'campaign',
      title: 'Кампания',
      date: '2034-03-01',
      endDate: '2034-03-21',
    };
    // He keeps the campaign…
    const made = await ms.post('/special-events', {
      ...body,
      auxReducedHours: false,
    });
    expect(made.status).toBe(201);
    const id = (made.body as { id: string }).id;
    // …but does not open the month to 15 hours, on creating or changing.
    const on = await ms.post('/special-events', {
      ...body,
      auxReducedHours: true,
    });
    expect([on.status, on.body.code]).toEqual([
      403,
      'EVENT_REDUCED_HOURS_ELDERS',
    ]);
    const flip = await ms.patch(`/special-events/${id}`, {
      auxReducedHours: true,
    });
    expect([flip.status, flip.body.code]).toEqual([
      403,
      'EVENT_REDUCED_HOURS_ELDERS',
    ]);
    // An elder turns it on; the assistant's form, sending it back as it is,
    // still saves — and may not turn it off.
    expect(
      (
        await h
          .as('svc')
          .patch(`/special-events/${id}`, { auxReducedHours: true })
      ).status,
    ).toBe(200);
    expect(
      (
        await ms.patch(`/special-events/${id}`, {
          endDate: '2034-03-22',
          auxReducedHours: true,
        })
      ).status,
    ).toBe(200);
    expect(
      (await ms.patch(`/special-events/${id}`, { auxReducedHours: false }))
        .status,
    ).toBe(403);
    // Off again, for the cases after this one.
    const off = await h
      .as('admin')
      .delete(`/responsibilities/service_overseer_assistant/${user}`);
    expect([200, 204]).toContain(off.status);
  });

  it('holding two narrow rights, he is told both kinds he keeps', async () => {
    // The service overseer is also the cleaning coordinator.
    const r = await h.as('admin').post('/responsibilities', {
      type: 'cleaning_coordinator',
      userId: overseerRole,
    });
    expect([200, 201]).toContain(r.status);
    const refused = await h.as('svc').post('/special-events', {
      type: 'other',
      title: 'Чужое',
      date: '2034-09-02',
    });
    expect([refused.status, refused.body.code, refused.body.kinds]).toEqual([
      403,
      'EVENT_KINDS_ONLY',
      ['general_cleaning', 'campaign'],
    ]);
    // Both his kinds are still his.
    for (const type of ['general_cleaning', 'campaign']) {
      const made = await h.as('svc').post('/special-events', {
        type,
        title: 'Своё',
        date: '2034-09-05',
        endDate: type === 'campaign' ? '2034-09-12' : undefined,
      });
      expect([type, made.status]).toEqual([type, 201]);
    }
    const off = await h
      .as('admin')
      .delete(`/responsibilities/cleaning_coordinator/${overseerRole}`);
    expect([200, 204]).toContain(off.status);
  });

  it('with no service overseer, the body coordinator gets it — not his assistant', async () => {
    const r = await h
      .as('admin')
      .delete(`/responsibilities/service_overseer/${overseerRole}`);
    expect([200, 204]).toContain(r.status);
    // His assistant may not make a campaign: a task he cannot do is no help.
    const helper = await h.addPublisher({
      firstName: 'Помощник',
      lastName: 'Координатора',
      appointment: 'elder',
      baptismDate: '2000-01-01',
    });
    await appoint('coordhelp', helper, 'body_coordinator_assistant');
    await event({ type: 'memorial', title: 'Вечеря', date: add(DATE, 3) });
    expect(await sync()).toBe(1);
    const [t] = await tasks();
    expect(await assignees(t.id)).toEqual([{ publisher_id: coordCard }]);
  });

  it('a campaign begun before the six weeks and still running is the one', async () => {
    const M = add(DATE, 3);
    const [before] = (await tasks()).filter((t) => t.kind_period === M);
    expect(before.status).toBe('open');
    // Starts seven weeks before, runs up to the evening.
    await campaign(add(M, -49), M);
    await sync();
    const [after] = (await tasks()).filter((t) => t.kind_period === M);
    expect(after.status).toBe('done');
  });

  it('the 15-hour switch is journalled; a second removal does nothing', async () => {
    const id = await event({
      type: 'campaign',
      title: 'Кампания',
      date: '2034-06-01',
      endDate: '2034-06-21',
    });
    const on = await h
      .as('admin')
      .patch(`/special-events/${id}`, { auxReducedHours: true });
    expect(on.status).toBe(200);
    const journal = await h
      .as('admin')
      .get('/journal?entityType=special_event&limit=50');
    expect(journal.status).toBe(200);
    expect(JSON.stringify(journal.body)).toContain('auxReducedHours');

    const count = async () =>
      Number(
        (
          await h.sql<{ n: string }>(
            `SELECT count(*) AS n FROM audit_logs
              WHERE entity_type = 'special_event' AND entity_id = $1 AND action = 'DELETE'`,
            [id],
          )
        )[0].n,
      );
    await remove(id);
    expect(await count()).toBe(1);
    await remove(id);
    expect(await count()).toBe(1);
  });
});
