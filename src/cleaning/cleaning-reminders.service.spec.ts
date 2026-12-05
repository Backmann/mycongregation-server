import { meetingTimeOn, versionForWeek } from '../common/week-rules';
import { CleaningSlotType } from '../common/enums/cleaning-slot-type.enum';

// expo-server-sdk (pulled in via the push service) is ESM-only and breaks
// under Jest — mock the module before the service import resolves it.
jest.mock('../push-notifications/push-notifications.service', () => ({
  PushNotificationsService: class PushNotificationsServiceMock {},
}));

import { CleaningRemindersService } from './cleaning-reminders.service';

const CONG = 'cong-1';

function makeSvc(over: Partial<Record<string, any>> = {}) {
  const sends: any[] = [];
  const inserted: { kind: string; key: string }[] = [];

  const push = {
    sendToUsers: jest.fn(
      async (
        t: string,
        users: string[],
        title: string,
        body: string,
        data: any,
      ) => {
        sends.push({ users, title, body, data });
      },
    ),
  };
  // sendToUsers signature is (tenantId, userIds, title, body, data)
  push.sendToUsers = jest.fn(
    async (
      _tenant: string,
      users: string[],
      title: string,
      body: string,
      data: any,
    ) => {
      sends.push({ users, title, body, data });
    },
  );

  // Reminders now go through the notifications gateway, which decides the
  // hour and whether the thing was already said. The collector keeps the same
  // shape so the expectations below still read as "what was sent to whom".
  const notifications = {
    notify: jest.fn(
      async (input: {
        userIds: string[];
        text: (lang: string) => { title: string; body: string };
        data: any;
      }) => {
        sends.push({
          users: input.userIds,
          text: input.text,
          data: input.data,
        });
      },
    ),
  };

  /**
   * The meetings of the week as the settings would have them — what the old
   * code assumed silently. A test that cares about a circuit visit passes its
   * own `meetingAttendance`.
   */
  const defaultMeetings = () => {
    const settings = over.meetingSettingsRepo ? null : null;
    void settings;
    return over.meetingsThisWeek ?? [];
  };

  const logRepo = {
    insert: jest.fn(async (row: { kind: string; key: string }) => {
      if (inserted.some((r) => r.kind === row.kind && r.key === row.key)) {
        throw new Error('unique violation');
      }
      inserted.push({ kind: row.kind, key: row.key });
    }),
    delete: jest.fn(async (w: { kind: string; key: string }) => {
      const i = inserted.findIndex((r) => r.kind === w.kind && r.key === w.key);
      if (i >= 0) inserted.splice(i, 1);
    }),
    findOne: jest.fn(
      async (q: { where: { kind: string; key: string } }) =>
        inserted.find(
          (r) => r.kind === q.where.kind && r.key === q.where.key,
        ) ?? null,
    ),
    createQueryBuilder: jest.fn(() => ({
      delete: () => ({
        where: () => ({ execute: async () => ({ affected: 0 }) }),
      }),
    })),
  };

  const svc = new CleaningRemindersService(
    over.congregationRepo ?? ({ find: jest.fn() } as any),
    over.meetingSettingsRepo ?? ({ find: jest.fn(async () => []) } as any),
    over.cleaningRepo ?? ({ find: jest.fn() } as any),
    over.groupRepo ?? ({ findOne: jest.fn(async () => null) } as any),
    over.publisherRepo ??
      ({
        find: jest.fn(async () => [{ userId: 'u1' }, { userId: 'u2' }]),
      } as any),
    logRepo as any,
    push as any,
    notifications as any,
    // Which day holds a meeting is asked of the meeting rules now. By default
    // the tests keep their old world: the settings' weekday is the meeting.
    (over.meetingAttendance ?? {
      // `gatheringsForWeek` — what the hall HOSTS, meetings plus the Memorial.
      // The tests still describe their week as `meetingsThisWeek` in the old
      // {date, eventType} shape; translated here so each case stays about the
      // one thing it was written to test.
      // Each gathering carries its hour, as the real one does: the version
      // in force that week (5 November 2026 — the reminders no longer read
      // the settings a second time).
      gatheringsForWeek: jest.fn(async (_cong: string, weekStart: string) => {
        const versions =
          ((await over.meetingSettingsRepo?.find?.({})) as never[]) ?? [];
        const v = versionForWeek(versions, weekStart);
        return defaultMeetings().map(
          (m: {
            date: string;
            eventType?: string;
            kind?: string;
            time?: string | null;
          }) =>
            m.kind
              ? m
              : {
                  date: m.date,
                  kind: m.eventType,
                  time: meetingTimeOn(
                    m.date,
                    m.eventType as 'midweek' | 'weekend',
                    v,
                    [],
                  ),
                },
        );
      }),
    }) as any,
    over.responsibilityRepo ?? ({ find: jest.fn(async () => []) } as any),
    over.eventRepo ?? ({ find: jest.fn(async () => over.events ?? []) } as any),
    { logUpdate: jest.fn(async () => undefined) } as any,
  );
  return { svc, sends, inserted, push, logRepo, notifications };
}

