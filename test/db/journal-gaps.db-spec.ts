import { Harness, startHarness } from './harness';

/**
 * What used to happen in silence (R-05, 28 December 2026): each step is done
 * through the server, and the journal is then asked for it.
 */
describe('journal: nothing changes in silence (real database)', () => {
  let h: Harness;
  let tenant: string;
  let anna: string;
  let paul: string;

  type Entry = {
    id: string;
    canRevert: boolean;
    entityType: string;
    entityId: string;
    action: string;
    source: string;
    changedFields: string[];
    subject: { id: string } | null;
    actor: { name: string | null } | null;
    before: Record<string, unknown> | null;
    detail: Record<string, unknown> | null;
    context: { title?: string } | null;
  };
  const all = async (query = ''): Promise<Entry[]> =>
    (
      (await h.as('admin').get(`/journal?limit=200${query}`)).body as {
        items: Entry[];
      }
    ).items;
  /** The entries written while `step` ran, oldest first. */
  const during = async (step: () => Promise<unknown>): Promise<Entry[]> => {
    const [{ n }] = await h.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_logs`,
    );
    await step();
    const [{ m }] = await h.sql<{ m: number }>(
      `SELECT count(*)::int AS m FROM audit_logs`,
    );
    return m === n ? [] : (await all()).slice(0, m - n).reverse();
  };
  const ok = async (p: Promise<{ status: number; body: unknown }>) => {
    const r = await p;
    if (r.status >= 300) throw new Error(JSON.stringify(r.body));
    return r.body as Record<string, never> & { id: string };
  };
  const admin = () => h.as('admin');

  beforeAll(async () => {
    h = await startHarness();
    [{ id: tenant }] = await h.sql<{ id: string }>(
      `SELECT id FROM congregations LIMIT 1`,
    );
    const person = (firstName: string, lastName: string) =>
      h.addPublisher({
        firstName,
        lastName,
        baptismDate: '2000-01-01',
        appointment: 'elder',
        gender: 'brother',
      });
    anna = await person('Анатолий', 'Тихий');
    paul = await person('Павел', 'Молчаливый');
    await h.sql(
      `INSERT INTO meeting_settings (congregation_id, effective_from, midweek_dow, midweek_time, weekend_dow, weekend_time, address, microphone_slots)
       VALUES ($1, '2020-01-01', 3, '19:00', 7, '10:00', 'Saal', 2)`,
      [tenant],
    );
  });
  afterAll(async () => {
    await h?.close();
  });

  it('people moved into a group and out of it, each by name', async () => {
    const [{ id: group }] = await h.sql<{ id: string }>(
      `INSERT INTO service_groups (congregation_id, name) VALUES ($1, 'Тихая') RETURNING id`,
      [tenant],
    );
    const into = await during(() =>
      ok(
        admin().post(`/service-groups/${group}/publishers`, {
          publisherIds: [anna, paul],
        }),
      ),
    );
    expect(into.map((e) => e.subject?.id).sort()).toEqual([anna, paul].sort());
    expect(into[0]).toMatchObject({
      entityType: 'publisher',
      changedFields: ['serviceGroupId'],
      detail: { serviceGroupId: group },
    });
    const out = () =>
      admin().delete(`/service-groups/${group}/publishers/${anna}`);
    expect(await during(() => ok(out()))).toMatchObject([
      { subject: { id: anna }, before: { serviceGroupId: group } },
    ]);
    // Not in it any more: nothing changed, nothing said.
    expect(await during(() => ok(out()))).toEqual([]);
  });

  it('the address of an account, and a password set by a code — never the values', async () => {
    const card = await h.addPublisher({
      firstName: 'Вход',
      lastName: 'Тайный',
    });
    const user = await h.addUser({
      login: 'secret.login',
      role: 'publisher',
      publisherId: card,
    });
    const mail = await during(() =>
      ok(
        admin().patch(`/publishers/${card}/access`, {
          email: 'new.address@example.invalid',
        }),
      ),
    );
    expect(mail).toMatchObject([
      { entityType: 'user', entityId: user, changedFields: ['email'] },
    ]);
    expect(JSON.stringify(mail)).not.toContain('new.address');
    let code = '';
    const invited = await during(async () => {
      code = (
        (await ok(
          admin().post(`/publishers/${card}/access/resend-invite`, {}),
        )) as unknown as { inviteCode: string }
      ).inviteCode;
    });
    expect(invited).toMatchObject([{ detail: { invitation: 'issued' } }]);
    expect(JSON.stringify(invited)).not.toContain(code);
    const set = await during(() =>
      ok(
        h.as(null).post('/auth/invite/redeem', {
          code,
          password: 'Quite-New-Pass-77!',
        }),
      ),
    );
    expect(
      set.filter((e) => e.changedFields[0] === 'passwordHash'),
    ).toMatchObject([{ entityId: user, source: 'user' }]);
    expect(JSON.stringify(set)).not.toContain('Quite-New');
  });

  it('a new person’s card, by whoever made it, without his contacts', async () => {
    const lines = await during(() =>
      h.addPublisher({
        firstName: 'Новый',
        lastName: 'Человек',
        mobilePhone: '+49 170 0000001',
      }),
    );
    const made = lines.find((e) => e.action === 'CREATE');
    expect(made).toMatchObject({
      entityType: 'publisher',
      source: 'user',
      detail: { lastName: 'Человек', firstName: 'Новый' },
    });
    expect(JSON.stringify(lines)).not.toContain('0000001');
  });

  it('a month of reports closed and opened again', async () => {
    const press = (what: string) =>
      during(() =>
        ok(
          admin().post(`/service-reports/${what}`, {
            reportMonth: '2026-09-01',
          }),
        ),
      );
    const of = (lines: Entry[]) =>
      lines.filter((e) => e.entityType === 'report_month').map((e) => e.detail);
    expect(of(await press('close'))).toEqual([
      { reportMonth: '2026-09-01', monthState: 'closed' },
    ]);
    expect(of(await press('reopen'))).toEqual([
      { reportMonth: '2026-09-01', monthState: 'reopened' },
    ]);
    // Open already: nothing done, nothing said.
    expect(of(await press('reopen'))).toEqual([]);
  });

  it('contacts confirmed', async () => {
    expect(
      await during(() =>
        ok(admin().post(`/publishers/${anna}/contacts/confirm`, {})),
      ),
    ).toMatchObject([
      { subject: { id: anna }, detail: { contactsConfirmed: true } },
    ]);
  });

  it('the prayer that follows the chairman, as the app’s own step', async () => {
    await h.sql(
      `UPDATE congregations SET assignment_automation_enabled = true`,
    );
    await h.sql(
      `UPDATE publishers SET capabilities = capabilities || '{"midweek_closing_prayer":true,"midweek_chairman":true,"midweek_opening_prayer":true}'::jsonb WHERE id = $1`,
      [anna],
    );
    const made: Record<string, string> = {};
    for (const partKey of ['midweek_chairman', 'midweek_closing_prayer']) {
      made[partKey] = (
        await ok(
          admin().post('/assignments', {
            weekStartDate: '2099-08-03',
            eventType: 'midweek',
            partKey,
          }),
        )
      ).id;
    }
    const lines = await during(() =>
      ok(
        admin().patch(`/assignments/${made.midweek_chairman}`, {
          publisherId: anna,
        }),
      ),
    );
    const of = (id: string) => lines.find((e) => e.entityId === id);
    expect(of(made.midweek_chairman)?.source).toBe('user');
    expect(of(made.midweek_closing_prayer)).toMatchObject({
      source: 'computed',
      subject: { id: anna },
      changedFields: ['publisherId'],
    });
    // A part taken away and brought back: both are told.
    const id = made.midweek_chairman;
    expect(
      (await during(() => ok(admin().delete(`/assignments/${id}`)))).map(
        (e) => e.action,
      ),
    ).toEqual(['DELETE']);
    expect(
      (
        await during(() => ok(admin().post(`/assignments/${id}/restore`, {})))
      ).map((e) => [e.action, e.subject?.id]),
    ).toEqual([['RESTORE', anna]]);
  });

  it('a visit: the week arranged for it and given back, and whoever lost his place', async () => {
    const week = '2099-09-07';
    for (const [eventType, partKey, who] of [
      ['midweek', 'cbs_conductor', anna],
      ['weekend', 'public_talk_speaker', paul],
      ['weekend', 'watchtower_conductor', null],
    ] as const) {
      await h.sql(
        `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, part_order, publisher_id, status)
         VALUES ($1, $2, $3, $4, 5, $5, 'draft')`,
        [tenant, week, eventType, partKey, who],
      );
    }
    let visit = '';
    const came = await during(async () => {
      visit = (
        await ok(
          admin().post('/special-events', {
            type: 'circuit_overseer_visit',
            title: 'Визит',
            date: '2099-09-08',
            endDate: '2099-09-13',
            coFirstName: 'Пётр',
            coLastName: 'Районный',
          }),
        )
      ).id;
    });
    const programme = (lines: Entry[]) =>
      lines.filter((e) => e.entityType === 'assignment');
    expect(programme(came).every((e) => e.source === 'computed')).toBe(true);
    expect(programme(came).find((e) => e.detail?.visitProgramme)).toMatchObject(
      {
        entityId: visit,
        detail: { weekStartDate: week, visitProgramme: 'arranged' },
      },
    );
    const talk = programme(came).find((e) => e.subject?.id === paul);
    expect(talk?.changedFields).toEqual(
      expect.arrayContaining(['publisherId', 'speakerName']),
    );
    expect(talk?.detail?.speakerName).toBe('Пётр Районный');
    const gone = await during(() =>
      ok(admin().delete(`/special-events/${visit}`)),
    );
    expect(
      programme(gone).find((e) => e.detail?.visitProgramme)?.detail,
    ).toMatchObject({ visitProgramme: 'given_back' });
    expect(
      programme(gone).some(
        (e) => e.subject?.id === paul && e.detail?.publisherId === paul,
      ),
    ).toBe(true);
  });

  it('a talk arranged by the coordinator reaches the programme with a line', async () => {
    const week = '2099-10-05';
    const [{ id: slot }] = await h.sql<{ id: string }>(
      `INSERT INTO assignments (congregation_id, week_start_date, event_type, part_key, part_order, status)
       VALUES ($1, $2, 'weekend', 'public_talk_speaker', 5, 'draft') RETURNING id`,
      [tenant, week],
    );
    const lines = await during(() =>
      ok(
        admin().post('/talk-exchange', {
          direction: 'incoming',
          date: '2099-10-11',
          publisherId: paul,
        }),
      ),
    );
    const followed = lines.filter((e) => e.entityId === slot);
    expect(followed).toMatchObject([
      { source: 'computed', subject: { id: paul }, canRevert: false },
    ]);
    // Put back alone it would stand against the coordinator's entry.
    const back = await admin().post(`/journal/${followed[0].id}/revert`, {});
    expect(back.status).toBeGreaterThanOrEqual(400);
    const [{ who }] = await h.sql<{ who: string }>(
      `SELECT publisher_id AS who FROM assignments WHERE id = $1`,
      [slot],
    );
    expect(who).toBe(paul);
  });

  it('a trip with a talk: the absence it makes and takes away', async () => {
    let trip = '';
    const made = await during(async () => {
      const [{ id: host }] = await h.sql<{ id: string }>(
        `INSERT INTO external_congregations (congregation_id, name) VALUES ($1, 'Nord') RETURNING id`,
        [tenant],
      );
      trip = (
        await ok(
          admin().post('/talk-exchange', {
            direction: 'outgoing',
            date: '2099-10-25',
            publisherId: anna,
            hostCongregationId: host,
          }),
        )
      ).id;
    });
    const away = (lines: Entry[]) =>
      lines.filter((e) => e.entityType === 'absence');
    expect(away(made)).toMatchObject([
      { action: 'CREATE', source: 'computed', subject: { id: anna } },
    ]);
    const gone = await during(() =>
      ok(admin().delete(`/talk-exchange/${trip}`)),
    );
    // It comes back with its trip, never alone.
    expect(away(gone)).toMatchObject([
      { action: 'DELETE', source: 'computed', canRevert: false },
    ]);
  });

  it('a new place on the sheet with a brother on it, and the Memorial’s theme', async () => {
    expect(
      await during(() =>
        ok(
          admin().post('/duties/custom', {
            weekStartDate: '2099-08-03',
            eventType: 'midweek',
            customLabel: 'Гардероб',
            publisherId: paul,
          }),
        ),
      ),
    ).toMatchObject([
      {
        entityType: 'duty',
        action: 'CREATE',
        subject: { id: paul },
        detail: { label: 'Гардероб' },
      },
    ]);
    const [{ id }] = await h.sql<{ id: string }>(
      `INSERT INTO special_events (congregation_id, title, type, date) VALUES ($1, 'Вечеря', 'memorial', '2099-04-05') RETURNING id`,
      [tenant],
    );
    expect(
      await during(() =>
        ok(admin().patch(`/memorial/${id}/theme`, { theme: 'Тема' })),
      ),
    ).toMatchObject([{ detail: { memorialTheme: 'Тема' } }]);
  });

  it('the overseer’s timetable: people and places, but nothing of a shepherding call', async () => {
    const [{ id: visit }] = await h.sql<{ id: string }>(
      `INSERT INTO special_events (congregation_id, title, type, date, end_date, co_first_name, co_last_name)
       VALUES ($1, 'Визит', 'circuit_overseer_visit', '2099-11-17', '2099-11-22', 'Пётр', 'Районный') RETURNING id`,
      [tenant],
    );
    // Shepherding calls are planned by elders only.
    const planner = await h.addUser({
      login: 'quiet.planner',
      role: 'elder',
      publisherId: paul,
    });
    await h.sql(
      `INSERT INTO responsibilities (congregation_id, type, user_id) VALUES ($1, 'service_overseer', $2)`,
      [tenant, planner],
    );
    const add = (body: Record<string, unknown>) =>
      during(() =>
        ok(
          h.as('quiet.planner').post('/co-visit-items', {
            specialEventId: visit,
            itemDate: '2099-11-18',
            startTime: '10:00',
            ...body,
          }),
        ),
      );
    const lunch = await add({ kind: 'lunch', assigneePublisherId: anna });
    expect(lunch).toMatchObject([
      { entityType: 'co_visit_item', action: 'CREATE', subject: { id: anna } },
    ]);
    const changed = await during(() =>
      ok(
        admin().patch(`/co-visit-items/${lunch[0].entityId}`, {
          assigneePublisherId: paul,
          note: 'Тихое слово',
        }),
      ),
    );
    expect(changed).toMatchObject([
      {
        before: { assigneePublisherId: anna },
        detail: { assigneePublisherId: paul },
      },
    ]);
    // The mark must never be written back over the note.
    expect(changed[0].canRevert).toBe(false);
    const call = await add({
      kind: 'pastoral',
      assigneePublisherId: anna,
      placeText: 'Geheimweg 9',
      assigneeText: 'семья Тайных',
      note: 'Тихое слово',
    });
    expect(call).toMatchObject([{ action: 'CREATE', subject: null }]);
    expect(JSON.stringify([changed, call])).not.toMatch(
      /Geheimweg|Тайных|Тихое/,
    );
    expect(JSON.stringify(call)).not.toContain(anna);
    // Turned into a lunch it keeps the address, and the journal still does
    // not say it — not on the old line, not when the place changes.
    const at = `/co-visit-items/${call[0].entityId}`;
    const turned = await during(async () => {
      await ok(h.as('quiet.planner').patch(at, { kind: 'lunch' }));
      await ok(h.as('quiet.planner').patch(at, { placeText: 'Saal' }));
      await ok(h.as('quiet.planner').delete(at));
    });
    expect(turned.map((e) => e.action)).toEqual(['UPDATE', 'UPDATE', 'DELETE']);
    expect(JSON.stringify(await all())).not.toContain('Geheimweg 9');
  });

  it('songs, talks, the month’s theme and the number of microphones', async () => {
    const song = await during(() =>
      ok(admin().post('/songs', { number: 990, title: 'Тестовая' })),
    );
    expect(song).toMatchObject([
      {
        entityType: 'song',
        action: 'CREATE',
        context: { title: '№ 990. Тестовая' },
      },
    ]);
    const id = song[0].entityId;
    expect(
      await during(() => ok(admin().patch(`/songs/${id}`, { title: 'Иная' }))),
    ).toMatchObject([
      { before: { title: 'Тестовая' }, detail: { title: 'Иная' } },
    ]);
    expect(
      await during(() => ok(admin().delete(`/songs/${id}`))),
    ).toMatchObject([{ changedFields: ['isActive'] }]);
    const talk = await during(() =>
      ok(admin().post('/public-talks', { number: 990, title: 'Речь' })),
    );
    expect(talk).toMatchObject([
      { entityType: 'public_talk_catalog', action: 'CREATE' },
    ]);
    const theme = (text: string) =>
      during(() =>
        ok(
          admin().put('/field-service-month-themes', {
            year: 2099,
            month: 3,
            theme: text,
          }),
        ),
      );
    expect(await theme('Одна')).toMatchObject([
      { action: 'CREATE', detail: { year: 2099, month: 3, theme: 'Одна' } },
    ]);
    expect(await theme('Другая')).toMatchObject([
      { action: 'UPDATE', detail: { theme: 'Другая', was: 'Одна' } },
    ]);
    expect(await theme('Другая')).toEqual([]);
    expect(await theme('')).toMatchObject([{ action: 'DELETE' }]);
    expect(
      await during(() =>
        ok(admin().patch('/duties/microphone-slots', { microphoneSlots: 3 })),
      ),
    ).toMatchObject([
      { before: { microphoneSlots: 2 }, detail: { microphoneSlots: 3 } },
    ]);
  });

  it('an elders’ meeting: when, where and who prays; of its note only that it changed', async () => {
    const made = await during(() =>
      ok(
        admin().post('/tasks/meetings', {
          date: '2099-11-04',
          startTime: '19:00',
          placeText: 'bei Familie Beispiel, Geheimweg 3',
          note: 'Тайное слово',
          openingPrayerPublisherId: anna,
        }),
      ),
    );
    expect(made).toMatchObject([
      {
        entityType: 'elders_meeting',
        action: 'CREATE',
        detail: { openingPrayerPublisherId: anna },
      },
    ]);
    const id = made[0].entityId;
    const changed = await during(() =>
      ok(
        admin().patch(`/tasks/meetings/${id}`, {
          startTime: '18:30',
          note: 'Иное тайное слово',
        }),
      ),
    );
    expect(changed[0].changedFields.sort()).toEqual(['note', 'startTime']);
    const approved = await during(() =>
      ok(admin().post(`/tasks/meetings/${id}/approve`, {})),
    );
    expect(approved).toMatchObject([{ detail: { approved: true } }]);
    // Such a meeting is often at somebody's home.
    expect(JSON.stringify([made, changed, approved])).not.toMatch(
      /айное|Geheimweg/,
    );
  });

  it('helpers of the pioneer school, all the way round', async () => {
    const made = await during(() =>
      ok(
        admin().post('/pioneer-school/helpers', {
          firstName: 'Гость',
          lastName: 'Помощник',
          congregationName: 'Nord',
        }),
      ),
    );
    expect(made).toMatchObject([
      { entityType: 'pioneer_school_helper', action: 'CREATE' },
    ]);
    const at = `/pioneer-school/helpers/${made[0].entityId}`;
    expect(
      await during(() => ok(admin().patch(at, { congregationName: 'Süd' }))),
    ).toMatchObject([
      {
        before: { congregationName: 'Nord' },
        detail: { congregationName: 'Süd' },
      },
    ]);
    // He held no place, and his removal used to go unsaid for that.
    expect(await during(() => ok(admin().delete(at)))).toMatchObject([
      { action: 'DELETE', detail: { name: 'Гость Помощник' } },
    ]);
    expect(
      await during(() => ok(admin().post(`${at}/restore`, {}))),
    ).toMatchObject([{ action: 'RESTORE' }]);
  });

  it('where the overseer stays: the family, and the address only as changed', async () => {
    const [{ id }] = await h.sql<{ id: string }>(
      `INSERT INTO special_events (congregation_id, title, type, date, end_date, co_first_name, co_last_name)
       VALUES ($1, 'Визит', 'circuit_overseer_visit', '2099-12-01', '2099-12-06', 'Пётр', 'Районный') RETURNING id`,
      [tenant],
    );
    const lines = await during(() =>
      ok(
        admin().patch(`/special-events/${id}/accommodation`, {
          coAccommodationPublisherId: anna,
          coAccommodationAddress: 'Geheimweg 7',
        }),
      ),
    );
    expect(lines).toMatchObject([
      {
        entityType: 'special_event',
        subject: { id: anna },
        detail: { coAccommodationPublisherId: anna },
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain('Geheimweg');
  });
});
