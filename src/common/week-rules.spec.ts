import { weekRules, isoDowOf, meetingTimeOn } from './week-rules';

// Monday 2026-04-06. Midweek meeting Thursday (dow 4), weekend Sunday (dow 7).
const WEEK = '2026-04-06';
const VERSIONS = [
  { effectiveFrom: '2020-01-01', midweekDow: 4, weekendDow: 7 },
];

const rules = (events: Parameters<typeof weekRules>[0]['events']) =>
  weekRules({ weekStart: WEEK, versions: VERSIONS, events });

describe('an ordinary week', () => {
  it('holds both meetings on the days the settings name', () => {
    const r = rules([]);
    expect(r.meetings).toEqual([
      { date: '2026-04-09', kind: 'midweek' }, // Thursday
      { date: '2026-04-12', kind: 'weekend' }, // Sunday
    ]);
    expect(r.meetingsHeld).toBe(true);
  });
});

describe('a convention or assembly week', () => {
  // This is the case the old server rule got wrong. It asked whether the event
  // covered the MEETING'S date, so a Friday-to-Sunday convention left the
  // Thursday midweek meeting standing and the secretary was asked to record
  // attendance at a meeting nobody held.
  it('holds no meetings at all when a three-day convention covers only the weekend', () => {
    const r = rules([
      {
        type: 'regional_convention',
        date: '2026-04-10',
        endDate: '2026-04-12',
      },
    ]);
    expect(r.meetings).toEqual([]);
    expect(r.meetingsHeld).toBe(false);
  });

  it('holds no meetings at all when a one-day assembly falls on the Saturday', () => {
    // Neither the Thursday nor the Sunday meeting is covered by the Saturday,
    // so the old rule kept BOTH of them.
    const r = rules([{ type: 'circuit_assembly', date: '2026-04-11' }]);
    expect(r.meetings).toEqual([]);
    expect(r.meetingsHeld).toBe(false);
  });

  it('names the days the congress itself covers, for whoever needs them', () => {
    const r = rules([
      {
        type: 'regional_convention',
        date: '2026-04-10',
        endDate: '2026-04-12',
      },
    ]);
    expect(r.congressDays).toEqual(['2026-04-10', '2026-04-11', '2026-04-12']);
  });

  it('cancels the week even when the convention only reaches into it', () => {
    // Convention running from the previous week into Monday and Tuesday.
    const r = rules([
      {
        type: 'regional_convention',
        date: '2026-04-03',
        endDate: '2026-04-07',
      },
    ]);
    expect(r.meetingsHeld).toBe(false);
  });
});

describe('the Memorial', () => {
  it('takes the midweek meeting when it falls on a weekday, whatever day that meeting is', () => {
    // Wednesday, while the midweek meeting is a Thursday.
    const r = rules([{ type: 'memorial', date: '2026-04-08' }]);
    expect(r.memorialTakes).toBe('midweek');
    expect(r.meetings).toEqual([{ date: '2026-04-12', kind: 'weekend' }]);
  });

  it('takes the weekend meeting when it falls at the weekend', () => {
    // Saturday, while the weekend meeting is a Sunday.
    const r = rules([{ type: 'memorial', date: '2026-04-11' }]);
    expect(r.memorialTakes).toBe('weekend');
    expect(r.meetings).toEqual([{ date: '2026-04-09', kind: 'midweek' }]);
  });

  it('takes nothing in a convention week — there is nothing left to take', () => {
    const r = rules([
      { type: 'memorial', date: '2026-04-08' },
      {
        type: 'regional_convention',
        date: '2026-04-10',
        endDate: '2026-04-12',
      },
    ]);
    expect(r.meetings).toEqual([]);
  });

  it('is ignored when it falls outside the week', () => {
    const r = rules([{ type: 'memorial', date: '2026-04-15' }]);
    expect(r.memorialTakes).toBeNull();
    expect(r.meetings).toHaveLength(2);
  });
});

