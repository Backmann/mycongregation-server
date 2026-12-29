import type { WeekRulesContext } from '../common/week-rules.service';
import { inMeetingWindow, mondayOf } from './release-window';

const ctx = (over: Partial<WeekRulesContext> = {}): WeekRulesContext =>
  ({
    versions: [
      {
        effectiveFrom: '2020-01-01',
        midweekDow: 3,
        midweekTime: '19:00',
        weekendDow: 7,
        weekendTime: '13:00',
      },
    ],
    visits: [],
    cancelling: [],
    memorials: [],
    flagged: [],
    changed: [],
    ...over,
  }) as unknown as WeekRulesContext;
const at = (h: number, m: number) => h * 60 + m;
const WED = '2026-01-07';
const SUN = '2026-01-11';

describe('no release while a meeting is held', () => {
  it('from half an hour before it until it is certainly over', () => {
    expect(inMeetingWindow(ctx(), WED, at(18, 29))).toBe(false);
    expect(inMeetingWindow(ctx(), WED, at(18, 30))).toBe(true);
    expect(inMeetingWindow(ctx(), WED, at(20, 45))).toBe(true);
    expect(inMeetingWindow(ctx(), WED, at(21, 29))).toBe(true);
    expect(inMeetingWindow(ctx(), WED, at(21, 30))).toBe(false);
    expect(inMeetingWindow(ctx(), SUN, at(13, 21))).toBe(true);
  });

  it('on a day without a meeting, never', () => {
    expect(inMeetingWindow(ctx(), '2026-01-08', at(19, 30))).toBe(false);
    expect(inMeetingWindow(ctx({ versions: [] }), WED, at(19, 30))).toBe(false);
  });

  it('a convention takes the meetings away', () => {
    const away = ctx({
      cancelling: [
        { type: 'circuit_assembly', date: SUN, endDate: SUN },
      ] as never,
    });
    expect(inMeetingWindow(away, SUN, at(13, 21))).toBe(false);
  });

  it('a meeting moved for one week is watched on its new day', () => {
    const moved = ctx({
      moves: [
        {
          weekStartDate: '2026-01-05',
          eventType: 'midweek',
          date: '2026-01-06',
          time: '18:00',
        },
      ] as never,
    });
    expect(inMeetingWindow(moved, WED, at(19, 30))).toBe(false);
    expect(inMeetingWindow(moved, '2026-01-06', at(18, 30))).toBe(true);
  });

  it('the Memorial is watched too', () => {
    const memorial = ctx({
      memorials: [
        { type: 'memorial', date: '2026-01-08', time: '20:00' },
      ] as never,
    });
    expect(inMeetingWindow(memorial, '2026-01-08', at(20, 30))).toBe(true);
  });

  it('and a special meeting of a visit', () => {
    const special = ctx({
      specials: [
        { type: 'special_meeting', date: '2026-01-09', time: '19:00' },
      ] as never,
    });
    expect(inMeetingWindow(special, '2026-01-09', at(19, 30))).toBe(true);
  });

  it('the Monday of any day', () => {
    expect(mondayOf(SUN)).toBe('2026-01-05');
    expect(mondayOf('2026-01-05')).toBe('2026-01-05');
  });
});
