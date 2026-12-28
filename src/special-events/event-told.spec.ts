import { eventMessage, noteLine, reminderMessage } from './event-messages';
import { EventToTell, toldOf, whatToSay } from './event-told';
import { assertEventDates, assertEventShape } from './event-shape';

const ev = (over: Partial<EventToTell> = {}): EventToTell => ({
  title: 'Субботник',
  type: null,
  date: '2027-04-10',
  endDate: null,
  time: '11:30',
  timeEnd: null,
  address: 'Hamm, A 1',
  replacesMeeting: false,
  note: null,
  programUrl: null,
  ...over,
});
const told = (over: Partial<EventToTell> = {}) => toldOf(ev(over), true);

describe('what is to be said about an event', () => {
  it('a new one is announced; one removed before that, never', () => {
    expect(whatToSay(null, ev(), true, false)?.change).toBe('created');
    expect(whatToSay(null, ev(), false, false)).toBeNull();
  });

  it('changed and put back: nothing', () => {
    expect(whatToSay(told(), ev(), true, false)).toBeNull();
  });

  it('back to an hour said long ago IS a change from what was said last', () => {
    // 14:00 said, then 11:30 said, then 14:00 again: people had 11:30.
    const say = whatToSay(told(), ev({ time: '14:00' }), true, false);
    expect(say?.change).toBe('changed');
    expect(eventMessage('changed', say!.about, 'ru', say!.extras).body).toBe(
      'Теперь: Суббота, 10 апреля · начало в 14:00 · Hamm, A 1.',
    );
  });

  it('a cancellation names the day people were told, not the last edit', () => {
    const say = whatToSay(told(), ev({ date: '2027-05-01' }), false, false);
    expect(say?.change).toBe('cancelled');
    expect(eventMessage('cancelled', say!.about, 'ru').body).toContain(
      '10 апреля',
    );
  });

  it('removed and brought back before it was said: nothing; after: on again', () => {
    expect(whatToSay(told(), ev(), true, false)).toBeNull();
    expect(whatToSay(toldOf(ev(), false), ev(), true, false)?.change).toBe(
      'restored',
    );
  });

  it('a new name, note or link is told only when asked', () => {
    for (const over of [
      { title: 'Уборка двора' },
      { note: 'Возьмите перчатки' },
      { programUrl: 'https://example.org/p' },
    ]) {
      expect(whatToSay(told(), ev(over), true, false)).toBeNull();
      expect(whatToSay(told(), ev(over), true, true)?.change).toBe('changed');
    }
    // Asked, but nothing is different.
    expect(whatToSay(told(), ev(), true, true)).toBeNull();
  });

  it('says what changed, in each language', () => {
    const say = whatToSay(
      told(),
      ev({
        title: 'Уборка двора',
        note: '**Возьмите** _перчатки_\n• воду',
        programUrl: 'https://example.org/p',
      }),
      true,
      true,
    )!;
    const body = (l: 'ru' | 'de' | 'en') =>
      eventMessage('changed', say.about, l, say.extras).body;
    expect(body('ru')).toBe(
      'Раньше называлось: «Субботник». Суббота, 10 апреля · начало в 11:30 · Hamm, A 1. Есть ссылка на программу. Возьмите перчатки • воду',
    );
    expect(body('de')).toContain('Bisher: „Субботник“.');
    expect(body('en')).toContain('A link to the programme has been added.');
  });
});

describe('a note or a link taken away', () => {
  it('is said, not left to be guessed', () => {
    const was = told({ note: 'Лопаты', programUrl: 'https://example.org/p' });
    const say = whatToSay(was, ev(), true, true)!;
    const body = eventMessage('changed', say.about, 'ru', say.extras).body;
    expect(body).toContain('Ссылки на программу больше нет.');
    expect(body).toContain('Прежняя заметка больше не действует.');
  });
});

describe('the note in a message', () => {
  it('leaves a web address as it is', () => {
    expect(noteLine('_вот_ https://x.org/_foo_/a и _там_')).toBe(
      'вот https://x.org/_foo_/a и там',
    );
  });

  it('is one line without marks, cut at a word', () => {
    expect(noteLine(null)).toBeNull();
    expect(noteLine('  \n ')).toBeNull();
    expect(noteLine('file_name_x остаётся')).toBe('file_name_x остаётся');
    const long = noteLine('слово '.repeat(60))!;
    expect(long.length).toBeLessThanOrEqual(161);
    expect(long.endsWith('слово…')).toBe(true);
  });

  it('comes with the reminder of the evening before', () => {
    expect(reminderMessage(ev({ note: 'Возьмите перчатки' }), 'ru').body).toBe(
      'Начало в 11:30 · Hamm, A 1. Возьмите перчатки',
    );
  });

  it('not with a special meeting: that note stays on its page', () => {
    const e = ev({ type: 'special_meeting', note: 'Только для организаторов' });
    expect(reminderMessage(e, 'ru').body).not.toContain('организаторов');
  });
});

describe('the days of an event', () => {
  const code = (f: () => void) => {
    try {
      f();
      return null;
    } catch (e) {
      return (e as { response: { code: string } }).response.code;
    }
  };
  const days = (
    date: string,
    endDate: string | null,
    type: string | null = null,
  ) => code(() => assertEventDates({ type, date, endDate }, null));

  it('are real, in order, near enough and not endless', () => {
    expect(days('2027-02-28', null)).toBeNull();
    expect(days('2027-02-31', null)).toBe('EVENT_DATE_INVALID');
    expect(days('2027-04-10', '2027-04-31')).toBe('EVENT_DATE_INVALID');
    expect(days('2027-04-10', '2027-04-09')).toBe('EVENT_END_BEFORE_START');
    expect(days('2199-04-10', null)).toBe('EVENT_DATE_INVALID');
    expect(days('2027-08-10', '2037-08-12', 'regional_convention')).toBe(
      'EVENT_TOO_LONG',
    );
    expect(days('2027-08-10', '2027-08-12', 'regional_convention')).toBeNull();
    expect(days('2027-09-01', '2027-11-30', 'campaign')).toBeNull();
    // For the record: a past event may be entered.
    expect(days('2024-04-10', null)).toBeNull();
  });

  it('an old record with odd days keeps them: only a change is checked', () => {
    const odd = { type: null, date: '2027-01-01', endDate: '2030-01-01' };
    expect(code(() => assertEventDates(odd, odd))).toBeNull();
  });

  it('over several days the end is on the last one', () => {
    const shape = (endDate: string | null) =>
      code(() =>
        assertEventShape(
          {
            title: 'x',
            date: '2027-04-12',
            endDate,
            time: '18:00',
            timeEnd: '10:00',
          },
          null,
        ),
      );
    expect(shape('2027-04-13')).toBeNull();
    expect(shape(null)).toBe('EVENT_TIME_ORDER');
    expect(shape('2027-04-12')).toBe('EVENT_TIME_ORDER');
  });

  it('a name of spaces is no name', () => {
    expect(
      code(() => assertEventShape({ title: '   ', date: '2027-04-12' }, null)),
    ).toBe('EVENT_TITLE_NEEDED');
  });
});