describe('a circuit-overseer visit', () => {
  it('moves the midweek meeting to Tuesday by default and leaves the weekend alone', () => {
    const r = rules([{ type: 'circuit_overseer_visit', date: '2026-04-06' }]);
    expect(r.meetings).toEqual([
      { date: '2026-04-07', kind: 'midweek' }, // Tuesday
      { date: '2026-04-12', kind: 'weekend' },
    ]);
  });

  it('follows the day recorded on the visit rather than the default', () => {
    const r = rules([
      { type: 'circuit_overseer_visit', date: '2026-04-06', coMidweekDow: 3 },
    ]);
    expect(r.dateOf('midweek')).toBe('2026-04-08'); // Wednesday
  });

  it('still gives the midweek meeting to a weekday Memorial, and keeps the moved day for nothing', () => {
    // Both in one week: the visit moves the midweek meeting, the Memorial then
    // takes it. The weekend meeting is held as usual.
    const r = rules([
      { type: 'circuit_overseer_visit', date: '2026-04-06' },
      { type: 'memorial', date: '2026-04-08' },
    ]);
    expect(r.dateOf('midweek')).toBe('2026-04-07');
    expect(r.meetings).toEqual([{ date: '2026-04-12', kind: 'weekend' }]);
  });
});

describe('missing settings', () => {
  it('holds nothing when no version is recorded', () => {
    expect(
      weekRules({ weekStart: WEEK, versions: [], events: [] }).meetings,
    ).toEqual([]);
  });

  it('skips a meeting whose weekday is not set', () => {
    const r = weekRules({
      weekStart: WEEK,
      versions: [
        { effectiveFrom: '2020-01-01', midweekDow: 4, weekendDow: null },
      ],
      events: [],
    });
    expect(r.meetings).toEqual([{ date: '2026-04-09', kind: 'midweek' }]);
  });
});

describe('isoDowOf', () => {
  it('counts Monday as 1 and Sunday as 7', () => {
    expect(isoDowOf('2026-04-06')).toBe(1);
    expect(isoDowOf('2026-04-12')).toBe(7);
  });
});

describe('an event flagged «в этот день обычной встречи нет»', () => {
  it('takes the meeting whose day it covers', () => {
    // Special talk on the Thursday — the midweek meeting's own day.
    const r = rules([
      { type: 'special_talk', date: '2026-04-09', replacesMeeting: true },
    ]);
    expect(r.meetings).toEqual([{ date: '2026-04-12', kind: 'weekend' }]);
  });

  it('takes nothing when it falls on a day no meeting uses', () => {
    // Saturday, while the weekend meeting is the Sunday. Unlike the Memorial,
    // an ordinary event does not stand in for "the weekend" as a whole.
    const r = rules([
      { type: 'special_talk', date: '2026-04-11', replacesMeeting: true },
    ]);
    expect(r.meetings).toHaveLength(2);
    expect(r.replacedBy('weekend')).toBeNull();
  });

  it('covers a meeting inside a multi-day event', () => {
    const r = rules([
      {
        type: 'other',
        date: '2026-04-08',
        endDate: '2026-04-10',
        replacesMeeting: true,
      },
    ]);
    expect(r.replacedBy('midweek')).not.toBeNull();
    expect(r.meetings).toEqual([{ date: '2026-04-12', kind: 'weekend' }]);
  });

  it('is ignored when the flag is not set', () => {
    const r = rules([{ type: 'special_talk', date: '2026-04-09' }]);
    expect(r.meetings).toHaveLength(2);
  });

  it('does not judge a second time an event that has a rule of its own', () => {
    // A Memorial carrying the flag as well: it goes by the KIND OF DAY, so the
    // Saturday Memorial takes the Sunday weekend meeting and leaves the
    // midweek one — the flag must not additionally remove anything.
    const r = rules([
      { type: 'memorial', date: '2026-04-11', replacesMeeting: true },
    ]);
    expect(r.meetings).toEqual([{ date: '2026-04-09', kind: 'midweek' }]);
  });

  it('does not cancel the midweek meeting a circuit visit merely moved', () => {
    const r = rules([
      {
        type: 'circuit_overseer_visit',
        date: '2026-04-07',
        replacesMeeting: true,
      },
    ]);
    expect(r.meetings).toEqual([
      { date: '2026-04-07', kind: 'midweek' },
      { date: '2026-04-12', kind: 'weekend' },
    ]);
  });

  it('has nothing to take in a convention week', () => {
    const r = rules([
      { type: 'special_talk', date: '2026-04-09', replacesMeeting: true },
      {
        type: 'regional_convention',
        date: '2026-04-10',
        endDate: '2026-04-12',
      },
    ]);
    expect(r.meetings).toEqual([]);
  });
});

