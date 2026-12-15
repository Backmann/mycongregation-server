import { Harness, startHarness } from './harness';

/**
 * A special meeting of a branch representative's visit (special-events
 * R-12, 10 December 2026): a child of the visit, written by the body
 * coordinator, with a programme of its own (chairman, songs, prayers, the
 * talk, an interpreter when translated), duties at the weekend places, and
 * its attendance kept apart from the S-3 unless it takes the place of one
 * of the week's meetings.
 */
describe('a special meeting of a branch visit', () => {
  let h: Harness;
  const today = new Date().toISOString().slice(0, 10);
  const add = (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const monday = (d: string) =>
    add(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
  // A visit four weeks ahead, Friday to Sunday; the meeting on the Saturday.
  const W = add(monday(today), 28);
  const FRI = add(W, 4);
  const SAT = add(W, 5);
  const SUN = add(W, 6);
  // Two visits already over, for the attendance.
  const P1 = add(monday(today), -21);
  const P2 = add(monday(today), -14);
  let visitId: string;
  let meetingId: string;
  let coordCard: string;

  const visit = async (from: string, to: string) => {
    const r = await h.as('admin').post('/special-events', {
      type: 'branch_representative_visit',
      title: 'Визит представителя филиала',
      date: from,
      endDate: to,
    });
    if (r.status !== 201) {
      throw new Error(`visit: ${r.status} ${JSON.stringify(r.body)}`);
    }
    return r.body.id as string;
  };

  beforeAll(async () => {
    h = await startHarness();
    const settings = await h.as('admin').post('/meeting-settings', {
      effectiveFrom: '2026-01-05',
      midweekDow: 3,
      midweekTime: '19:00',
      weekendDow: 7,
      weekendTime: '10:00',
      address: 'Musterstraße 1, 59065 Hamm',
      confirmPast: true,
    });
    expect([200, 201]).toContain(settings.status);
    coordCard = await h.addPublisher({
      firstName: 'Координатор',
      lastName: 'Совета',
      appointment: 'elder',
      baptismDate: '2000-01-01',
    });
    const coord = await h.addUser({
      login: 'coord',
      role: 'elder',
      publisherId: coordCard,
    });
    const r = await h
      .as('admin')
      .post('/responsibilities', { type: 'body_coordinator', userId: coord });
    expect([200, 201]).toContain(r.status);
    const pubCard = await h.addPublisher({
      firstName: 'Обычный',
      lastName: 'Возвещатель',
      baptismDate: '2010-01-01',
    });
    await h.addUser({ login: 'pub', role: 'publisher', publisherId: pubCard });
    const secCard = await h.addPublisher({
      firstName: 'Секретарь',
      lastName: 'Собрания',
      appointment: 'elder',
      baptismDate: '2000-01-01',
    });
    const sec = await h.addUser({
      login: 'sec',
      role: 'elder',
      publisherId: secCard,
    });
    const rs = await h
      .as('admin')
      .post('/responsibilities', { type: 'secretary', userId: sec });
    expect([200, 201]).toContain(rs.status);
    visitId = await visit(FRI, SUN);
  });
  afterAll(async () => {
    await h?.close();
  });

  const create = (who: string, body: Record<string, unknown>) =>
    h.as(who).post('/special-meetings', { visitId, ...body });

  it('refuses what cannot be held', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ date: add(SUN, 1), time: '16:00' }, 'SPECIAL_MEETING_OUTSIDE_VISIT'],
      [{ date: SAT, time: '16' }, 'INVALID_FIELD'],
      [
        { date: SAT, time: '16:00', elsewhere: true },
        'SPECIAL_MEETING_ADDRESS',
      ],
    ];
    for (const [body, code] of cases) {
      const r = await create('coord', body);
      expect([r.status, r.body.code]).toEqual([400, code]);
    }
    // Only a branch visit has a special meeting.
    const other = await h.as('admin').post('/special-events', {
      type: 'other',
      title: 'Другое',
      date: SAT,
    });
    const r = await h.as('coord').post('/special-meetings', {
      visitId: other.body.id,
      date: SAT,
      time: '16:00',
    });
    expect(r.body.code).toBe('SPECIAL_MEETING_PARENT');
    await h.as('admin').delete(`/special-events/${other.body.id}`);
    // Nobody wrote anything.
    const [{ n }] = await h.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM special_events WHERE type = 'special_meeting'`,
    );
    expect(n).toBe(0);
  });

  it('a publisher may not write one', async () => {
    const r = await create('pub', { date: SAT, time: '16:00' });
    expect(r.status).toBe(403);
  });

  it('the body coordinator creates it with the programme laid out', async () => {
    const r = await create('coord', {
      date: SAT,
      time: '16:00',
      translateTo: 'de',
      invitedCongregations: ['  Немецкое собрание ', 'Немецкое собрание'],
      note: 'Приглашено немецкое собрание',
    });
    expect(r.status).toBe(201);
    meetingId = r.body.event.id;
    expect(r.body.event).toMatchObject({
      type: 'special_meeting',
      parentEventId: visitId,
      replacesKind: null,
      translateTo: 'de',
      invitedCongregations: ['Немецкое собрание'],
      cleaningAfter: true,
    });
    const lines = (
      await h.sql<{ part_key: string; duration_minutes: number | null }>(
        `SELECT part_key, duration_minutes FROM memorial_items
          WHERE special_event_id = $1 AND deleted_at IS NULL ORDER BY sort_order`,
        [meetingId],
      )
    ).map((l) => [l.part_key, l.duration_minutes]);
    const keys = lines.map(([k]) => k);
    // The interpreter stands right after the talk, the talk is 45 minutes.
    expect(keys.indexOf('interpreter')).toBe(keys.indexOf('talk') + 1);
    expect(lines.find(([k]) => k === 'talk')![1]).toBe(45);
    expect(keys[0]).toBe('chairman');
    // One per visit.
    const again = await create('coord', { date: FRI, time: '18:00' });
    expect(again.body.code).toBe('SPECIAL_MEETING_EXISTS');
  });

  it('is changed only through its own door', async () => {
    const r = await h
      .as('admin')
      .patch(`/special-events/${meetingId}`, { title: 'X' });
    expect([r.status, r.body.code]).toEqual([400, 'SPECIAL_MEETING_OWN']);
    const del = await h.as('admin').delete(`/special-events/${meetingId}`);
    expect(del.body.code).toBe('SPECIAL_MEETING_OWN');
  });

  it("the meeting is everyone's at once; its programme after publication (R-13)", async () => {
    const ids = async () =>
      ((await h.as('pub').get('/special-events')).body as { id: string }[]).map(
        (e) => e.id,
      );
    expect(await ids()).toContain(meetingId);
    expect(await ids()).toContain(visitId);
    const onHome = async () =>
      (
        (await h.as('pub').get(`/me/agenda?from=${FRI}&to=${SUN}`)).body
          .items as { id: string }[]
      ).some((i) => i.id === `event:${meetingId}`);
    expect(await onHome()).toBe(true);
    // The programme is still being prepared for him.
    const sheet = await h.as('pub').get(`/memorial/${meetingId}`);
    expect([sheet.body.preparing, sheet.body.items.length]).toEqual([true, 0]);
    const pub = await h.as('coord').post(`/memorial/${meetingId}/publish`);
    expect([200, 201]).toContain(pub.status);
    expect(await ids()).toContain(meetingId);
  });

  it('on Home: my line at its own day and hour; the meeting for everyone', async () => {
    const [line] = await h.sql<{ id: string }>(
      `SELECT id FROM memorial_items WHERE special_event_id = $1 AND part_key = 'chairman'`,
      [meetingId],
    );
    const set = await h
      .as('coord')
      .patch(`/memorial/lines/${line.id}`, { publisherId: coordCard });
    expect(set.status).toBe(200);
    const mine = await h.as('coord').get(`/me/agenda?from=${FRI}&to=${SUN}`);
    expect(mine.status).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const items = mine.body.items as any[];
    const part = items.find((i) => i.id === `memorial_part:${line.id}`);
    expect(part).toMatchObject({
      date: SAT,
      start: '16:00',
      meeting: 'special',
      meetingKey: `special:${meetingId}`,
    });
    // The programme's minutes: 4+1+45+3+4+1 = 58.
    expect(part.end).toBe('16:58');
    const all = await h.as('pub').get(`/me/agenda?from=${FRI}&to=${SUN}`);
    expect(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (all.body.items as any[]).some(
        (i) => i.id === `event:${meetingId}` && i.meeting === 'special',
      ),
    ).toBe(true);
    const list = await h.as('coord').get('/me/assignments');
    expect(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (list.body.items as any[]).find(
        (i) => i.agendaId === `memorial_part:${line.id}`,
      ),
    ).toMatchObject({ eventType: 'special', date: SAT, time: '16:00' });
  });

  it('its duties are generated in its week only, at the weekend places', async () => {
    const r = await h
      .as('coord')
      .post('/duties/generate', { weekStartDate: W, eventType: 'special' });
    expect([200, 201]).toContain(r.status);
    const none = await h.as('coord').post('/duties/generate', {
      weekStartDate: add(W, 7),
      eventType: 'special',
    });
    expect(none.body.code).toBe('DUTIES_NO_SPECIAL_MEETING');
  });

  it('a brother is put on its places, told he already has a part in it', async () => {
    // Every place of the meeting answered 500 after saving (11 December
    // 2026): the check for a part asked `assignments`, whose kind has no
    // «special». The coordinator holds the chairman's line (above).
    const [place] = await h.sql<{ id: string }>(
      `SELECT id FROM duties WHERE week_start_date = $1 AND event_type = 'special'
        ORDER BY sort_order, slot_index LIMIT 1`,
      [W],
    );
    const set = await h
      .as('coord')
      .patch(`/duties/${place.id}/assign`, { publisherId: coordCard });
    expect(set.status).toBe(200);
    expect(set.body.warnings).toContain('has_program_part');
    // The month table's door goes the same way.
    const [row] = await h.sql<{ duty_type: string }>(
      `SELECT duty_type FROM duties WHERE id = $1`,
      [place.id],
    );
    const other = await h.addPublisher({
      firstName: 'Другой',
      lastName: 'Брат',
      baptismDate: '2005-01-01',
    });
    const viaMonth = await h.as('coord').post('/duties/assign-place', {
      weekStartDate: W,
      eventType: 'special',
      dutyType: row.duty_type,
      ordinal: 0,
      publisherId: other,
    });
    expect([200, 201]).toContain(viaMonth.status);
    expect(viaMonth.body.warnings).not.toContain('has_program_part');
    await h
      .as('coord')
      .patch(`/duties/${place.id}/assign`, { publisherId: null });
  });

  it("a removed meeting takes its duties off everyone's lists; back, they return", async () => {
    const [place] = await h.sql<{ id: string }>(
      `SELECT id FROM duties WHERE week_start_date = $1 AND event_type = 'special'
        ORDER BY sort_order, slot_index LIMIT 1`,
      [W],
    );
    const set = await h
      .as('coord')
      .patch(`/duties/${place.id}/assign`, { publisherId: coordCard });
    expect(set.status).toBe(200);
    const listed = async () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((await h.as('coord').get('/me/assignments')).body.items as any[]).find(
        (i) => i.agendaId === `duty:${place.id}`,
      );
    const activity = async () =>
      (
        (await h.as('coord').get(`/publisher-activity?weekStart=${W}&weeks=1`))
          .body as {
          publisherId: string;
          items: { kind: string; eventType: string }[];
        }[]
      )
        .find((p) => p.publisherId === coordCard)
        ?.items.some((i) => i.kind === 'duty' && i.eventType === 'special') ??
      false;
    // The calendar feed reads the same: since 14 December 2026 it shows a
    // place of a special meeting like the lists do, and drops it the same way.
    const inCalendar = async () =>
      (
        (await h.as('coord').get(`/me/agenda?from=${FRI}&to=${SUN}`)).body
          .items as { id: string }[]
      ).some((i) => i.id === `duty:${place.id}`);
    expect(await listed()).toMatchObject({ date: SAT, time: '16:00' });
    expect(await activity()).toBe(true);
    expect(await inCalendar()).toBe(true);
    expect(
      (await h.as('coord').delete(`/special-meetings/${meetingId}`)).status,
    ).toBeLessThan(300);
    // The place is kept for the way back, but it is nobody's task now.
    expect(await listed()).toBeUndefined();
    expect(await activity()).toBe(false);
    expect(await inCalendar()).toBe(false);
    const back = await h
      .as('coord')
      .post(`/special-meetings/${meetingId}/restore`);
    expect([200, 201]).toContain(back.status);
    expect(await listed()).toMatchObject({ date: SAT, time: '16:00' });
    expect(await activity()).toBe(true);
    expect(await inCalendar()).toBe(true);
    await h
      .as('coord')
      .patch(`/duties/${place.id}/assign`, { publisherId: null });
  });

  it('a place at an unpublished meeting is in the calendar like on the lists; removed, it goes (R-43)', async () => {
    // Independent review of R-43: the case above uses a published meeting.
    // Here the sheet is never published; the place still shows (places
    // have no draft), and a removed meeting still takes it away.
    const WK = add(W, 35);
    const v = await visit(add(WK, 4), add(WK, 6));
    const m = await h.as('coord').post('/special-meetings', {
      visitId: v,
      date: add(WK, 5),
      time: '15:00',
    });
    expect(m.status).toBe(201);
    const id = m.body.event.id as string;
    const gen = await h
      .as('coord')
      .post('/duties/generate', { weekStartDate: WK, eventType: 'special' });
    expect([200, 201]).toContain(gen.status);
    const [place] = await h.sql<{ id: string }>(
      `SELECT id FROM duties WHERE week_start_date = $1 AND event_type = 'special'
        ORDER BY sort_order, slot_index LIMIT 1`,
      [WK],
    );
    expect(
      (
        await h
          .as('coord')
          .patch(`/duties/${place.id}/assign`, { publisherId: coordCard })
      ).status,
    ).toBe(200);
    const [{ published }] = await h.sql<{ published: string | null }>(
      `SELECT memorial_published_at AS published FROM special_events WHERE id = $1`,
      [id],
    );
    expect(published).toBeNull();
    const listed = async () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((await h.as('coord').get('/me/assignments')).body.items as any[]).some(
        (i) => i.agendaId === `duty:${place.id}`,
      );
    const inCalendar = async () =>
      (
        (
          await h
            .as('coord')
            .get(`/me/agenda?from=${add(WK, 4)}&to=${add(WK, 6)}`)
        ).body.items as { id: string; start: string | null }[]
      ).find((i) => i.id === `duty:${place.id}`);
    expect(await listed()).toBe(true);
    expect(await inCalendar()).toMatchObject({ start: '15:00' });
    expect(
      (await h.as('coord').delete(`/special-meetings/${id}`)).status,
    ).toBeLessThan(300);
    expect(await listed()).toBe(false);
    expect(await inCalendar()).toBeUndefined();
    expect(
      (await h.as('coord').post(`/special-meetings/${id}/restore`)).status,
    ).toBeLessThan(300);
    expect(await listed()).toBe(true);
    expect(await inCalendar()).toMatchObject({ start: '15:00' });
    await h
      .as('coord')
      .patch(`/duties/${place.id}/assign`, { publisherId: null });
  });

  it("the programme of the week refuses the special meeting's kind instead of failing", async () => {
    // Its programme is its sheet; `assignments` cannot even hold «special»
    // (review of R-12, 12 December 2026): asked for it, both answered 500.
    const list = await h
      .as('coord')
      .get(`/assignments?weekStart=${W}&eventType=special`);
    expect(list.status).toBe(400);
    const publish = await h
      .as('coord')
      .post('/assignments/publish', { weekStartDate: W, eventType: 'special' });
    expect(publish.status).toBe(400);
  });

  it('the visit cannot shrink past its meeting', async () => {
    const r = await h
      .as('admin')
      .patch(`/special-events/${visitId}`, { date: SUN, endDate: SUN });
    expect(r.body.code).toBe('SPECIAL_MEETING_OUTSIDE_VISIT');
  });

  it('goes and comes back with its visit — only what went with it', async () => {
    const alive = async () =>
      (
        await h.sql<{ deleted: boolean }>(
          `SELECT deleted_at IS NOT NULL AS deleted FROM special_events WHERE id = $1`,
          [meetingId],
        )
      )[0].deleted === false;
    expect(
      (await h.as('admin').delete(`/special-events/${visitId}`)).status,
    ).toBeLessThan(300);
    expect(await alive()).toBe(false);
    // Its own restore is refused while the visit is gone.
    const own = await h
      .as('coord')
      .post(`/special-meetings/${meetingId}/restore`);
    expect(own.body.code).toBe('SPECIAL_MEETING_VISIT_GONE');
    await h.as('admin').post(`/special-events/${visitId}/restore`);
    expect(await alive()).toBe(true);
    // Removed on its own, it stays removed when the visit comes back.
    await h.as('coord').delete(`/special-meetings/${meetingId}`);
    await h.as('admin').delete(`/special-events/${visitId}`);
    await h.as('admin').post(`/special-events/${visitId}/restore`);
    expect(await alive()).toBe(false);
    // And comes back by its own restore.
    const back = await h
      .as('coord')
      .post(`/special-meetings/${meetingId}/restore`);
    expect([200, 201]).toContain(back.status);
    expect(await alive()).toBe(true);
  });

  it('the journal brings it back through its own restore, without a word to all', async () => {
    await h.as('coord').delete(`/special-meetings/${meetingId}`);
    const [{ id: log }] = await h.sql<{ id: string }>(
      `SELECT id FROM audit_logs WHERE entity_id = $1 AND action = 'DELETE'
        ORDER BY created_at DESC LIMIT 1`,
      [meetingId],
    );
    const plan = await h.as('admin').get(`/journal/${log}/revert`);
    expect(plan.body.supported).toBe(true);
    const outbox = async () =>
      (
        await h.sql<{ n: number }>(
          `SELECT count(*)::int AS n FROM notification_outbox`,
        )
      )[0].n;
    const before = await outbox();
    const done = await h.as('admin').post(`/journal/${log}/revert`, {});
    expect(done.status).toBe(204);
    const [{ deleted }] = await h.sql<{ deleted: boolean }>(
      `SELECT deleted_at IS NOT NULL AS deleted FROM special_events WHERE id = $1`,
      [meetingId],
    );
    expect(deleted).toBe(false);
    expect(await outbox()).toBe(before);
  });

  it('review of R-12: the doors around it', async () => {
    // Read by id like any event (R-13).
    const v2 = await visit(add(W, 18), add(W, 20));
    const m2 = await h.as('coord').post('/special-meetings', {
      visitId: v2,
      date: add(W, 19),
      time: '16:00',
    });
    expect(m2.status).toBe(201);
    const id2 = m2.body.event.id as string;
    expect((await h.as('pub').get(`/special-events/${id2}`)).status).toBe(200);
    expect((await h.as('coord').get(`/special-events/${id2}`)).status).toBe(
      200,
    );
    // Not made through the generic door.
    const direct = await h.as('admin').post('/special-events', {
      type: 'special_meeting',
      title: 'X',
      date: add(W, 19),
    });
    expect(direct.body.code).toBe('SPECIAL_MEETING_OWN');
    // The month table may fill its places before its sheet exists.
    const place = await h.as('coord').post('/duties/assign-place', {
      weekStartDate: add(W, 14),
      eventType: 'special',
      dutyType: 'attendant',
      ordinal: 0,
      publisherId: null,
    });
    expect([200, 201]).toContain(place.status);
    // The visit comes back without its meeting when the week has another.
    await h.as('admin').delete(`/special-events/${v2}`);
    const v3 = await visit(add(W, 18), add(W, 20));
    const m3 = await h.as('coord').post('/special-meetings', {
      visitId: v3,
      date: add(W, 18),
      time: '18:00',
    });
    expect(m3.status).toBe(201);
    await h.as('admin').post(`/special-events/${v2}/restore`);
    const [{ n }] = await h.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM special_events
        WHERE type = 'special_meeting' AND deleted_at IS NULL
          AND date BETWEEN $1 AND $2`,
      [add(W, 14), add(W, 20)],
    );
    expect(n).toBe(1);
  });

  it('its attendance stays out of the S-3 when it replaces nothing', async () => {
    const v = await visit(add(P1, 4), add(P1, 6));
    // Entered after the fact: the administrator only.
    const late = await h.as('coord').post('/special-meetings', {
      visitId: v,
      date: add(P1, 5),
      time: '16:00',
    });
    expect(late.body.code).toBe('SPECIAL_MEETING_LATE');
    const m = await h.as('admin').post('/special-meetings', {
      visitId: v,
      date: add(P1, 5),
      time: '16:00',
    });
    expect([m.status, m.body.code]).toEqual([201, undefined]);
    const rec = await h.as('sec').post('/meeting-attendance', {
      date: add(P1, 5),
      eventType: 'special',
      count: 140,
    });
    expect([200, 201]).toContain(rec.status);
    // The Sunday is still the weekend meeting of that week.
    const sun = await h.as('sec').post('/meeting-attendance', {
      date: add(P1, 6),
      eventType: 'weekend',
      count: 60,
    });
    expect([200, 201]).toContain(sun.status);
    const year = await yearOf(add(P1, 5));
    const month = monthOf(year, add(P1, 5));
    expect(month.specialTotal).toBe(140);
    expect(
      month.weekend.find((r: { date: string }) => r.date === add(P1, 6)).count,
    ).toBe(60);
    expect(
      month.weekend.some((r: { date: string }) => r.date === add(P1, 5)),
    ).toBe(false);
  });

  it('replacing the weekend meeting, it is counted as that meeting', async () => {
    const v = await visit(add(P2, 4), add(P2, 6));
    const m = await h.as('admin').post('/special-meetings', {
      visitId: v,
      date: add(P2, 5),
      time: '16:00',
      replacesKind: 'weekend',
    });
    expect([m.status, m.body.code]).toEqual([201, undefined]);
    // Not a meeting of its own then.
    const own = await h.as('sec').post('/meeting-attendance', {
      date: add(P2, 5),
      eventType: 'special',
      count: 150,
    });
    expect(own.status).toBe(400);
    // The Sunday holds no weekend meeting that week.
    const sun = await h.as('sec').post('/meeting-attendance', {
      date: add(P2, 6),
      eventType: 'weekend',
      count: 60,
    });
    expect(sun.status).toBe(400);
    const rec = await h.as('sec').post('/meeting-attendance', {
      date: add(P2, 5),
      eventType: 'weekend',
      count: 150,
    });
    expect([200, 201]).toContain(rec.status);
    const year = await yearOf(add(P2, 5));
    const month = monthOf(year, add(P2, 5));
    expect(
      month.weekend.find((r: { date: string }) => r.date === add(P2, 5)).count,
    ).toBe(150);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const yearOf = async (date: string): Promise<any> => {
    const y = Number(date.slice(0, 4));
    const start = Number(date.slice(5, 7)) >= 9 ? y : y - 1;
    const r = await h
      .as('sec')
      .get(`/meeting-attendance/service-year?startYear=${start}`);
    expect(r.status).toBe(200);
    return r.body;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const monthOf = (year: any, date: string) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    year.months.find((m: any) => m.month === `${date.slice(0, 7)}-01`);
});
