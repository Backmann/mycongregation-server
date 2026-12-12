jest.mock('expo-server-sdk', () => ({ Expo: class {} }));

import { AssignmentRemindersService } from './assignment-reminders.service';

const MON = '2026-10-19'; // Monday; midweek on Thursday the 22nd
const MEETING = '2026-10-22';

/**
 * A congregation with one published part held by publisher p1 (login u1), and
 * whatever marks the test starts with. The repositories are the least that
 * the service asks of them; the RULES are the real ones from digest.ts.
 */
function build(over: {
  marks?: any[];
  parts?: any[];
  duties?: any[];
  ladder?: string | null;
  now?: string;
  tokens?: any[];
  email?: string | null;
  service?: any[];
  cleaning?: any[];
  generals?: any[];
  talks?: any[];
  hosts?: any[];
  toRead?: any[];
}) {
  const marks: any[] = [...(over.marks ?? [])];
  const parts = over.parts ?? [
    {
      id: 'a1',
      weekStartDate: MON,
      eventType: 'midweek',
      partKey: 'bible_reading',
      partTitle: null,
      publisherId: 'p1',
      assistantPublisherId: null,
      status: 'published',
      deletedAt: null,
      changedSincePublish: false,
    },
  ];
  const sent: any[] = [];
  const noticeRepo = {
    find: jest.fn(async (q: any) =>
      marks.filter(
        (m) =>
          !q?.where?.itemId ||
          (q.where.itemId._value as string[]).includes(m.itemId),
      ),
    ),
    delete: jest.fn(async (where: any) => {
      for (let i = marks.length - 1; i >= 0; i--) {
        const m = marks[i];
        const past =
          where.meetingDate && m.meetingDate < where.meetingDate._value;
        const same =
          where.itemId &&
          m.userId === where.userId &&
          m.itemId === where.itemId;
        if (past || same) marks.splice(i, 1);
      }
    }),
    upsert: jest.fn(async (rows: any[]) => {
      for (const r of rows) {
        const i = marks.findIndex(
          (m) => m.userId === r.userId && m.itemId === r.itemId,
        );
        if (i >= 0) marks[i] = { ...marks[i], ...r };
        else marks.push(r);
      }
    }),
  };
  const svc = new AssignmentRemindersService(
    { find: jest.fn(async () => parts) } as any,
    { find: jest.fn(async () => over.duties ?? []) } as any,
    {
      find: jest.fn(async () => [
        {
          id: 'p1',
          userId: 'u1',
          displayName: 'Бойко Виктор',
          serviceGroupId: 'g1',
        },
      ]),
      // Other tables through the same manager: the general cleanings.
      manager: {
        getRepository: () => ({
          find: jest.fn(async () => over.generals ?? []),
        }),
      },
    } as any,
    {
      find: jest.fn(async () => [
        {
          id: 'u1',
          uiLanguage: 'ru',
          reminderLadder: over.ladder ?? null,
          email: 'email' in over ? over.email : 'u1@example.invalid',
          isActive: true,
        },
      ]),
    } as any,
    noticeRepo as any,
    {
      find: jest.fn(async () => [{ id: 'cong-1', timezone: 'Europe/Berlin' }]),
      findOne: jest.fn(async () => ({
        id: 'cong-1',
        timezone: 'Europe/Berlin',
        language: 'ru',
      })),
    } as any,
    { find: jest.fn(async () => []) } as any,
    { find: jest.fn(async () => []) } as any,
    { find: jest.fn(async () => over.tokens ?? []) } as any,
    { find: jest.fn(async () => []) } as any,
    {
      forWeeks: jest.fn(async (_c: string, weeks: string[]) => {
        const out = new Map();
        for (const w of weeks) {
          out.set(w, {
            meetings: w === MON ? [{ kind: 'midweek', date: MEETING }] : [],
          });
        }
        return out;
      }),
      forWeek: jest.fn(async () => ({
        meetings: [{ kind: 'midweek', date: MEETING }],
      })),
    } as any,
    { forRange: jest.fn(async () => []) } as any,
    {
      notify: jest.fn(async (n: any) => void sent.push(n)),
    } as any,
    { find: jest.fn(async () => over.service ?? []) } as any,
    { find: jest.fn(async () => over.cleaning ?? []) } as any,
    { find: jest.fn(async () => over.talks ?? []) } as any,
    { find: jest.fn(async () => over.hosts ?? []) } as any,
    // announcements waiting to be read, counted by week and meeting
    {
      createQueryBuilder: () => {
        const q: any = {};
        for (const k of [
          'select',
          'addSelect',
          'where',
          'andWhere',
          'groupBy',
          'addGroupBy',
        ])
          q[k] = () => q;
        q.getRawMany = async () => over.toRead ?? [];
        return q;
      },
    } as any,
  );
  return { svc, marks, sent, noticeRepo };
}

