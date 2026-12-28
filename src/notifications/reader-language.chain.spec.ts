jest.mock('expo-server-sdk', () => ({ Expo: class {} }));

import { memRepo } from '../common/testing/mem-repo';
import { clockStub } from '../common/testing/clock-stub';
import { realGateway } from '../common/testing/real-gateway';
import { CartWeeksService } from '../cart-weeks/cart-weeks.service';
import { ReportRemindersService } from '../report-reminders/report-reminders.service';
import { TaskRemindersService } from '../tasks/task-reminders.service';
import { CleaningRemindersService } from '../cleaning/cleaning-reminders.service';
import { reportingPublisherWhere } from '../common/reporting-publishers';

/**
 * EVERY READER IN THE LANGUAGE HE CHOSE.
 *
 * Half the senders spoke the CONGREGATION's language to everybody, and the
 * cart's wrote plain Russian (found 3 October 2026): a brother who reads the
 * app in German got «Вы ещё не подали отчёт». The words are now made in the
 * gateway, per person. So the real senders and the real gateway run here
 * together, in a congregation whose language is Russian, with three readers
 * of three languages — and what is checked is what arrives.
 */

const C = 'cong-1';

function people() {
  const publishers = memRepo<any>(
    ['ru', 'en', 'de'].map((l) => ({
      id: `p-${l}`,
      congregationId: C,
      userId: `u-${l}`,
      firstName: l,
      lastName: 'Имя',
      displayName: `Имя ${l}`,
      serviceGroupId: 'g1',
      capabilities: { public_witnessing: true },
      // What reportingPublisherWhere asks for is whatever it asks for; the
      // row carries each of its keys with the wanted value below.
    })),
  );
  const users = memRepo<any>(
    ['ru', 'en', 'de'].map((l) => ({
      id: `u-${l}`,
      congregationId: C,
      uiLanguage: l,
      isActive: true,
      email: `${l}@example.invalid`,
    })),
  );
  const gateway = realGateway({ users, publishers });
  const titles = () =>
    Object.fromEntries(
      ['ru', 'en', 'de'].map((l) => [l, gateway.to(`u-${l}`)[0]?.title]),
    );
  const bodies = () =>
    Object.fromEntries(
      ['ru', 'en', 'de'].map((l) => [l, gateway.to(`u-${l}`)[0]?.body]),
    );
  return { publishers, users, ...gateway, titles, bodies };
}

const at = (iso: string) => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(new Date(iso));
};
afterEach(() => jest.useRealTimers());

describe('the gateway writes for each reader', () => {
  beforeEach(() => at('2026-10-03T09:00:00Z'));

  it('one call, three people, three languages', async () => {
    const w = people();

    await w.notifications.notify({
      tenantId: C,
      userIds: ['u-ru', 'u-en', 'u-de'],
      text: (l) => ({ title: `title-${l}`, body: `body-${l}` }),
      kind: 'cart_published',
      data: { type: 'cart_published' },
    });

    expect(w.titles()).toEqual({
      ru: 'title-ru',
      en: 'title-en',
      de: 'title-de',
    });
    expect(w.bodies()).toEqual({ ru: 'body-ru', en: 'body-en', de: 'body-de' });
    // The ledger holds what each was told, in the words he was told it.
    expect(w.outbox.rows.map((r) => r.title).sort()).toEqual([
      'title-de',
      'title-en',
      'title-ru',
    ]);
  });

  it('words given ready-made go to everybody as they are', async () => {
    const w = people();

    await w.notifications.notify({
      tenantId: C,
      userIds: ['u-ru', 'u-de'],
      title: 'Как есть',
      body: 'Без перевода',
      kind: 'schedule',
      data: { type: 'schedule_changed' },
    });

    expect(w.pushes.map((p) => p.title)).toEqual(['Как есть', 'Как есть']);
  });

  it('a call with no words at all sends nothing rather than an empty message', async () => {
    const w = people();

    await w.notifications.notify({
      tenantId: C,
      userIds: ['u-ru'],
      kind: 'schedule',
      data: { type: 'schedule_changed' },
    });

    expect(w.pushes).toEqual([]);
    expect(w.outbox.rows).toEqual([]);
  });

  // «Задача на завтра» led nowhere from its first day: the app's table of
  // destinations and the server's types were never compared.
  it('a type the app has no destination for fails the test that sends it', async () => {
    const w = people();

    await expect(
      w.notifications.notify({
        tenantId: C,
        userIds: ['u-ru'],
        title: 'x',
        body: 'y',
        kind: 'task',
        data: { type: 'task_someday' },
      }),
    ).rejects.toThrow('NOTIFICATION_TYPES');
  });
});