// 4 November 2026: the hour of a meeting is the rules' answer too, so a
// reminder, a notice and the month table cannot each pick their own.
describe('the hour a meeting begins', () => {
  const timed = [
    {
      effectiveFrom: '2020-01-01',
      midweekDow: 4,
      weekendDow: 7,
      midweekTime: '19:00:00',
      weekendTime: '13:00',
    },
  ];
  const at = (events: Parameters<typeof weekRules>[0]['events']) =>
    weekRules({ weekStart: WEEK, versions: timed, events });

  it('is the settings hour in an ordinary week', () => {
    const r = at([]);
    expect(r.timeOf('midweek')).toBe('19:00');
    expect(r.timeOf('weekend')).toBe('13:00');
  });

  it('is the event hour on a day kept «with changes»', () => {
    const r = at([
      {
        type: 'other',
        date: '2026-04-12',
        meetingMode: 'changed',
        meetingTime: '10:00',
      },
    ]);
    expect(r.timeOf('weekend')).toBe('10:00');
    expect(r.timeOf('midweek')).toBe('19:00');
  });

  it('follows the meeting to the day a circuit visit moves it to', () => {
    const r = at([
      {
        type: 'circuit_overseer_visit',
        date: '2026-04-07',
        endDate: '2026-04-12',
        coMidweekDow: 2,
      },
      {
        type: 'other',
        date: '2026-04-07',
        meetingMode: 'changed',
        meetingTime: '18:30',
      },
    ]);
    expect(r.dateOf('midweek')).toBe('2026-04-07');
    expect(r.timeOf('midweek')).toBe('18:30');
  });

  it('ignores an hour given on another day of the week', () => {
    const r = at([
      {
        type: 'other',
        date: '2026-04-10',
        meetingMode: 'changed',
        meetingTime: '10:00',
      },
    ]);
    expect(r.timeOf('midweek')).toBe('19:00');
    expect(r.timeOf('weekend')).toBe('13:00');
  });

  it('is null when nothing is recorded', () => {
    const r = weekRules({ weekStart: WEEK, versions: [], events: [] });
    expect(r.timeOf('midweek')).toBeNull();
  });

  it('keeps the other rules as they were: an hour is not a cancellation', () => {
    const r = at([
      {
        type: 'other',
        date: '2026-04-09',
        meetingMode: 'changed',
        meetingTime: '20:00',
      },
    ]);
    expect(r.meetings).toEqual([
      { date: '2026-04-09', kind: 'midweek' },
      { date: '2026-04-12', kind: 'weekend' },
    ]);
  });
});

describe('where a meeting is held', () => {
  const placed = [
    {
      effectiveFrom: '2020-01-01',
      midweekDow: 4,
      weekendDow: 7,
      address: 'Musterstraße 1',
    },
  ];
  const at = (events: Parameters<typeof weekRules>[0]['events']) =>
    weekRules({ weekStart: WEEK, versions: placed, events });

  it('is the settings address in an ordinary week', () => {
    expect(at([]).placeOf('weekend')).toBe('Musterstraße 1');
  });

  it('is the event address on a day kept «with changes»', () => {
    const r = at([
      {
        type: 'other',
        date: '2026-04-12',
        meetingMode: 'changed',
        meetingAddress: ' Stadthalle ',
      },
    ]);
    expect(r.placeOf('weekend')).toBe('Stadthalle');
    expect(r.placeOf('midweek')).toBe('Musterstraße 1');
  });

  it('an event with another hour but no address keeps the hall', () => {
    const r = at([
      {
        type: 'other',
        date: '2026-04-12',
        meetingMode: 'changed',
        meetingTime: '10:00',
      },
    ]);
    expect(r.placeOf('weekend')).toBe('Musterstraße 1');
  });
});

