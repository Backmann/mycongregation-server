// The push SDK ships as ESM, which jest does not load; nothing here pushes.
jest.mock('expo-server-sdk', () => ({ Expo: class {} }));

import { EventNotificationsService } from './event-notifications.service';
import { clockStub } from '../common/testing/clock-stub';
import type { SpecialEvent } from '../entities/special-event.entity';

/**
 * Who is told, when, and only once — Berlin, whose evening in late September
 * is UTC+2: 18:00 local is 16:00 UTC.
 */
const ev = (over: Partial<SpecialEvent>): SpecialEvent =>
  ({
    id: 'e1',
    congregationId: 'cong-1',
    title: 'Районный конгресс',
    type: 'circuit_assembly',
    date: '2026-11-08',
    endDate: null,
    time: '09:40',
    timeEnd: null,
    address: 'Kongresssaal Hamm',
    replacesMeeting: false,
    coMidweekDow: null,
    ...over,
  }) as SpecialEvent;

function build(
  events: SpecialEvent[],
  today = '2026-09-27',
  memorialAssignees: string[] = [],
  waiting: SpecialEvent[] = [],
) {
  const notify = jest.fn();
  const users = {
    find: jest.fn().mockResolvedValue([
      { id: 'u-ru', uiLanguage: 'ru' },
      { id: 'u-ru2', uiLanguage: 'ru' },
      { id: 'u-de', uiLanguage: 'de' },
    ]),
  };
  const eventsRepo = {
    find: jest.fn().mockResolvedValue(events),
    createQueryBuilder: () => ({
      where: () => ({ getMany: async () => waiting }),
    }),
  };
  const clock = clockStub('Europe/Berlin');
  jest.spyOn(clock, 'todayFor').mockResolvedValue(today);
  const svc = new EventNotificationsService(
    users as never,
    eventsRepo as never,
    clock,
    { notify } as never,
    { assigneeUserIds: jest.fn(async () => memorialAssignees) } as never,
  );
  return { svc, notify };
}

describe('the evening before', () => {
  // Saturday 7 November 2026; Berlin is UTC+1 after the clocks change.
  const at = (utc: string) => new Date(`2026-11-07T${utc}:00Z`);

  it('not before 18:00 local', async () => {
    const { svc, notify } = build([ev({})]);
    expect(await svc.remindEveningBefore(at('16:59'))).toBe(0); // 17:59
    expect(notify).not.toHaveBeenCalled();
  });

  it('from 18:00 local, with the day in the key', async () => {
    const { svc, notify } = build([ev({})]);
    expect(await svc.remindEveningBefore(at('17:00'))).toBe(1); // 18:00
    expect(notify.mock.calls[0][0].key).toBe('event:e1:eve:2026-11-08');
    expect(notify.mock.calls[0][0].title).toBe('Завтра — Районный конгресс');
  });

  it('waits while a change is still to be told — but not past the last tick', async () => {
    const e = ev({});
    const { svc, notify } = build([e], '2026-11-07', [], [e]);
    expect(await svc.remindEveningBefore(at('17:00'))).toBe(0); // 18:00
    expect(notify).not.toHaveBeenCalled();
    expect(await svc.remindEveningBefore(at('19:45'))).toBe(1); // 20:45
  });

  it('not from 21:00 local — a missed evening does not become a wrong «tomorrow» in the morning', async () => {
    const { svc, notify } = build([ev({})]);
    expect(await svc.remindEveningBefore(at('20:00'))).toBe(0); // 21:00
    expect(notify).not.toHaveBeenCalled();
  });

  it('a visit is reminded on the eve of its midweek meeting', async () => {
    const visit = ev({
      type: 'circuit_overseer_visit',
      title: 'Посещение районного',
      date: '2026-11-02',
      endDate: '2026-11-08',
      coMidweekDow: 7, // an unusual Sunday, to prove the day is taken from the event
    });
    const { svc, notify } = build([visit]);
    expect(await svc.remindEveningBefore(at('17:00'))).toBe(1);
    expect(notify.mock.calls[0][0].key).toBe('event:e1:eve:2026-11-08');
  });

  it('nothing for an event that is not tomorrow', async () => {
    const { svc } = build([ev({ date: '2026-11-09' })]);
    expect(await svc.remindEveningBefore(at('17:00'))).toBe(0);
  });
});

describe('the Memorial, the evening before', () => {
  // Saturday 7 November 2026 at 18:30 Berlin; the Memorial on the 8th.
  const at = new Date('2026-11-07T17:30:00Z');
  const memorial = ev({
    type: 'memorial',
    title: 'Вечеря',
    date: '2026-11-08',
  });

  it('leaves out those with a part — they hear at 19:00 with it', async () => {
    const { svc, notify } = build([memorial], '2026-11-07', ['u-ru2']);
    expect(await svc.remindEveningBefore(at)).toBe(1);
    const sentTo = notify.mock.calls.flatMap((c) => c[0].userIds);
    expect(sentTo.sort()).toEqual(['u-de', 'u-ru']);
  });

  it('everybody else still gets it', async () => {
    const { svc, notify } = build([memorial], '2026-11-07', []);
    await svc.remindEveningBefore(at);
    const sentTo = notify.mock.calls.flatMap((c) => c[0].userIds);
    expect(sentTo.sort()).toEqual(['u-de', 'u-ru', 'u-ru2']);
  });
});

describe('an event for the invited only (10 November 2026)', () => {
  const school = ev({
    title: 'Школа Священного Служения для старейшин',
    type: 'kingdom_ministry_school_elders',
    date: '2026-10-10',
  });
  function withInvited(events: SpecialEvent[], invited: string[] | null) {
    const notify = jest.fn();
    const users = { find: jest.fn().mockResolvedValue([{ id: 'u-all' }]) };
    const clock = clockStub('Europe/Berlin');
    jest.spyOn(clock, 'todayFor').mockResolvedValue('2026-09-27');
    const invitations = invited
      ? {
          invitedUserIds: jest.fn(async () => invited),
          usersByIds: jest.fn(async (ids: string[]) =>
            ids.map((id) => ({ id, uiLanguage: 'ru' })),
          ),
        }
      : undefined;
    const svc = new EventNotificationsService(
      users as never,
      {
        find: jest.fn().mockResolvedValue(events),
        createQueryBuilder: () => ({
          where: () => ({ getMany: async () => [] }),
        }),
      } as never,
      clock,
      { notify } as never,
      { assigneeUserIds: jest.fn(async () => []) } as never,
      invitations as never,
    );
    return { svc, notify };
  }

  it('is reminded a week ahead, in the evening, once', async () => {
    const { svc, notify } = withInvited([school], ['u-elder']);
    // 3 October 2026, 19:00 in Berlin — a week before the 10th.
    await svc.remindWeekBefore(new Date('2026-10-03T17:00:00Z'));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0].key).toBe('event:e1:week:2026-10-10');
    expect(notify.mock.calls[0][0].title).toMatch(/^Через неделю — /);
    // The day before that week: nothing.
    notify.mockClear();
    await svc.remindWeekBefore(new Date('2026-10-02T17:00:00Z'));
    expect(notify).not.toHaveBeenCalled();
  });

  it('an event for everybody gets no week-ahead reminder', async () => {
    const { svc, notify } = withInvited(
      [ev({ date: '2026-10-10' })],
      ['u-elder'],
    );
    await svc.remindWeekBefore(new Date('2026-10-03T17:00:00Z'));
    expect(notify).not.toHaveBeenCalled();
  });
});