describe('the carts', () => {
  beforeEach(() => at('2026-10-03T09:00:00Z'));

  // A repository that can also remove rows, as the service does.
  const withRemove = (r: ReturnType<typeof memRepo<any>>) =>
    Object.assign(r, {
      remove: async (x: any) => {
        for (const row of Array.isArray(x) ? x : [x]) {
          const i = r.rows.indexOf(row);
          if (i >= 0) r.rows.splice(i, 1);
        }
        return x;
      },
      count: async (q: any) => (await r.find(q)).length,
    });

  function carts() {
    const w = people();
    // The stand asks for a baptized publisher with the switch on his card.
    for (const p of w.publishers.rows) p.appointment = 'publisher';
    const location = { id: 'l1', name: 'Marktplatz', kind: 'stand' };
    const week = {
      id: 'w1',
      congregationId: C,
      status: 'collecting',
      weekStartDate: '2026-10-05',
      publishedAt: null as Date | null,
    };
    const day = {
      id: 'd1',
      congregationId: C,
      weekId: 'w1',
      date: '2026-10-07',
      startTime: '09:00',
      endTime: '13:00',
      locationId: 'l1',
      week,
      location,
    };
    const assignments = withRemove(
      memRepo<any>([
        {
          id: 'a1',
          congregationId: C,
          dayId: 'd1',
          publisherId: 'p-ru',
          startTime: '10:00',
          endTime: '12:00',
        },
        {
          id: 'a2',
          congregationId: C,
          dayId: 'd1',
          publisherId: 'p-en',
          startTime: '10:00',
          endTime: '12:00',
        },
        {
          id: 'a3',
          congregationId: C,
          dayId: 'd1',
          publisherId: 'p-de',
          startTime: '11:00',
          endTime: '13:00',
        },
      ]),
    );
    // The transactions of the service, over the same rows: what they read and
    // write is held by the real database (test/db/cart-launch.db-spec.ts);
    // here only the words matter.
    const weeks = memRepo<any>([week]);
    const plan: any = {};
    for (const k of ['innerJoin', 'where', 'orderBy']) plan[k] = () => plan;
    plan.getMany = async () => assignments.rows;
    const em = {
      query: async () => [],
      findOne: async (e: { name: string }) =>
        ({ CartWeek: week, CartDay: day, CartLocation: location })[e.name],
      existsBy: async () => true,
      save: async (x: unknown) => x,
      update: async (_e: unknown, _w: unknown, x: object) =>
        void Object.assign(week, x),
      delete: async (_e: unknown, x: { id: string }) =>
        assignments.remove(assignments.rows.find((a: any) => a.id === x.id)),
      createQueryBuilder: () => plan,
    };
    const manager = { transaction: async (f: any) => f(em) };
    Object.assign(weeks, { manager });
    Object.assign(assignments, { manager });
    const service = new CartWeeksService(
      weeks as any,
      memRepo<any>([day]) as any,
      withRemove(memRepo<any>([])) as any, // requests
      assignments as any,
      memRepo<any>([]) as any, // called off
      memRepo<any>([]) as any, // «с кем» partners
      memRepo<any>([location]) as any,
      w.publishers as any,
      // The three who manage the carts — one of each language.
      memRepo<any>(
        ['ru', 'en', 'de'].map((l) => ({
          congregationId: C,
          type: 'public_witnessing',
          userId: `u-${l}`,
        })),
      ) as any,
      w.notifications,
      clockStub('Europe/Berlin'),
      { logFact: async () => undefined } as any,
    );
    return { ...w, service, assignments, week };
  }

  it('a published week tells each person his own time, in his language', async () => {
    const w = carts();

    await w.service.publishWeek(C, 'w1');

    expect(w.titles()).toEqual({
      ru: 'Ваша смена',
      en: 'Your shift',
      de: 'Ihre Schicht',
    });
    // The day, the hours, the place with its kind — and who stands at the
    // same time, with his own hours where they differ.
    expect(w.bodies().ru).toBe(
      'Ср 7 октября, 10:00–12:00 · Marktplatz (стенд) · вместе: Имя en, Имя de (11:00–13:00)',
    );
    expect(w.bodies().de).toBe(
      'Mi 7. Oktober, 11:00–13:00 · Marktplatz (Ständer) · mit Имя ru (10:00–12:00), Имя en (10:00–12:00)',
    );
    // It leads to the stand, not to wherever the app happens to be.
    expect(w.pushes[0].data.type).toBe('cart_published');
  });

  it('«не смогу» reaches the others who arrange, with a day a person can read', async () => {
    const w = carts();
    w.week.status = 'published';
    w.week.publishedAt = new Date(0);

    await w.service.cancelMine(C, 'a1', { id: 'u-ru' } as any);

    // He arranges the stand himself: he is not told of his own step.
    expect(w.bodies()).toEqual({
      ru: undefined,
      en: 'Имя ru cannot come — Wed 7 October, 10:00–12:00 · Marktplatz (stand). The place is free again.',
      de: 'Имя ru kann nicht — Mi 7. Oktober, 10:00–12:00 · Marktplatz (Ständer). Der Platz ist wieder frei.',
    });
  });
});

