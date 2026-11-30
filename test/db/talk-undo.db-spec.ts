import { Harness, startHarness } from './harness';

/**
 * «Отменить» after deleting in the talk coordinator's journal and directory
 * (30 November 2026): the entry comes back with everything its deletion took
 * — the trip's absence, the guest's place in the programme — and the people
 * told of the deletion hear it stands again.
 */
describe('undoing a deletion in the talk exchange (real database)', () => {
  let h: Harness;
  let brother = '';
  let brotherUser = '';
  let coordUser = '';

  /** The Monday n weeks from now. */
  const monday = (weeksAhead: number): string => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 7 * weeksAhead);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const addDays = (iso: string, n: number) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const outbox = (userId: string, like: string) =>
    h.sql<{ key: string; title: string }>(
      `SELECT dedupe_key AS key, title FROM notification_outbox
        WHERE user_id = $1 AND dedupe_key LIKE $2 ORDER BY created_at`,
      [userId, like],
    );

  beforeAll(async () => {
    h = await startHarness();
    brother = await h.addPublisher({
      firstName: 'Докладчик',
      lastName: 'Наш',
      appointment: 'elder',
      baptismDate: '2000-01-01',
    });
    brotherUser = await h.addUser({
      login: 'tospeak',
      role: 'elder',
      publisherId: brother,
    });
    const coord = await h.addPublisher({
      firstName: 'Координатор',
      lastName: 'Речей',
      appointment: 'elder',
      baptismDate: '2000-01-01',
    });
    coordUser = await h.addUser({
      login: 'talkcoord',
      role: 'elder',
      publisherId: coord,
    });
    const r = await h.as('admin').post('/responsibilities', {
      type: 'public_talk_coordinator',
      userId: coordUser,
    });
    expect([200, 201]).toContain(r.status);
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a trip comes back with its absence; the brother and the coordinator are told', async () => {
    const date = addDays(monday(6), 6);
    const made = await h.as('admin').post('/talk-exchange', {
      direction: 'outgoing',
      date,
      publisherId: brother,
      speakerCongregation: 'Соседнее',
    });
    expect(made.status).toBe(201);
    const id = (made.body as { id: string }).id;
    const [{ absence }] = await h.sql<{ absence: string | null }>(
      `SELECT linked_absence_id AS absence FROM talk_exchange WHERE id = $1`,
      [id],
    );
    expect(absence).not.toBeNull();

    expect((await h.as('admin').delete(`/talk-exchange/${id}`)).status).toBe(
      204,
    );
    const gone = await h.sql<{ deleted: boolean }>(
      `SELECT deleted_at IS NOT NULL AS deleted FROM absences WHERE id = $1`,
      [absence],
    );
    expect(gone).toEqual([{ deleted: true }]);
    expect(await outbox(coordUser, 'talk-attention:deleted:%')).toHaveLength(1);

    const back = await h.as('admin').post(`/talk-exchange/${id}/restore`, {});
    expect([200, 201]).toContain(back.status);
    const rows = await h.sql<{ entry: boolean; absence: string }>(
      `SELECT te.deleted_at IS NULL AS entry, a.id AS absence
         FROM talk_exchange te JOIN absences a ON a.id = te.linked_absence_id
        WHERE te.id = $1 AND a.deleted_at IS NULL`,
      [id],
    );
    // The same absence, not a second one beside a deleted first.
    expect(rows).toEqual([{ entry: true, absence }]);
    const [{ n: absences }] = await h.sql<{ n: string }>(
      `SELECT count(*) AS n FROM absences WHERE talk_exchange_id = $1`,
      [id],
    );
    expect(Number(absences)).toBe(1);
    // Those told «удалена» hear it stands; the brother hears he goes.
    expect(await outbox(coordUser, 'talk-attention:restored:%')).toHaveLength(
      1,
    );
    const told = await outbox(brotherUser, 'outgoing-talk:%');
    // All inside ten seconds, as an undo is: each still said, the last one
    // «снова в силе» — not swallowed as a repeat of «назначена».
    expect(told.map((t) => t.key.split(':')[2])).toEqual([
      'assigned',
      'cancelled',
      'restored',
    ]);
    // Journalled as a restore.
    const [{ n }] = await h.sql<{ n: string }>(
      `SELECT count(*) AS n FROM audit_logs WHERE entity_id = $1 AND action = 'RESTORE'`,
      [id],
    );
    expect(Number(n)).toBe(1);
    // Twice is once.
    expect(
      (await h.as('admin').post(`/talk-exchange/${id}/restore`, {})).status,
    ).toBeLessThan(300);
    expect(await outbox(coordUser, 'talk-attention:restored:%')).toHaveLength(
      1,
    );
  });

  it('deleted again after an undo: everybody is told again', async () => {
    const made = await h.as('admin').post('/talk-exchange', {
      direction: 'outgoing',
      date: addDays(monday(7), 6),
      publisherId: brother,
      speakerCongregation: 'Другое',
    });
    const id = (made.body as { id: string }).id;
    await h.as('admin').delete(`/talk-exchange/${id}`);
    await h.as('admin').post(`/talk-exchange/${id}/restore`, {});
    await h.as('admin').delete(`/talk-exchange/${id}`);
    expect(
      await outbox(coordUser, `talk-attention:deleted:${id}%`),
    ).toHaveLength(2);
    const last = (await outbox(brotherUser, `outgoing-talk:${id}:%`)).map(
      (t) => t.key.split(':')[2],
    );
    expect(last).toEqual(['assigned', 'cancelled', 'restored', 'cancelled']);
  });

  it('an entry put away by the application, not deleted, does not come back', async () => {
    const made = await h.as('admin').post('/talk-exchange', {
      direction: 'incoming',
      date: addDays(monday(18), 6),
      speakerName: 'Отложенный Гость',
    });
    const id = (made.body as { id: string }).id;
    // As a circuit visit or a moved week puts it away: no «удалено» journalled.
    await h.sql(`UPDATE talk_exchange SET deleted_at = now() WHERE id = $1`, [
      id,
    ]);
    const back = await h.as('admin').post(`/talk-exchange/${id}/restore`, {});
    expect([back.status, back.body.code]).toEqual([409, 'TALK_NOT_RESTORABLE']);
  });

  it('an entry the programme took away is the application’s step: no undo', async () => {
    const week = monday(21);
    const line = await h.as('admin').post('/assignments', {
      weekStartDate: week,
      eventType: 'weekend',
      partKey: 'public_talk_speaker',
    });
    const slot = (line.body as { id: string }).id;
    await h
      .as('admin')
      .patch(`/assignments/${slot}`, { speakerName: 'Гость Из Программы' });
    const [{ id }] = await h.sql<{ id: string }>(
      `SELECT id FROM talk_exchange WHERE speaker_name = 'Гость Из Программы'`,
    );
    // The name taken out of the programme: the mirror takes the entry away.
    await h.as('admin').patch(`/assignments/${slot}`, { speakerName: null });
    const [{ deleted, source }] = await h.sql<{
      deleted: boolean;
      source: string;
    }>(
      `SELECT te.deleted_at IS NOT NULL AS deleted,
              (SELECT source FROM audit_logs WHERE entity_id = te.id AND action = 'DELETE'
                ORDER BY created_at DESC LIMIT 1) AS source
         FROM talk_exchange te WHERE te.id = $1`,
      [id],
    );
    expect([deleted, source]).toEqual([true, 'system']);
    const back = await h.as('admin').post(`/talk-exchange/${id}/restore`, {});
    expect([back.status, back.body.code]).toEqual([409, 'TALK_NOT_RESTORABLE']);
  });

  it('a guest comes back into the weekend programme', async () => {
    const week = monday(9);
    const date = addDays(week, 6);
    // The weekend's programme has its talk line (the journal fills it).
    const line = await h.as('admin').post('/assignments', {
      weekStartDate: week,
      eventType: 'weekend',
      partKey: 'public_talk_speaker',
    });
    expect(line.status).toBe(201);
    const made = await h.as('admin').post('/talk-exchange', {
      direction: 'incoming',
      date,
      speakerName: 'Гость Приезжий',
      speakerCongregation: 'Соседнее',
      specialTheme: 'Особая тема',
    });
    expect(made.status).toBe(201);
    const id = (made.body as { id: string }).id;
    const slot = () =>
      h.sql<{ name: string | null }>(
        `SELECT speaker_name AS name FROM assignments
          WHERE week_start_date = $1 AND event_type = 'weekend'
            AND part_key = 'public_talk_speaker' AND deleted_at IS NULL`,
        [week],
      );
    expect((await slot()).map((s) => s.name)).toEqual(['Гость Приезжий']);
    await h.as('admin').delete(`/talk-exchange/${id}`);
    expect((await slot()).map((s) => s.name ?? null)).not.toContain(
      'Гость Приезжий',
    );
    const back = await h.as('admin').post(`/talk-exchange/${id}/restore`, {});
    expect([200, 201]).toContain(back.status);
    expect((await slot()).map((s) => s.name)).toEqual(['Гость Приезжий']);
  });

  it('a weekend taken by another visit since: refused, the entry stays away', async () => {
    const date = addDays(monday(12), 6);
    const first = await h.as('admin').post('/talk-exchange', {
      direction: 'incoming',
      date,
      speakerName: 'Первый Гость',
    });
    const id = (first.body as { id: string }).id;
    await h.as('admin').delete(`/talk-exchange/${id}`);
    const second = await h.as('admin').post('/talk-exchange', {
      direction: 'incoming',
      date,
      speakerName: 'Второй Гость',
    });
    expect(second.status).toBe(201);
    const back = await h.as('admin').post(`/talk-exchange/${id}/restore`, {});
    expect([back.status, back.body.code]).toEqual([400, 'TALK_WEEK_TAKEN']);
    const [{ deleted }] = await h.sql<{ deleted: boolean }>(
      `SELECT deleted_at IS NOT NULL AS deleted FROM talk_exchange WHERE id = $1`,
      [id],
    );
    expect(deleted).toBe(true);
  });

  it('only those who keep the exchange may undo; a speaker card comes back too', async () => {
    const made = await h.as('admin').post('/talk-exchange', {
      direction: 'incoming',
      date: addDays(monday(15), 6),
      speakerName: 'Ещё Гость',
    });
    const id = (made.body as { id: string }).id;
    await h.as('admin').delete(`/talk-exchange/${id}`);
    expect(
      (await h.as('tospeak').post(`/talk-exchange/${id}/restore`, {})).status,
    ).toBe(403);

    const card = await h.as('admin').post('/visiting-speakers', {
      firstName: 'Карл',
      lastName: 'Справочный',
    });
    expect([200, 201]).toContain(card.status);
    const cardId = (card.body as { id: string }).id;
    await h.as('admin').delete(`/visiting-speakers/${cardId}`);
    expect(
      (await h.as('tospeak').post(`/visiting-speakers/${cardId}/restore`, {}))
        .status,
    ).toBe(403);
    const back = await h
      .as('admin')
      .post(`/visiting-speakers/${cardId}/restore`, {});
    expect([200, 201]).toContain(back.status);
    const [{ deleted }] = await h.sql<{ deleted: boolean }>(
      `SELECT deleted_at IS NOT NULL AS deleted FROM visiting_speakers WHERE id = $1`,
      [cardId],
    );
    expect(deleted).toBe(false);
  });
});