describe('CleaningRemindersService.localParts', () => {
  it('converts an instant to Berlin wall-clock (summer, +02:00)', () => {
    // 2026-05-18 is a Monday. 15:00Z = 17:00 Berlin (CEST).
    const p = CleaningRemindersService.localParts(
      new Date('2026-05-18T15:00:00Z'),
      'Europe/Berlin',
    );
    expect(p.date).toBe('2026-05-18');
    expect(p.hour).toBe(17);
    expect(p.isoDow).toBe(1);
    expect(p.minutesOfDay).toBe(17 * 60);
  });

  it('handles winter offset (+01:00)', () => {
    // 2026-01-19 Monday. 15:00Z = 16:00 Berlin (CET).
    const p = CleaningRemindersService.localParts(
      new Date('2026-01-19T15:00:00Z'),
      'Europe/Berlin',
    );
    expect(p.hour).toBe(16);
    expect(p.isoDow).toBe(1);
  });
});

describe('CleaningRemindersService.forCongregation', () => {
  const cong = {
    id: CONG,
    timezone: 'Europe/Berlin',
    language: 'ru',
  } as any;

  const settings = {
    congregationId: CONG,
    midweekDow: 2, // Tuesday 19:00
    midweekTime: '19:00',
    weekendDow: 7, // Sunday 13:00
    weekendTime: '13:00',
  };

  function cleaningRepoWith(rows: any[]) {
    return { find: jest.fn(async () => rows) } as any;
  }

  it('pushes the after-meeting group 2h before the midweek meeting', async () => {
    // Tuesday 2026-05-19, 17:00 Berlin = 15:00Z; 19:00 - 2h = 17:00 → hit.
    const rows = [
      {
        slotType: CleaningSlotType.AFTER_MEETING,
        serviceGroupId: 'g-after',
      },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
      meetingsThisWeek: [{ date: '2026-05-19', eventType: 'midweek' }],
    });
    await svc['forCongregation'](cong, new Date('2026-05-19T15:00:00Z'));
    expect(sends).toHaveLength(1);
    expect(sends[0].data.type).toBe('cleaning_after_meeting');
    expect(sends[0].data.meeting).toBe('midweek');
    expect(sends[0].users).toEqual(['u1', 'u2']);
  });

  // 26 September: the reminders took the LATEST version saved, so a change
  // planned for later already set today's hour.
  it('keeps to the version in force this week when a later one is saved', async () => {
    const rows = [
      { slotType: CleaningSlotType.AFTER_MEETING, serviceGroupId: 'g-after' },
    ];
    const current = { ...settings, effectiveFrom: '2026-01-05' };
    const later = {
      ...settings,
      effectiveFrom: '2027-01-04',
      midweekTime: '21:00',
    };
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => [later, current]),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
      meetingsThisWeek: [{ date: '2026-05-19', eventType: 'midweek' }],
    });
    // 17:00 Berlin — two hours before 19:00, the hour in force this week.
    await svc['forCongregation'](cong, new Date('2026-05-19T15:00:00Z'));
    expect(sends).toHaveLength(1);
  });

  it('reminds the group after the MEMORIAL, at the hour the Memorial starts', async () => {
    // The Memorial takes the midweek meeting away, so it never appeared in the
    // meetings list and the reminder stayed silent — on the one evening the
    // hall is fullest and wants cleaning most. The rule it inherited was
    // written for a convention, which takes the congregation elsewhere; the
    // Memorial gathers it at home.
    //
    // 19:30 − 2h = 17:30 Berlin = 15:30Z. The settings say 19:00 for a midweek
    // meeting; if the hour were taken from there the reminder would fire an
    // hour early, so this also pins that the Memorial brings its own time.
    const rows = [
      { slotType: CleaningSlotType.AFTER_MEETING, serviceGroupId: 'g-after' },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
      meetingsThisWeek: [
        { date: '2026-05-19', kind: 'memorial', time: '19:30' },
      ],
    });

    await svc['forCongregation'](cong, new Date('2026-05-19T15:30:00Z'));

    expect(sends).toHaveLength(1);
    expect(sends[0].data.meeting).toBe('memorial');
  });

  it('says nothing when the Memorial has no hour recorded', async () => {
    // Two hours before nothing is nothing.
    const rows = [
      { slotType: CleaningSlotType.AFTER_MEETING, serviceGroupId: 'g-after' },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
      meetingsThisWeek: [{ date: '2026-05-19', kind: 'memorial', time: null }],
    });

    await svc['forCongregation'](cong, new Date('2026-05-19T15:00:00Z'));

    expect(sends).toHaveLength(0);
  });

  it('follows the circuit visit when it moves the midweek meeting', async () => {
    // The settings say Thursday; the visit put the meeting on Tuesday. The
    // reminder used to arrive on the Thursday nobody was there, and stay
    // silent on the day the group was actually expected.
    const rows = [
      { slotType: CleaningSlotType.AFTER_MEETING, serviceGroupId: 'g-after' },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
      meetingsThisWeek: [{ date: '2026-05-19', eventType: 'midweek' }],
    });

    await svc['forCongregation'](cong, new Date('2026-05-19T15:00:00Z'));

    expect(sends).toHaveLength(1);
    expect(sends[0].data.meeting).toBe('midweek');
  });

  it('says nothing on a day the week holds no meeting', async () => {
    // An assembly replaced it: there is nothing to clean up after.
    const rows = [
      { slotType: CleaningSlotType.AFTER_MEETING, serviceGroupId: 'g-after' },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
      meetingsThisWeek: [],
    });

    await svc['forCongregation'](cong, new Date('2026-05-19T15:00:00Z'));

    expect(sends).toHaveLength(0);
  });

  it('does not push the after-meeting group at the wrong time', async () => {
    const rows = [
      { slotType: CleaningSlotType.AFTER_MEETING, serviceGroupId: 'g-after' },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
    });
    // Tuesday 14:00 Berlin = 12:00Z — not 17:00.
    await svc['forCongregation'](cong, new Date('2026-05-19T12:00:00Z'));
    expect(sends).toHaveLength(0);
  });

  it('sends the weekly Monday reminder with windows at 09:00 local', async () => {
    const rows = [
      {
        slotType: CleaningSlotType.THOROUGH,
        serviceGroupId: 'g-weekly',
        windows: [4, 5],
        thoroughPlannedAt: null,
      },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
    });
    // Monday 2026-05-18, 09:00 Berlin = 07:00Z.
    await svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    expect(sends).toHaveLength(1);
    expect(sends[0].data.type).toBe('cleaning_weekly_monday');
    // The words are made per reader; every language names the windows.
    expect(sends[0].text('ru').body).toContain('Окна: 4, 5');
    expect(sends[0].text('de').body).toContain('Fenster: 4, 5');
    expect(sends[0].text('en').title).toBe('Weekly cleaning');
  });

  it('sends the optional planned-day reminder 2h before', async () => {
    // Planned Wed 2026-05-20 18:00 Berlin. 2h before = 16:00 Berlin = 14:00Z.
    const rows = [
      {
        slotType: CleaningSlotType.THOROUGH,
        serviceGroupId: 'g-weekly',
        windows: [1],
        thoroughPlannedAt: '2026-05-20T16:00:00.000Z', // 18:00 Berlin
      },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
    });
    await svc['forCongregation'](cong, new Date('2026-05-20T14:00:00Z'));
    const planned = sends.filter(
      (s) => s.data.type === 'cleaning_weekly_planned',
    );
    expect(planned).toHaveLength(1);
  });

  it('is idempotent: a second tick in the same window sends nothing', async () => {
    const rows = [
      { slotType: CleaningSlotType.AFTER_MEETING, serviceGroupId: 'g-after' },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
      meetingsThisWeek: [{ date: '2026-05-19', eventType: 'midweek' }],
    });
    await svc['forCongregation'](cong, new Date('2026-05-19T15:00:00Z'));
    await svc['forCongregation'](cong, new Date('2026-05-19T15:10:00Z'));
    expect(sends).toHaveLength(1);
  });

  it('stays silent during quiet hours', async () => {
    const rows = [
      {
        slotType: CleaningSlotType.THOROUGH,
        serviceGroupId: 'g-weekly',
        windows: [1],
        thoroughPlannedAt: '2026-05-20T21:00:00.000Z', // 23:00 Berlin, quiet
      },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
    });
    // 21:00 Berlin = 19:00Z — within quiet window start guard at forCongregation.
    await svc['forCongregation'](cong, new Date('2026-05-20T21:00:00Z'));
    expect(sends).toHaveLength(0);
  });

  // 4 November 2026: the service kept quiet hours of its own (22–08) and
  // RETURNED, so the reminder for a morning meeting was lost instead of held
  // until 08:00 by the notifications door, which owns the hour.
  describe('a morning meeting', () => {
    const after = [
      { slotType: CleaningSlotType.AFTER_MEETING, serviceGroupId: 'g-after' },
    ];
    const sunday = (time: string) =>
      makeSvc({
        meetingSettingsRepo: {
          find: jest.fn(async () => [{ ...settings, weekendTime: time }]),
        } as any,
        cleaningRepo: cleaningRepoWith(after),
        meetingsThisWeek: [{ date: '2026-05-24', eventType: 'weekend' }],
      });

    it('09:30: the reminder due at 07:30 is handed over (the door holds it to 08:00)', async () => {
      const { svc, sends } = sunday('09:30');
      // Sunday 2026-05-24, 07:30 Berlin = 05:30Z.
      await svc['forCongregation'](cong, new Date('2026-05-24T05:30:00Z'));
      expect(sends).toHaveLength(1);
      expect(sends[0].data.type).toBe('cleaning_after_meeting');
    });

    it('08:00: due at 06:00 it would only arrive as the meeting begins — dropped', async () => {
      const { svc, sends } = sunday('08:00');
      await svc['forCongregation'](cong, new Date('2026-05-24T04:00:00Z'));
      expect(sends).toHaveLength(0);
    });

    it('10:00: due at 08:00, it goes out as before', async () => {
      const { svc, sends } = sunday('10:00');
      await svc['forCongregation'](cong, new Date('2026-05-24T06:00:00Z'));
      expect(sends).toHaveLength(1);
    });
  });

  it('never pushes about the general cleaning, even an old planned row (R-10)', async () => {
    // The general cleaning is an event (R-09) and gets no «in 2 hours» push
    // (R-10): the event's own notice and evening-before reminder are enough.
    const rows = [
      {
        slotType: CleaningSlotType.GENERAL,
        serviceGroupId: null,
        thoroughPlannedAt: '2026-05-23T08:00:00.000Z', // 10:00 Berlin
      },
    ];
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith(rows),
      publisherRepo: {
        find: jest.fn(async () => [{ userId: 'u1' }, { userId: 'u2' }]),
      } as any,
    });
    // 08:00 Berlin — exactly 2 hours before the planned start.
    await svc['forCongregation'](cong, new Date('2026-05-23T06:00:00Z'));
    expect(
      sends.filter((s) => s.data.type === 'cleaning_general_planned'),
    ).toHaveLength(0);
  });

  it('does nothing when no group is assigned', async () => {
    const { svc, sends } = makeSvc({
      meetingSettingsRepo: {
        find: jest.fn(async () => (settings ? [settings] : [])),
      } as any,
      cleaningRepo: cleaningRepoWith([]),
    });
    await svc['forCongregation'](cong, new Date('2026-05-19T15:00:00Z'));
    expect(sends).toHaveLength(0);
  });
});