const mark = (over: any = {}) => ({
  congregationId: 'cong-1',
  userId: 'u1',
  itemType: 'part',
  itemId: 'a1',
  meetingDate: MEETING,
  meetingKind: 'midweek',
  labelKey: 'bible_reading',
  labelTitle: null,
  assistant: false,
  slot: null,
  ...over,
});

describe('the evening digest', () => {
  it('tells a part nobody announced as an assignment, and remembers it', async () => {
    const { svc, sent, marks } = build({});

    await svc.sendDigests('cong-1', '2026-10-15'); // 7 days before

    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('Вам назначено');
    expect(sent[0].kind).toBe('assignment_reminder');
    // A person with no device gets it by post.
    expect(sent[0].emailFallback).toBe(true);
    expect(marks).toHaveLength(1);
  });

  it('recalls it the evening before as «Завтра у вас»', async () => {
    const { svc, sent } = build({ marks: [mark()] });

    await svc.sendDigests('cong-1', '2026-10-21');

    expect(sent[0].title).toBe('Завтра у вас');
  });

  it('is one message a person an evening: the key carries the day', async () => {
    const { svc, sent } = build({ marks: [mark()] });

    await svc.sendDigests('cong-1', '2026-10-21');

    expect(sent[0].key).toBe('digest:2026-10-21:u1');
  });

  it('says nothing on an evening that is no step', async () => {
    const { svc, sent } = build({ marks: [mark()] });

    await svc.sendDigests('cong-1', '2026-10-17'); // 5 days

    expect(sent).toEqual([]);
  });

  it('keeps to the short ladder when the person chose it', async () => {
    const { svc, sent } = build({ marks: [mark()], ladder: 'short' });

    await svc.sendDigests('cong-1', '2026-10-19'); // 3 days: not on the short one

    expect(sent).toEqual([]);
  });

  it('tells whoever was told that the part is no longer theirs', async () => {
    const { svc, sent, marks } = build({ marks: [mark()], parts: [] });

    await svc.sendDigests('cong-1', '2026-10-17');

    expect(sent[0].title).toBe('Назначение отменено');
    expect(marks).toEqual([]);
  });

  it('numbers a microphone only when there are several', async () => {
    const duty = (id: string, slotIndex: number, publisherId: string) => ({
      id,
      weekStartDate: MON,
      eventType: 'midweek',
      dutyType: 'microphone',
      slotIndex,
      customLabel: null,
      publisherId,
    });
    const { svc, sent } = build({
      parts: [],
      duties: [duty('d1', 0, 'p1'), duty('d2', 1, 'p2')],
    });

    await svc.sendDigests('cong-1', '2026-10-21');

    expect(sent[0].body).toContain('Микрофон 1');
  });

  it("a student part's lesson and setting travel from the programme to the evening's word", async () => {
    const { svc, sent } = build({
      parts: [
        {
          id: 'a1',
          weekStartDate: MON,
          eventType: 'midweek',
          partKey: 'apply_yourself_1',
          partTitle: 'Начинайте разговор: ПРОПОВЕДЬ ПО ДОМАМ. Текст…',
          publisherId: 'p1',
          assistantPublisherId: null,
          status: 'published',
          deletedAt: null,
          changedSincePublish: false,
          lesson: 'lmd урок 3, пункт 3',
          setting: 'house',
        },
      ],
    });

    await svc.sendDigests('cong-1', '2026-10-21');

    expect(sent[0].body).toContain(
      'Начинайте разговор — lmd урок 3, пункт 3, по домам',
    );
  });

  it('drops marks of meetings that have passed, without a word', async () => {
    const { svc, sent, marks } = build({
      marks: [mark({ itemId: 'old', meetingDate: '2026-10-01' })],
      parts: [],
    });

    await svc.sendDigests('cong-1', '2026-10-17');

    expect(sent).toEqual([]);
    expect(marks).toEqual([]);
  });
});

