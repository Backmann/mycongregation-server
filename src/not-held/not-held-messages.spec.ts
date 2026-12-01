import { givenBackMessage, notHeldMessage } from './not-held-messages';

describe('the notice to whoever lost a part to a meeting not held', () => {
  const input = {
    kind: 'weekend' as const,
    date: '2027-03-28',
    reason: 'congress' as const,
    items: ['Ordner im Saal'],
  };

  it('says the meeting, its day, why, and what was his — in each language', () => {
    expect(notHeldMessage(input, 'de')).toEqual({
      title: 'Ihre Aufgabe entfällt',
      body: 'Die Wochenendzusammenkunft am Sonntag, 28. März findet nicht statt — in dieser Woche ist ein Kongress. Entfällt: Ordner im Saal.',
    });
    expect(
      notHeldMessage({ ...input, items: ['Hall attendant'] }, 'en').body,
    ).toBe(
      'The weekend meeting on Sunday 28 March is not held — there is a convention this week. Taken off: Hall attendant.',
    );
    expect(
      notHeldMessage(
        {
          ...input,
          kind: 'midweek',
          date: '2027-03-24',
          reason: 'memorial',
          items: ['Распорядитель в зале'],
        },
        'ru',
      ).body,
    ).toBe(
      'Будняя встреча (среда, 24 марта) не проводится — на этой неделе Вечеря воспоминания. Снято: Распорядитель в зале.',
    );
  });

  it('a meeting with no day of its own is still named; with nothing listed, no «Снято»', () => {
    expect(
      notHeldMessage(
        { ...input, date: null, reason: 'replaced', items: [] },
        'ru',
      ).body,
    ).toBe('Выходная встреча не проводится — её заменяет особое событие.');
  });

  it('several items: the title says so; «Вернуть»: the same meeting, back', () => {
    expect(notHeldMessage({ ...input, items: ['A', 'B'] }, 'ru').title).toBe(
      'Ваши назначения сняты',
    );
    expect(
      givenBackMessage({ kind: 'midweek', date: '2027-03-24' }, 'ru'),
    ).toEqual({
      title: 'Назначение снова в программе',
      body: 'Будняя встреча (среда, 24 марта): снятие отменено — ваше назначение снова в программе.',
    });
    expect(givenBackMessage({ kind: 'weekend', date: null }, 'de').body).toBe(
      'Die Wochenendzusammenkunft: das Streichen wurde rückgängig gemacht — Ihre Aufgabe steht wieder im Programm.',
    );
  });
});