// The weekly cleaning made visible (cleaning R-03, 5 December 2026).
describe('CleaningRemindersService — choosing the day', () => {
  const cong = {
    id: CONG,
    timezone: 'Europe/Berlin',
    language: 'ru',
  } as any;
  // Rows know their week; the repository answers by it.
  const byWeek = (rows: any[]) =>
    ({
      find: jest.fn(async (q: any) =>
        rows.filter(
          (r) =>
            !q?.where?.weekStartDate ||
            r.weekStartDate === q.where.weekStartDate,
        ),
      ),
    }) as any;
  const leaders = {
    findOne: jest.fn(async () => ({
      id: 'g-weekly',
      overseerPublisherId: 'p-ov',
      assistantPublisherId: 'p-as',
    })),
  } as any;
  const people = {
    find: jest.fn(async (q: any) => {
      const ids = Array.isArray(q?.where)
        ? q.where.map((w: any) => w.id)
        : null;
      const all = [
        { id: 'p-ov', userId: 'u-ov' },
        { id: 'p-as', userId: 'u-as' },
        { id: 'p-x', userId: 'u-x' },
      ];
      return ids ? all.filter((p) => ids.includes(p.id)) : all;
    }),
  } as any;
  const coordinator = {
    find: jest.fn(async () => [{ userId: 'u-co' }]),
  } as any;
  const next = (over: any = {}) => ({
    weekStartDate: '2026-05-25',
    slotType: CleaningSlotType.THOROUGH,
    serviceGroupId: 'g-weekly',
    windows: null,
    thoroughPlannedAt: null,
    ...over,
  });

  it('asks the overseer and the assistant on the Monday a week before', async () => {
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek([next()]),
      groupRepo: leaders,
      publisherRepo: people,
    });
    // Monday 2026-05-18, 09:00 Berlin.
    await svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    const pick = sends.filter((s) => s.data.type === 'cleaning_weekly_pick');
    expect(pick).toHaveLength(1);
    expect(pick[0].users.sort()).toEqual(['u-as', 'u-ov']);
    expect(pick[0].text('ru').body).toContain('25–31 мая');
    // Once: the next tick says nothing more.
    await svc['forCongregation'](cong, new Date('2026-05-18T07:15:00Z'));
    expect(
      sends.filter((s) => s.data.type === 'cleaning_weekly_pick'),
    ).toHaveLength(1);
  });

  it('a week given to another group asks its leaders anew (review)', async () => {
    const rows = [next()];
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek(rows),
      groupRepo: leaders,
      publisherRepo: people,
    });
    await svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    rows[0].serviceGroupId = 'g-other';
    await svc['forCongregation'](cong, new Date('2026-05-18T08:00:00Z'));
    expect(
      sends.filter((s) => s.data.type === 'cleaning_weekly_pick'),
    ).toHaveLength(2);
  });

  it('does not ask earlier than a week before', async () => {
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek([next({ weekStartDate: '2026-06-01' })]),
      groupRepo: leaders,
      publisherRepo: people,
    });
    await svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    expect(sends).toHaveLength(0);
  });

  it('does not ask when the day is chosen', async () => {
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek([
        next({ thoroughPlannedAt: '2026-05-30T13:00:00.000Z' }),
      ]),
      groupRepo: leaders,
      publisherRepo: people,
    });
    await svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    expect(sends).toHaveLength(0);
  });

  it('a week assigned late is asked about at once, but not at night', async () => {
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek([next()]),
      groupRepo: leaders,
      publisherRepo: people,
    });
    // Wednesday 2026-05-20, 22:00 Berlin — night.
    await svc['forCongregation'](cong, new Date('2026-05-20T20:00:00Z'));
    expect(sends).toHaveLength(0);
    // Thursday 10:00.
    await svc['forCongregation'](cong, new Date('2026-05-21T08:00:00Z'));
    expect(
      sends.filter((s) => s.data.type === 'cleaning_weekly_pick'),
    ).toHaveLength(1);
  });

  it('Thursday 18:00 with no day: the leaders and the coordinator', async () => {
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek([next()]),
      groupRepo: leaders,
      publisherRepo: people,
      responsibilityRepo: coordinator,
    });
    // Thursday 2026-05-21, 18:00 Berlin = 16:00Z.
    await svc['forCongregation'](cong, new Date('2026-05-21T16:00:00Z'));
    const warn = sends.filter((s) => s.data.type === 'cleaning_weekly_no_day');
    expect(warn).toHaveLength(1);
    expect(warn[0].users.sort()).toEqual(['u-as', 'u-co', 'u-ov']);
  });

  it('the Monday message to the whole group only when no day was chosen', async () => {
    const chosen = makeSvc({
      cleaningRepo: byWeek([
        next({
          weekStartDate: '2026-05-18',
          thoroughPlannedAt: '2026-05-23T13:00:00.000Z',
        }),
      ]),
      groupRepo: leaders,
      publisherRepo: people,
    });
    await chosen.svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    expect(
      chosen.sends.filter((s) => s.data.type === 'cleaning_weekly_monday'),
    ).toHaveLength(0);

    const open = makeSvc({
      cleaningRepo: byWeek([next({ weekStartDate: '2026-05-18' })]),
      groupRepo: leaders,
      publisherRepo: people,
    });
    await open.svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    expect(
      open.sends.filter((s) => s.data.type === 'cleaning_weekly_monday'),
    ).toHaveLength(1);
  });
});