describe('the chairman’s announcements (R-09 step 5)', () => {
  const chair = (partKey = 'midweek_chairman') => [
    {
      id: 'a1',
      weekStartDate: MON,
      eventType: 'midweek',
      partKey,
      partTitle: null,
      publisherId: 'p1',
      assistantPublisherId: null,
      status: 'published',
      deletedAt: null,
      changedSincePublish: false,
    },
  ];
  const waiting = (n: number, kind = 'midweek') => [{ week: MON, kind, n }];

  it('the evening before, he is told how many he reads', async () => {
    const { svc, sent } = build({
      parts: chair(),
      marks: [mark()],
      toRead: waiting(3),
    });
    await svc.sendDigests('cong-1', '2026-10-21');
    expect(sent[0].body).toContain('Председатель встречи (объявлений: 3)');
  });

  it('not a week ahead: the list is still being written', async () => {
    const { svc, sent } = build({ parts: chair(), toRead: waiting(3) });
    await svc.sendDigests('cong-1', '2026-10-15');
    expect(sent[0].body).not.toContain('объявлений');
  });

  it('none waiting, or another meeting’s: nothing is said', async () => {
    for (const toRead of [waiting(0), waiting(2, 'weekend'), []]) {
      const { svc, sent } = build({ parts: chair(), marks: [mark()], toRead });
      await svc.sendDigests('cong-1', '2026-10-21');
      expect(sent[0].body).not.toContain('объявлений');
    }
  });

  it('only the chairman: another part of that meeting says nothing', async () => {
    const { svc, sent } = build({
      parts: chair('bible_reading'),
      marks: [mark()],
      toRead: waiting(3),
    });
    await svc.sendDigests('cong-1', '2026-10-21');
    expect(sent[0].body).not.toContain('объявлений');
  });
});

describe('conducting a meeting for field service', () => {
  const meeting = (over: any = {}) => ({
    id: 'fs1',
    weekStartDate: MON,
    dayOfWeek: 6, // Saturday the 24th
    startTime: '09:30:00',
    address: 'Bunsenstr. 46',
    conductorPublisherId: 'p1',
    serviceOverseerVisit: false,
    serviceOverseerAssistantId: null,
    ...over,
  });

  // He was told the moment he was put down; here it is only recalled.
  it('is recalled the evening before, with the hour and the place', async () => {
    const { svc, sent, marks } = build({ parts: [], service: [meeting()] });

    await svc.sendDigests('cong-1', '2026-10-23');

    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('Завтра у вас');
    expect(sent[0].body).toBe(
      'Сб 24 октября, 09:30: встреча для проповеди — ведёте вы, Bunsenstr. 46',
    );
    // Never marked: there is nothing to announce or take back here.
    expect(marks).toEqual([]);
  });

  it('is not recalled on any other evening', async () => {
    const { svc, sent } = build({ parts: [], service: [meeting()] });

    await svc.sendDigests('cong-1', '2026-10-17'); // a week before

    expect(sent).toEqual([]);
  });

  it('sits in the same message as a part on the same evening', async () => {
    const { svc, sent } = build({
      marks: [mark({ meetingDate: '2026-10-24' })],
      service: [meeting()],
    });
    // The part is moved to the 24th for this test by its mark; the item
    // itself stays on the 22nd, so only the meeting is due on the 23rd.
    await svc.sendDigests('cong-1', '2026-10-23');

    expect(sent).toHaveLength(1);
  });
});