describe('a meeting moved for one week (4 November 2026)', () => {
  const V = [
    {
      effectiveFrom: '2020-01-01',
      midweekDow: 4,
      weekendDow: 7,
      midweekTime: '19:00',
      weekendTime: '10:00',
      address: 'Musterstraße 1',
    },
  ];
  const move = {
    weekStartDate: WEEK,
    eventType: 'midweek',
    date: '2026-04-07',
    time: '18:30',
    address: null,
  };
  const at = (
    events: Parameters<typeof weekRules>[0]['events'],
    moves: Parameters<typeof weekRules>[0]['moves'],
  ) => weekRules({ weekStart: WEEK, versions: V, events, moves });

  it('holds the meeting on the new day, at the new hour, at the hall', () => {
    const r = at([], [move]);
    expect(r.dateOf('midweek')).toBe('2026-04-07');
    expect(r.timeOf('midweek')).toBe('18:30');
    expect(r.placeOf('midweek')).toBe('Musterstraße 1');
    expect(r.moveOf('midweek')).toEqual(move);
    expect(r.meetings).toEqual([
      { date: '2026-04-07', kind: 'midweek' },
      { date: '2026-04-12', kind: 'weekend' },
    ]);
  });

  it('takes the place written on the move', () => {
    const r = at([], [{ ...move, address: ' Stadthalle ' }]);
    expect(r.placeOf('midweek')).toBe('Stadthalle');
  });

  it('moves the weekend meeting just the same, and only that one', () => {
    const r = at(
      [],
      [{ ...move, eventType: 'weekend', date: '2026-04-11', time: '15:00' }],
    );
    expect([r.dateOf('weekend'), r.timeOf('weekend')]).toEqual([
      '2026-04-11',
      '15:00',
    ]);
    expect([r.dateOf('midweek'), r.timeOf('midweek')]).toEqual([
      '2026-04-09',
      '19:00',
    ]);
  });

  it('counts only in its own week', () => {
    const r = weekRules({
      weekStart: '2026-04-13',
      versions: V,
      events: [],
      moves: [move],
    });
    expect(r.dateOf('midweek')).toBe('2026-04-16');
    expect(r.moveOf('midweek')).toBeNull();
  });

  it('never overrides a visit: the visit sets the midweek day', () => {
    const r = at(
      [{ type: 'circuit_overseer_visit', date: '2026-04-06', coMidweekDow: 2 }],
      [{ ...move, date: '2026-04-08' }],
    );
    expect(r.dateOf('midweek')).toBe('2026-04-07');
    expect(r.moveOf('midweek')).toBeNull();
  });

  it('does not bring back a meeting a convention cancels', () => {
    const r = at(
      [
        {
          type: 'regional_convention',
          date: '2026-04-10',
          endDate: '2026-04-12',
        },
      ],
      [move],
    );
    expect(r.meetings).toEqual([]);
  });

  it('the hour helper used by attendance answers the moved day, and only it', () => {
    expect(meetingTimeOn('2026-04-07', 'midweek', V[0], [], [move])).toBe(
      '18:30',
    );
    expect(meetingTimeOn('2026-04-09', 'midweek', V[0], [], [move])).toBe(
      '19:00',
    );
    expect(meetingTimeOn('2026-04-07', 'weekend', V[0], [], [move])).toBe(
      '10:00',
    );
  });
});

describe('a special meeting of a branch visit (special-events R-12)', () => {
  const special = (replacesKind: 'midweek' | 'weekend' | null) => ({
    type: 'special_meeting',
    date: '2026-04-11', // the Saturday
    time: '16:00',
    replacesKind,
  });

  it('extra: both meetings stay, the special one is named apart', () => {
    const r = rules([special(null)]);
    expect(r.meetings).toEqual([
      { date: '2026-04-09', kind: 'midweek' },
      { date: '2026-04-12', kind: 'weekend' },
    ]);
    expect(r.special?.date).toBe('2026-04-11');
    expect(r.specialTakes).toBeNull();
  });

  it('in place of the weekend meeting: the Sunday is not held', () => {
    const r = rules([special('weekend')]);
    expect(r.meetings).toEqual([{ date: '2026-04-09', kind: 'midweek' }]);
    expect(r.specialTakes).toBe('weekend');
    // The same answer as the app's: it is what replaces the Sunday.
    expect(r.replacedBy('weekend')?.type).toBe('special_meeting');
    expect(r.replacedBy('midweek')).toBeNull();
  });

  it('is not an event that changes the week by itself', () => {
    const r = rules([special(null)]);
    expect(r.meetingsHeld).toBe(true);
  });

  it('none in a convention week', () => {
    const r = rules([
      special(null),
      {
        type: 'regional_convention',
        date: '2026-04-10',
        endDate: '2026-04-12',
      },
    ]);
    expect([r.special, r.specialTakes, r.meetings]).toEqual([null, null, []]);
  });
});