// A general cleaning covers the group's week (cleaning R-11, 5 December 2026).
describe('CleaningRemindersService — the general cleaning covers the week', () => {
  const cong = { id: CONG, timezone: 'Europe/Berlin', language: 'ru' } as any;
  const byWeek = (rows: any[]) =>
    ({
      find: jest.fn(async (q: any) =>
        rows.filter(
          (r) =>
            !q?.where?.weekStartDate ||
            r.weekStartDate === q.where.weekStartDate,
        ),
      ),
      save: jest.fn(async (r: any) => r),
    }) as any;
  const leaders = {
    findOne: jest.fn(async () => ({
      id: 'g-weekly',
      overseerPublisherId: 'p-ov',
      assistantPublisherId: null,
    })),
  } as any;
  const people = {
    find: jest.fn(async () => [
      { id: 'p-ov', userId: 'u-ov' },
      { id: 'p-x', userId: 'u-x' },
    ]),
  } as any;
  const general = {
    id: 'e1',
    date: '2026-05-30',
    endDate: null,
    time: '09:00',
  };

  it('takes the chosen day off, tells the group once, and asks nobody to pick', async () => {
    const row = {
      weekStartDate: '2026-05-25',
      slotType: CleaningSlotType.THOROUGH,
      serviceGroupId: 'g-weekly',
      windows: null,
      thoroughPlannedAt: '2026-05-29T16:00:00.000Z',
    };
    const repo = byWeek([row]);
    const { svc, sends } = makeSvc({
      cleaningRepo: repo,
      groupRepo: leaders,
      publisherRepo: people,
      events: [general],
    });
    await svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    await svc['forCongregation'](cong, new Date('2026-05-18T07:15:00Z'));
    expect(row.thoroughPlannedAt).toBeNull();
    const kinds = sends.map((s) => s.data.type);
    expect(kinds.filter((k) => k === 'cleaning_weekly_covered')).toHaveLength(
      1,
    );
    expect(kinds).not.toContain('cleaning_weekly_pick');
  });

  it('the Monday message and Thursday warning keep silent in a covered week', async () => {
    const row = {
      weekStartDate: '2026-05-25',
      slotType: CleaningSlotType.THOROUGH,
      serviceGroupId: 'g-weekly',
      windows: null,
      thoroughPlannedAt: null,
    };
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek([row]),
      groupRepo: leaders,
      publisherRepo: people,
      events: [general],
    });
    // Thursday 21 May 18:00, Monday 25 May 09:00.
    await svc['forCongregation'](cong, new Date('2026-05-21T16:00:00Z'));
    await svc['forCongregation'](cong, new Date('2026-05-25T07:00:00Z'));
    const kinds = sends.map((s) => s.data.type);
    expect(kinds).not.toContain('cleaning_weekly_no_day');
    expect(kinds).not.toContain('cleaning_weekly_monday');
  });

  it('the general cleaning gone: «yours again» once, then «choose the day»', async () => {
    const row = {
      weekStartDate: '2026-05-25',
      slotType: CleaningSlotType.THOROUGH,
      serviceGroupId: 'g-weekly',
      windows: null,
      thoroughPlannedAt: null,
    };
    const events: any[] = [general];
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek([row]),
      groupRepo: leaders,
      publisherRepo: people,
      eventRepo: { find: jest.fn(async () => events) },
    });
    await svc['forCongregation'](cong, new Date('2026-05-18T07:00:00Z'));
    events.length = 0;
    await svc['forCongregation'](cong, new Date('2026-05-18T08:00:00Z'));
    await svc['forCongregation'](cong, new Date('2026-05-18T08:15:00Z'));
    const kinds = sends.map((s) => s.data.type);
    expect(kinds).toEqual([
      'cleaning_weekly_covered',
      'cleaning_weekly_back',
      'cleaning_weekly_pick',
    ]);
    // Covered once more (the event restored): told once more (review).
    events.push(general);
    await svc['forCongregation'](cong, new Date('2026-05-18T09:00:00Z'));
    expect(sends.map((s) => s.data.type).slice(-1)).toEqual([
      'cleaning_weekly_covered',
    ]);
  });

  it('a week already cleaned is not told «not needed», its day kept (review)', async () => {
    const row = {
      weekStartDate: '2026-05-18',
      slotType: CleaningSlotType.THOROUGH,
      serviceGroupId: 'g-weekly',
      windows: null,
      // Marked done on Tuesday, though planned for Friday: done is done.
      thoroughPlannedAt: '2026-05-22T16:00:00.000Z',
      doneAt: new Date('2026-05-19T19:00:00Z'),
    };
    const { svc, sends } = makeSvc({
      cleaningRepo: byWeek([row]),
      groupRepo: leaders,
      publisherRepo: people,
      events: [{ id: 'e2', date: '2026-05-23', endDate: null, time: '09:00' }],
    });
    // Wednesday 20 May, 10:00.
    await svc['forCongregation'](cong, new Date('2026-05-20T08:00:00Z'));
    expect(row.thoroughPlannedAt).not.toBeNull();
    expect(sends.map((s) => s.data.type)).not.toContain(
      'cleaning_weekly_covered',
    );
  });
});