// The one thing a person does at a meeting that the digest used to leave out.
describe('the hall after a meeting', () => {
  const week = (over: any = {}) => ({
    id: 'cl1',
    weekStartDate: MON,
    slotType: 'after_meeting',
    serviceGroupId: 'g1',
    ...over,
  });

  it("is in tomorrow's digest for everyone in the group", async () => {
    const { svc, sent, marks } = build({ parts: [], cleaning: [week()] });

    await svc.sendDigests('cong-1', '2026-10-21');

    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('Завтра у вас');
    expect(sent[0].body).toBe(
      'Чт 22 октября, встреча среди недели: уборка после встречи (ваша группа)',
    );
    // Nobody is «assigned» it, so there is nothing to mark or take back.
    expect(marks).toEqual([]);
  });

  it('stands on the same line as a part at that meeting, after it', async () => {
    const { svc, sent } = build({
      marks: [mark()],
      cleaning: [week()],
    });

    await svc.sendDigests('cong-1', '2026-10-21');

    expect(sent[0].body).toBe(
      'Чт 22 октября, встреча среди недели: Чтение Библии, уборка после встречи (ваша группа)',
    );
  });

  // R-38: like a duty — a week before and the evening before, nothing between.
  it('is said a week before and the evening before, not between', async () => {
    const ahead = build({ parts: [], cleaning: [week()] });
    await ahead.svc.sendDigests('cong-1', '2026-10-15'); // a week before
    expect(ahead.sent).toHaveLength(1);
    expect(ahead.sent[0].body).toContain('уборка после встречи');

    const between = build({ parts: [], cleaning: [week()] });
    await between.svc.sendDigests('cong-1', '2026-10-18');
    expect(between.sent).toEqual([]);
  });

  it("another group's week says nothing", async () => {
    const { svc, sent } = build({
      parts: [],
      cleaning: [week({ serviceGroupId: 'g2' })],
    });

    await svc.sendDigests('cong-1', '2026-10-21');

    expect(sent).toEqual([]);
  });

  // A letter is for what must not be missed.
  it('alone, it is never worth a letter; with a part it is', async () => {
    const alone = build({ parts: [], cleaning: [week()] });
    await alone.svc.sendDigests('cong-1', '2026-10-21');
    expect(alone.sent[0].emailFallback).toBe(false);

    const withPart = build({ marks: [mark()], cleaning: [week()] });
    await withPart.svc.sendDigests('cong-1', '2026-10-21');
    expect(withPart.sent[0].emailFallback).toBe(true);
  });
});