describe('the report reminder', () => {
  it('reaches a German reader in German though the congregation is Russian', async () => {
    at('2026-10-05T16:30:00Z'); // the 5th, 18:30 in Berlin
    const w = people();
    // Make each card answer the «reporting publisher» filter, whatever it is.
    const wanted = reportingPublisherWhere(C) as Record<string, unknown>;
    for (const row of w.publishers.rows) {
      for (const [k, v] of Object.entries(wanted)) {
        if (typeof v !== 'object' || v === null) row[k] = v;
      }
    }
    const service = new ReportRemindersService(
      { find: async () => w.publishers.rows } as any,
      memRepo<any>([]) as any, // nobody reported
      memRepo<any>([]) as any,
      memRepo<any>([]) as any,
      memRepo<any>([
        { id: C, timezone: 'Europe/Berlin', language: 'ru' },
      ]) as any,
      w.users as any,
      {} as any,
      w.notifications,
    );

    await service.tick();

    expect(w.bodies()).toEqual({
      // Not «2026 г..»: the year's own «г.» ran into the full stop.
      ru: 'Вы ещё не подали отчёт за сентябрь 2026.',
      en: 'You have not handed in your report for September 2026.',
      de: 'Sie haben den Bericht für September 2026 noch nicht abgegeben.',
    });
  });
});

describe('an elder task', () => {
  it('is announced to each addressee in his own language', async () => {
    at('2026-10-03T09:00:00Z');
    const w = people();
    const service = new TaskRemindersService(
      memRepo<any>([]) as any,
      memRepo<any>([
        { id: C, timezone: 'Europe/Berlin', language: 'ru' },
      ]) as any,
      memRepo<any>([]) as any,
      { membersOf: async () => w.publishers.rows } as any,
      w.notifications,
    );

    await service.announceAssignment({
      id: 't1',
      congregationId: C,
      area: 'announcements',
      dueDate: '2026-10-08',
      dueTime: '19:00',
    } as any);

    expect(w.titles()).toEqual({
      ru: 'Вам поручена задача',
      en: 'A task has been given to you',
      de: 'Ihnen wurde eine Aufgabe übertragen',
    });
    expect(w.bodies()).toEqual({
      ru: 'Объявления · Чт 8 октября · 19:00',
      en: 'Announcements · Thu 8 October · 19:00',
      de: 'Bekanntmachungen · Do 8. Oktober · 19:00',
    });
  });
});

describe('the cleaning reminder', () => {
  it('reaches the whole group, each in his language', async () => {
    // Monday 5 October, 09:00 in Berlin: the weekly group's reminder.
    at('2026-10-05T07:00:00Z');
    const w = people();
    const service = new CleaningRemindersService(
      memRepo<any>([
        { id: C, timezone: 'Europe/Berlin', language: 'ru' },
      ]) as any,
      memRepo<any>([]) as any, // meeting settings
      memRepo<any>([
        {
          id: 'cl1',
          congregationId: C,
          weekStartDate: '2026-10-05',
          slotType: 'thorough',
          serviceGroupId: 'g1',
          windows: [4, 5],
        },
      ]) as any,
      memRepo<any>([]) as any,
      w.publishers as any,
      memRepo<any>([], { unique: ['congregationId', 'kind', 'key'] }) as any,
      {} as any,
      w.notifications,
      { gatheringsForWeek: async () => [] } as any,
      memRepo<any>([]) as any, // responsibilities
      memRepo<any>([]) as any, // events
      { logUpdate: async () => undefined } as any,
    );

    await service.runTick(new Date());

    expect(w.titles()).toEqual({
      ru: 'Еженедельная уборка',
      en: 'Weekly cleaning',
      de: 'Wöchentliche Reinigung',
    });
    expect(w.bodies().de).toContain('Fenster: 4, 5');
  });
});
