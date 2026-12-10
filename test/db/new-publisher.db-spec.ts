import { Harness, startHarness } from './harness';

/**
 * A new unbaptized publisher (R-41, 10 December 2026): his first month's
 * report counts, the collection and the S-1 count the same people, the
 * secretary is told of a card whose reports begin before «in our
 * congregation since», a student becomes a publisher on the same card, and
 * the body coordinator is offered the announcement.
 */
describe('a new unbaptized publisher (real database)', () => {
  let h: Harness;
  let tenant = '';
  let collected = ''; // YYYY-MM-01 — the month being collected now
  let nextMonth = '';

  const addMonth = (ym01: string, n: number) => {
    const [y, m] = ym01.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    return d.toISOString().slice(0, 10);
  };
  const collection = async () => {
    const r = await h.as('admin').get('/service-reports/collection');
    expect(r.status).toBe(200);
    return r.body as {
      reportMonth: string;
      expected: number;
      received: number;
    };
  };
  const summaryTotal = async () => {
    const r = await h
      .as('admin')
      .get(`/service-reports/summary?reportMonth=${collected.slice(0, 7)}`);
    expect(r.status).toBe(200);
    return (
      (r.body.totalActivePublishers as number) +
      (r.body.totalInactivePublishers as number)
    );
  };
  /** Reports counted on the S-1's publishers' line. */
  const s1Reports = async () => {
    const r = await h
      .as('admin')
      .get(`/service-reports/summary?reportMonth=${collected.slice(0, 7)}`);
    return (r.body.categories as { pioneerType: string; count: number }[])
      .filter((c) => c.pioneerType === 'none' || c.pioneerType === 'publisher')
      .reduce((a, c) => a + c.count, 0);
  };
  const report = (publisherId: string, month: string) =>
    h.sql(
      `INSERT INTO service_reports (congregation_id, publisher_id, report_month, served_this_month, submitted_at)
       VALUES ($1, $2, $3, true, now())`,
      [tenant, publisherId, month],
    );
  const beforeMember = async (who = 'admin') =>
    h.as(who).get('/service-reports/before-member');

  beforeAll(async () => {
    h = await startHarness();
    tenant = (
      await h.sql<{ id: string }>(`SELECT id FROM congregations LIMIT 1`)
    )[0].id;
    const c = await collection();
    collected = `${c.reportMonth.slice(0, 7)}-01`;
    nextMonth = addMonth(collected, 1);
    await h.addUser({ login: 'np.elder', role: 'elder' });
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a card «with us since» the month after is neither expected nor counted — on both screens', async () => {
    const before = await collection();
    const s1Before = await summaryTotal();
    const late = await h.addPublisher({
      firstName: 'Поздняя',
      lastName: 'Карточка',
      gender: 'sister',
      appointment: 'unbaptized_publisher',
      ministryStartDate: collected,
      memberSince: nextMonth,
    });
    await report(late, collected);
    const after = await collection();
    expect(after.expected).toBe(before.expected);
    expect(after.received).toBe(before.received);
    expect(await summaryTotal()).toBe(s1Before);

    // Set right: «with us since» the collected month — counted on both.
    const fix = await h
      .as('admin')
      .patch(`/publishers/${late}`)
      .send({ memberSince: collected });
    expect(fix.status).toBe(200);
    const fixed = await collection();
    expect(fixed.expected).toBe(before.expected + 1);
    expect(fixed.received).toBe(before.received + 1);
    expect(await summaryTotal()).toBe(s1Before + 1);
  });

  it('the form tells the one filing for him, not the publisher himself', async () => {
    const card = await h.addPublisher({
      firstName: 'Форма',
      lastName: 'Ранняя',
      appointment: 'unbaptized_publisher',
      memberSince: nextMonth,
    });
    const onBehalf = await h
      .as('admin')
      .get(
        `/service-reports/form?reportMonth=${collected.slice(0, 7)}&publisherId=${card}`,
      );
    expect(onBehalf.status).toBe(200);
    expect(onBehalf.body.notYetMember).toBe(nextMonth.slice(0, 7));
    expect(onBehalf.body.notCounted).toBe(true);
    // Its own month and after: nothing to say.
    const own = await h
      .as('admin')
      .get(
        `/service-reports/form?reportMonth=${nextMonth.slice(0, 7)}&publisherId=${card}`,
      );
    expect(own.body.notYetMember).toBeNull();

    await h.addUser({ login: 'np.self', role: 'publisher', publisherId: card });
    const self = await h
      .as('np.self')
      .get(`/service-reports/form?reportMonth=${collected.slice(0, 7)}`);
    expect(self.status).toBe(200);
    expect(self.body.notYetMember).toBeNull();
    expect(self.body.notCounted).toBe(false);
  });

  it('a student made a publisher from this month owes nothing for the month before', async () => {
    const before = await collection();
    const student = await h.addPublisher({
      firstName: 'Декабрьский',
      lastName: 'Ученик',
      appointment: 'student',
    });
    const r = await h
      .as('admin')
      .post(`/publishers/${student}/become-publisher`)
      .send({ firstReportMonth: nextMonth.slice(0, 7) });
    expect(r.status).toBe(200);
    expect((await collection()).expected).toBe(before.expected);
  });

  it('only one who starts here now is news: not a transfer, not a card from paper, not a correction', async () => {
    const since = async (id: string) =>
      (
        await h.sql<{ d: string | null }>(
          `SELECT to_char(unbaptized_since, 'YYYY-MM-DD') AS d FROM publishers WHERE id = $1`,
          [id],
        )
      )[0].d;
    const fresh = await h.addPublisher({
      firstName: 'Начала',
      lastName: 'Здесь',
      appointment: 'unbaptized_publisher',
      memberSince: null,
      ministryStartDate: collected,
    });
    expect(await since(fresh)).not.toBeNull();
    const moved = await h.addPublisher({
      firstName: 'Пришла',
      lastName: 'Издалека',
      appointment: 'unbaptized_publisher',
      memberSince: nextMonth,
      // Began elsewhere lately: still a transfer, not news here.
      ministryStartDate: collected,
    });
    expect(await since(moved)).toBeNull();
    const paper = await h.addPublisher({
      firstName: 'Давно',
      lastName: 'Здесь',
      appointment: 'unbaptized_publisher',
      memberSince: null,
      ministryStartDate: '2023-01-01',
    });
    expect(await since(paper)).toBeNull();
    // Publisher → unbaptized by correction: not news either.
    const fixed = await h.addPublisher({
      firstName: 'Исправленный',
      lastName: 'Брат',
      memberSince: null,
    });
    await h.as('admin').patch(`/publishers/${fixed}`).send({
      appointment: 'unbaptized_publisher',
      ministryStartDate: '2023-01-01',
    });
    expect(await since(fixed)).toBeNull();
  });

  it('the secretary is told of a card whose reports begin before «with us since»; «Всё верно» keeps until the month changes', async () => {
    const card = await h.addPublisher({
      firstName: 'Перешедшая',
      lastName: 'Сестра',
      gender: 'sister',
      memberSince: nextMonth,
    });
    await report(card, collected);
    const fine = await h.addPublisher({
      firstName: 'Обычный',
      lastName: 'Брат',
      memberSince: collected,
    });
    await report(fine, collected);

    let r = await beforeMember();
    expect(r.status).toBe(200);
    const row = (r.body as { publisherId: string }[]).find(
      (x) => x.publisherId === card,
    );
    expect(row).toEqual({
      publisherId: card,
      name: expect.stringContaining('Перешедшая'),
      memberSince: nextMonth.slice(0, 7),
      firstReportMonth: collected.slice(0, 7),
    });
    expect(
      (r.body as { publisherId: string }[]).some((x) => x.publisherId === fine),
    ).toBe(false);

    // An elder who is not the secretary is not asked.
    expect((await beforeMember('np.elder')).status).toBe(403);
    expect(
      (await h.as('np.elder').put(`/service-reports/before-member/${card}/ok`))
        .status,
    ).toBe(403);

    // «Всё верно»: gone from the list.
    const ok = await h
      .as('admin')
      .put(`/service-reports/before-member/${card}/ok`);
    expect(ok.status).toBe(200);
    r = await beforeMember();
    expect(
      (r.body as { publisherId: string }[]).some((x) => x.publisherId === card),
    ).toBe(false);

    // Taken back: asked again.
    await h.as('admin').delete(`/service-reports/before-member/${card}/ok`);
    r = await beforeMember();
    expect(
      (r.body as { publisherId: string }[]).some((x) => x.publisherId === card),
    ).toBe(true);

    // Said again, then the month moves (still after the report): asked again.
    await h.as('admin').put(`/service-reports/before-member/${card}/ok`);
    await h
      .as('admin')
      .patch(`/publishers/${card}`)
      .send({ memberSince: addMonth(collected, 2) });
    r = await beforeMember();
    expect(
      (r.body as { publisherId: string }[]).some((x) => x.publisherId === card),
    ).toBe(true);

    // A report taken back is not a reason to ask.
    const lone = await h.addPublisher({
      firstName: 'Отозванный',
      lastName: 'Отчёт',
      memberSince: nextMonth,
    });
    await report(lone, collected);
    await h.sql(
      `UPDATE service_reports SET deleted_at = now() WHERE publisher_id = $1`,
      [lone],
    );
    r = await beforeMember();
    expect(
      (r.body as { publisherId: string }[]).some((x) => x.publisherId === lone),
    ).toBe(false);
  });

  it('a student becomes an unbaptized publisher on the same card', async () => {
    const student = await h.addPublisher({
      firstName: 'Ученица',
      lastName: 'Новая',
      gender: 'sister',
      appointment: 'student',
    });
    const r = await h
      .as('admin')
      .post(`/publishers/${student}/become-publisher`)
      .send({ firstReportMonth: collected.slice(0, 7) });
    expect(r.status).toBe(200);
    const [row] = await h.sql<{
      appointment: string;
      ministry_start_date: string;
      member_since: string | null;
      unbaptized_since: string | null;
    }>(
      `SELECT appointment, to_char(ministry_start_date, 'YYYY-MM-DD') AS ministry_start_date,
              member_since, to_char(unbaptized_since, 'YYYY-MM-DD') AS unbaptized_since
         FROM publishers WHERE id = $1`,
      [student],
    );
    expect(row.appointment).toBe('unbaptized_publisher');
    expect(row.ministry_start_date).toBe(collected);
    expect(row.member_since).toBeNull();
    expect(row.unbaptized_since).not.toBeNull();

    // Her first month's report counts in the S-1, and she is asked nothing.
    const s1 = await s1Reports();
    await report(student, collected);
    expect(await s1Reports()).toBe(s1 + 1);
    expect(
      ((await beforeMember()).body as { publisherId: string }[]).some(
        (x) => x.publisherId === student,
      ),
    ).toBe(false);

    // Not twice; not a month to come; not by an elder who is not secretary.
    const again = await h
      .as('admin')
      .post(`/publishers/${student}/become-publisher`)
      .send({ firstReportMonth: collected.slice(0, 7) });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('NOT_A_STUDENT');
    const other = await h.addPublisher({
      firstName: 'Ещё',
      lastName: 'Ученик',
      appointment: 'student',
    });
    const future = await h
      .as('admin')
      .post(`/publishers/${other}/become-publisher`)
      .send({ firstReportMonth: addMonth(collected, 3).slice(0, 7) });
    expect(future.status).toBe(400);
    const byElder = await h
      .as('np.elder')
      .post(`/publishers/${other}/become-publisher`)
      .send({ firstReportMonth: collected.slice(0, 7) });
    expect(byElder.status).toBe(403);
  });

  it('the body coordinator is offered the announcement for the first midweek meeting after', async () => {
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
    const card = await h.addPublisher({
      firstName: 'Анна',
      lastName: 'Объявленная',
      gender: 'sister',
      appointment: 'unbaptized_publisher',
      memberSince: null,
      ministryStartDate: collected,
    });
    const [since] = await h.sql<{ d: string }>(
      `SELECT to_char(unbaptized_since, 'YYYY-MM-DD') AS d FROM publishers WHERE id = $1`,
      [card],
    );
    expect(since.d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const monday = (d: string) => {
      const t = new Date(`${d}T12:00:00Z`);
      t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
      return t.toISOString().slice(0, 10);
    };
    const found: { key: string; text?: string; weekStartDate?: string }[] = [];
    const week = monday(since.d);
    const r = await h
      .as('admin')
      .get(`/announcements/suggestions?week=${week}`);
    expect(r.status).toBe(200);
    found.push(...r.body.items, ...(r.body.upcoming ?? []));
    let s = found.find((x) => x.key === `new_publisher:${card}`);
    expect(s).toBeDefined();
    // «Further on» names only the week: its own week has the words.
    if (s && !s.text) {
      const there = await h
        .as('admin')
        .get(`/announcements/suggestions?week=${s.weekStartDate}`);
      s = (there.body.items as typeof found).find(
        (x) => x.key === `new_publisher:${card}`,
      );
    }
    expect(s?.text).toBe(
      'Мы рады сообщить, что Анна Объявленная стала некрещёным возвещателем.',
    );
  });
});