// The weekly cleaning, once its day is chosen (cleaning R-03, 5 December
// 2026): the evening before, a line of its own with the hour — and worth a
// letter alone, unlike the cleaning after a meeting.
describe('the weekly cleaning', () => {
  const weekly = (over: any = {}) => ({
    id: 'th1',
    weekStartDate: MON,
    slotType: 'thorough',
    serviceGroupId: 'g1',
    // Sat 24 October 2026, 15:00 in Berlin.
    thoroughPlannedAt: new Date('2026-10-24T13:00:00Z'),
    ...over,
  });

  it('is in the digest the evening before, with its hour', async () => {
    const { svc, sent, marks } = build({ parts: [], cleaning: [weekly()] });
    await svc.sendDigests('cong-1', '2026-10-23');
    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('Завтра у вас');
    expect(sent[0].body).toBe(
      'Сб 24 октября, 15:00: еженедельная уборка зала (ваша группа)',
    );
    expect(marks).toEqual([]);
  });

  // The group was told when it chose the day: no line a week before, unlike
  // the cleaning after a meeting (notifications R-38).
  it('is said only the evening before', async () => {
    for (const day of ['2026-10-17', '2026-10-22']) {
      const { svc, sent } = build({ parts: [], cleaning: [weekly()] });
      await svc.sendDigests('cong-1', day);
      expect(sent).toHaveLength(0);
    }
  });

  it('alone, it is worth a letter', async () => {
    const { svc, sent } = build({ parts: [], cleaning: [weekly()] });
    await svc.sendDigests('cong-1', '2026-10-23');
    expect(sent[0].emailFallback).toBe(true);
  });

  it('says nothing in a week a general cleaning covers (R-11)', async () => {
    const { svc, sent } = build({
      parts: [],
      cleaning: [weekly()],
      generals: [
        { id: 'e1', date: '2026-10-24', endDate: null, time: '09:00' },
      ],
    });
    await svc.sendDigests('cong-1', '2026-10-23');
    expect(sent).toHaveLength(0);
  });

  it('says nothing once the group has marked it «Убрано»', async () => {
    const { svc, sent } = build({
      parts: [],
      cleaning: [weekly({ doneAt: new Date('2026-10-22T18:00:00Z') })],
    });
    await svc.sendDigests('cong-1', '2026-10-23');
    expect(sent).toHaveLength(0);
  });

  it('says nothing while no day is chosen', async () => {
    const { svc, sent } = build({
      parts: [],
      cleaning: [weekly({ thoroughPlannedAt: null })],
    });
    await svc.sendDigests('cong-1', '2026-10-23');
    expect(sent).toHaveLength(0);
  });
});

// Until 3 October 2026 a brother sent to give a talk elsewhere heard nothing.
describe('a talk in another congregation', () => {
  const talk = (over: any = {}) => ({
    id: 'tx1',
    direction: 'outgoing',
    status: 'confirmed',
    date: '2026-10-25',
    publisherId: 'p1',
    hostCongregationId: 'h1',
    ...over,
  });
  const hosts = [{ id: 'h1', name: 'Dortmund-Russisch', meetingTime: '10:00' }];

  it('is recalled a week before and the evening before', async () => {
    const evenings: string[] = [];
    for (let d = 14; d <= 25; d++) {
      const { svc, sent } = build({ parts: [], talks: [talk()], hosts });
      await svc.sendDigests('cong-1', `2026-10-${d}`);
      if (sent.length) evenings.push(`${d}: ${sent[0].body}`);
    }
    expect(evenings).toEqual([
      '18: Вс 25 октября (через неделю), 10:00: ваша речь в собрании Dortmund-Russisch',
      '24: Вс 25 октября, 10:00: ваша речь в собрании Dortmund-Russisch',
    ]);
  });

  // The study is the same that weekend everywhere (Lionel, 25 October 2026):
  // he is told which songs not to choose to open his talk.
  it("names the Watchtower study's songs he should not choose", async () => {
    const song = (partKey: string, partTitle: string, partOrder: number) => ({
      id: `${partKey}-1`,
      weekStartDate: '2026-10-19',
      eventType: 'weekend',
      partKey,
      partTitle,
      partOrder,
      publisherId: null,
    });
    const { svc, sent } = build({
      parts: [
        song('weekend_song', 'Песня 12', 5),
        song('weekend_closing_prayer', 'Песня 34 и молитва', 8),
      ],
      talks: [talk()],
      hosts,
    });
    await svc.sendDigests('cong-1', '2026-10-24');
    expect(sent[0].body).toBe(
      'Вс 25 октября, 10:00: ваша речь в собрании Dortmund-Russisch; на изучении «Сторожевой башни» песни 12 и 34 — для вступления их не выбирайте',
    );
  });

  it('one that did not happen is not recalled', async () => {
    const { svc, sent } = build({
      parts: [],
      talks: [talk({ status: 'did_not_happen' })],
      hosts,
    });

    await svc.sendDigests('cong-1', '2026-10-24');

    expect(sent).toEqual([]);
  });

  it('without a known host it still says what it is', async () => {
    const { svc, sent } = build({
      parts: [],
      talks: [talk({ hostCongregationId: null })],
    });

    await svc.sendDigests('cong-1', '2026-10-24');

    expect(sent[0].body).toBe('Вс 25 октября: ваша речь в другом собрании');
  });
});

describe('said at once', () => {
  it('a meeting announced now is remembered, so the ladder only recalls it', async () => {
    const { svc, marks, sent } = build({});

    await svc.markTold('cong-1', MON, 'midweek', [
      {
        id: 'a1',
        partKey: 'bible_reading',
        partTitle: null,
        publisherId: 'p1',
        assistantPublisherId: null,
      } as any,
    ]);
    await svc.sendDigests('cong-1', '2026-10-15');

    expect(marks).toHaveLength(1);
    expect(sent[0].title).toBe('Ваши ближайшие задания');
  });
});

describe('the evening the ladder would speak by itself', () => {
  const next = (today: string, minutes: number, steps = [21, 14, 7, 3, 1]) =>
    AssignmentRemindersService.nextWord({
      today,
      minutes,
      meetingDate: MEETING,
      steps,
    });

  it('is the next step down', () => {
    expect(next('2026-10-12', 600)).toBe('2026-10-15'); // 10 days → at 7
  });

  it('is tonight when today is a step and the digest has not gone', () => {
    expect(next('2026-10-19', 17 * 60)).toBe('2026-10-19'); // 3 days, 17:00
  });

  it("is the following step once tonight's digest has gone", () => {
    expect(next('2026-10-19', 18 * 60 + 5)).toBe('2026-10-21');
  });

  // The window must not offer «не сейчас» here: nobody would hear in time.
  it('is never, the evening before after six and on the day itself', () => {
    expect(next('2026-10-21', 18 * 60 + 5)).toBeNull();
    expect(next('2026-10-22', 9 * 60)).toBeNull();
  });
});

describe('the window after an edit', () => {
  const changed = {
    id: 'a1',
    weekStartDate: MON,
    eventType: 'midweek',
    partKey: 'bible_reading',
    partTitle: null,
    partOrder: 1,
    publisherId: 'p1',
    assistantPublisherId: null,
    status: 'published',
    deletedAt: null,
    changedSincePublish: true,
  };

  it('names who would hear, what, and by which road', async () => {
    const { svc } = build({ parts: [changed] });

    const res = await svc.pendingNotice(
      'cong-1',
      MON,
      'midweek',
      new Date('2026-10-12T08:00:00Z'),
    );

    expect(res.rows).toEqual([
      {
        publisherId: 'p1',
        displayName: 'Бойко Виктор',
        tone: 'assigned',
        label: 'Чтение Библии',
        reach: 'email', // no device registered, but an address
        nextWord: '2026-10-15',
      },
    ]);
    expect(res.canWait).toBe(true);
    expect(res.nextWord).toBe('2026-10-15');
  });

  it('says a device takes it when there is one', async () => {
    const { svc } = build({ parts: [changed], tokens: [{ userId: 'u1' }] });

    const res = await svc.pendingNotice(
      'cong-1',
      MON,
      'midweek',
      new Date('2026-10-12T08:00:00Z'),
    );

    expect(res.rows[0].reach).toBe('push');
  });

  it('does not allow waiting when no evening is left', async () => {
    const { svc } = build({ parts: [changed] });

    // The evening before, 19:30 in Berlin: tonight's digest has gone.
    const res = await svc.pendingNotice(
      'cong-1',
      MON,
      'midweek',
      new Date('2026-10-21T17:30:00Z'),
    );

    expect(res.canWait).toBe(false);
  });
});
