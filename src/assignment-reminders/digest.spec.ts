import {
  DigestLine,
  ReminderItem,
  ReminderMark,
  partnerChangeOf,
  planDigest,
  withPair,
  writeDigest,
} from './digest';

const part = (over: Partial<ReminderItem> = {}): ReminderItem => ({
  type: 'part',
  id: 'a1',
  date: '2026-10-22',
  kind: 'midweek',
  labelKey: 'bible_reading',
  labelTitle: null,
  assistant: false,
  slot: null,
  ...over,
});
const markOf = (i: ReminderItem): ReminderMark => ({ ...i });

/** The evenings on which a line is produced for an item on the 22nd. */
function evenings(item: ReminderItem, ladder: 'full' | 'short', told = true) {
  const out: number[] = [];
  for (let d = 30; d >= 0; d--) {
    const today = new Date(Date.parse('2026-10-22T00:00:00Z') - d * 864e5)
      .toISOString()
      .slice(0, 10);
    const plan = planDigest({
      today,
      ladder,
      items: [item],
      marks: told ? [markOf(item)] : [],
    });
    if (plan.lines.length) out.push(d);
  }
  return out;
}

describe('the ladder', () => {
  // Lionel's own words, 1 October: «за три недели, за две недели, за одну
  // неделю, за три дня и за один день».
  it('recalls a part 21, 14, 7, 3 and 1 day before', () => {
    expect(evenings(part(), 'full')).toEqual([21, 14, 7, 3, 1]);
  });

  it('recalls a duty a week before and the evening before, nothing more', () => {
    expect(
      evenings(part({ type: 'duty', labelKey: 'microphone' }), 'full'),
    ).toEqual([7, 1]);
  });

  it('the short ladder keeps the week and the evening before', () => {
    expect(evenings(part(), 'short')).toEqual([7, 1]);
  });

  it('says nothing on the day itself or after it', () => {
    const plan = planDigest({
      today: '2026-10-22',
      ladder: 'full',
      items: [part()],
      marks: [],
    });
    expect(plan.lines).toEqual([]);
  });
});

describe('the first word about an item', () => {
  // «Применить тихо» is silent now, not for ever: assigned ten days ahead and
  // never announced, the person hears at seven — and hears it as news.
  it('waits for the next step and is said as an assignment', () => {
    const at = (today: string) =>
      planDigest({ today, ladder: 'full', items: [part()], marks: [] });

    expect(at('2026-10-12').lines).toEqual([]); // 10 days: no step
    expect(at('2026-10-13').lines).toEqual([]); // 9 days
    const seven = at('2026-10-15');
    expect(seven.lines).toHaveLength(1);
    expect(seven.lines[0].tone).toBe('new');
    expect(seven.mark).toEqual([part()]);
  });

  it('is a reminder once it has been said', () => {
    const plan = planDigest({
      today: '2026-10-15',
      ladder: 'full',
      items: [part()],
      marks: [markOf(part())],
    });
    expect(plan.lines[0].tone).toBe('reminder');
    expect(plan.mark).toEqual([]);
  });

  it('a step that has passed is not caught up', () => {
    // 20 days ahead: the 21-day step is behind; the next word is at 14.
    const plan = planDigest({
      today: '2026-10-02',
      ladder: 'full',
      items: [part()],
      marks: [],
    });
    expect(plan.lines).toEqual([]);
  });
});

describe('an assignment taken away', () => {
  it('is said to whoever had been told, and the mark is dropped', () => {
    const plan = planDigest({
      today: '2026-10-17',
      ladder: 'full',
      items: [],
      marks: [markOf(part())],
    });
    expect(plan.lines).toHaveLength(1);
    expect(plan.lines[0].tone).toBe('cancelled');
    expect(plan.forget).toEqual([markOf(part())]);
  });

  // Nobody was told, so there is nothing to take back.
  it('is not said to somebody who never heard of it', () => {
    const plan = planDigest({
      today: '2026-10-17',
      ladder: 'full',
      items: [],
      marks: [],
    });
    expect(plan.lines).toEqual([]);
  });

  it('a mark whose day has passed goes without a word', () => {
    const plan = planDigest({
      today: '2026-10-23',
      ladder: 'full',
      items: [],
      marks: [markOf(part())],
    });
    expect(plan.lines).toEqual([]);
    expect(plan.forget).toHaveLength(1);
  });

  it('on any evening, not only on a step', () => {
    // 5 days before is no step of the ladder; a cancellation does not wait.
    const plan = planDigest({
      today: '2026-10-17',
      ladder: 'short',
      items: [],
      marks: [markOf(part())],
    });
    expect(plan.lines[0].tone).toBe('cancelled');
  });
});

describe('a meeting that moved', () => {
  it('moves the mark with it, without a word', () => {
    const moved = part({ date: '2026-10-20' });
    const plan = planDigest({
      today: '2026-10-10',
      ladder: 'full',
      items: [moved],
      marks: [markOf(part())],
    });
    expect(plan.lines).toEqual([]);
    expect(plan.mark).toEqual([moved]);
    expect(plan.forget).toEqual([]);
  });
});

describe('the digest as it is read', () => {
  const line = (
    tone: DigestLine['tone'],
    daysLeft: number,
    over: Partial<ReminderItem> = {},
  ): DigestLine => ({ tone, daysLeft, item: part(over) });

  it('news is headed «Вам назначено» and says how far off it is', () => {
    const t = writeDigest([line('new', 21)], 'ru')!;
    expect(t.title).toBe('Вам назначено');
    expect(t.body).toBe(
      'Чт 22 октября (через 3 недели), встреча среди недели: Чтение Библии',
    );
  });

  it('THE CASE: a student part says what he prepares — its lesson and setting (23 November 2026)', () => {
    const t = writeDigest(
      [
        line('reminder', 14, {
          labelKey: 'apply_yourself_1',
          labelTitle: 'Начинайте разговор: ПРОПОВЕДЬ ПО ДОМАМ. Текст…',
          with: ['Кох Виктория'],
          lesson: 'lmd урок 3, пункт 3',
          setting: 'house',
        }),
      ],
      'ru',
    )!;
    expect(t.body).toBe(
      'Чт 22 октября (через 2 недели), встреча среди недели: Начинайте разговор (помощник: Кох Виктория) — lmd урок 3, пункт 3, по домам',
    );
  });

  it('a lesson without a setting, and the other languages', () => {
    const reading = line('reminder', 7, { lesson: 'th урок 10' });
    const informal = line('reminder', 7, {
      labelKey: 'apply_yourself_2',
      labelTitle: 'Развивайте интерес: x',
      lesson: 'lmd урок 7, пункт 4',
      setting: 'informal',
    });
    expect(writeDigest([informal], 'ru')!.body).toMatch(
      /Развивайте интерес — lmd урок 7, пункт 4, неформально$/,
    );
    const pub = line('reminder', 7, {
      labelKey: 'apply_yourself_3',
      labelTitle: 'Начинайте разговор: x',
      setting: 'public',
    });
    expect(writeDigest([pub], 'ru')!.body).toMatch(
      /Начинайте разговор — в общественных местах$/,
    );
    expect(writeDigest([reading], 'ru')!.body).toMatch(
      /Чтение Библии — th урок 10$/,
    );
    const talk = line('reminder', 7, {
      labelKey: 'apply_yourself_2',
      labelTitle: 'Talk: x',
      lesson: 'th lesson 7',
      setting: 'public',
    });
    expect(writeDigest([talk], 'en')!.body).toMatch(
      / — th lesson 7, public witnessing$/,
    );
    expect(
      writeDigest(
        [{ ...talk, item: { ...talk.item, setting: 'informal' } }],
        'de',
      )!.body,
    ).toMatch(/ — th lesson 7, informelles Zeugnisgeben$/);
  });

  it('nothing is added to a part without them, to a duty, or to a cancellation', () => {
    expect(writeDigest([line('reminder', 7)], 'ru')!.body).toMatch(
      /Чтение Библии$/,
    );
    const duty = line('reminder', 7, {
      type: 'duty',
      id: 'd1',
      labelKey: 'microphone',
      slot: 1,
      lesson: 'th урок 1',
    });
    expect(writeDigest([duty], 'ru')!.body).toMatch(/Микрофон 1$/);
    const gone = line('cancelled', 7, { lesson: 'th урок 10' });
    expect(writeDigest([gone], 'ru')!.body).not.toContain('урок');
  });

  it('a lesson has commas of its own: with one said, the things of a meeting are parted by «; »', () => {
    const t = writeDigest(
      [
        line('reminder', 7, {
          labelKey: 'apply_yourself_1',
          labelTitle: 'Начинайте разговор: x',
          lesson: 'lmd урок 3, пункт 3',
          setting: 'house',
          order: 6,
        }),
        line('reminder', 7, {
          type: 'duty',
          id: 'd1',
          labelKey: 'microphone',
          slot: 1,
          order: 99,
        }),
      ],
      'ru',
    )!;
    expect(t.body).toMatch(
      /Начинайте разговор — lmd урок 3, пункт 3, по домам; Микрофон 1$/,
    );
    // Without a lesson: commas, as always.
    const plain = writeDigest(
      [
        line('reminder', 7),
        line('reminder', 7, {
          type: 'duty',
          id: 'd1',
          labelKey: 'microphone',
          slot: 1,
        }),
      ],
      'ru',
    )!;
    expect(plain.body).toMatch(/Чтение Библии, Микрофон 1$/);
  });

  it('an unknown setting is not spelled out', () => {
    expect(
      writeDigest([line('reminder', 7, { setting: 'video' })], 'ru')!.body,
    ).toMatch(/Чтение Библии$/);
  });

  it('the evening before is headed «Завтра у вас»', () => {
    const t = writeDigest(
      [
        line('reminder', 1),
        line('reminder', 1, {
          type: 'duty',
          id: 'd1',
          labelKey: 'microphone',
          slot: 1,
        }),
      ],
      'ru',
    )!;
    expect(t.title).toBe('Завтра у вас');
    expect(t.body).toBe(
      'Чт 22 октября, встреча среди недели: Чтение Библии, Микрофон 1',
    );
  });

  // The first real digest (3 October 2026) printed the Sunday twice, on four
  // lines of a locked screen, for a brother who chairs and prays.
  describe('one line a meeting', () => {
    const sunday = (over: Partial<ReminderItem>) =>
      line('new', 1, { date: '2026-10-04', kind: 'weekend', ...over });

    it('the day is said once and everything at that meeting after it', () => {
      const t = writeDigest(
        [
          sunday({ id: 'a1', labelKey: 'weekend_opening_prayer', order: 2 }),
          sunday({ id: 'a2', labelKey: 'weekend_chairman', order: 1 }),
        ],
        'ru',
      )!;
      expect(t.title).toBe('Вам назначено');
      // In the order of the programme, whatever order they were read in.
      expect(t.body).toBe(
        'Вс 4 октября (завтра), встреча в выходные: ' +
          'Председатель встречи, Вступительная молитва',
      );
    });

    it('a duty is named after the parts of the same meeting', () => {
      const t = writeDigest(
        [
          sunday({ type: 'duty', id: 'd1', labelKey: 'stage' }),
          sunday({ id: 'a2', labelKey: 'weekend_chairman', order: 1 }),
        ],
        'ru',
      )!;
      expect(t.body).toBe(
        'Вс 4 октября (завтра), встреча в выходные: Председатель встречи, Сцена',
      );
    });

    it('two meetings are two lines', () => {
      const t = writeDigest(
        [
          sunday({ id: 'a1', labelKey: 'weekend_chairman' }),
          line('new', 4, { id: 'a2', date: '2026-10-07' }),
          line('new', 4, {
            id: 'd1',
            type: 'duty',
            labelKey: 'av',
            date: '2026-10-07',
          }),
        ],
        'ru',
      )!;
      expect(t.body.split('\n')).toEqual([
        'Вс 4 октября (завтра), встреча в выходные: Председатель встречи',
        'Ср 7 октября (через 4 дня), встреча среди недели: Чтение Библии, Аудио/Видео',
      ]);
    });

    // What is news and what is a reminder must stay apart, or «Новое» would
    // be said of something the person has known for three weeks.
    it('news and a reminder at one meeting stay two lines', () => {
      const t = writeDigest(
        [
          line('reminder', 7, { id: 'a1' }),
          line('new', 7, { id: 'a2', labelKey: 'midweek_closing_prayer' }),
        ],
        'ru',
      )!;
      expect(t.body.split('\n')).toEqual([
        'Чт 22 октября (через неделю), встреча среди недели: Чтение Библии',
        'Новое: Чт 22 октября (через неделю), встреча среди недели: Заключительная молитва',
      ]);
    });

    it('things taken away on one day are one line too', () => {
      const t = writeDigest(
        [
          line('cancelled', 5, { id: 'a1' }),
          line('cancelled', 5, { id: 'd1', type: 'duty', labelKey: 'av' }),
        ],
        'ru',
      )!;
      expect(t.body).toBe(
        'Чт 22 октября: Чтение Библии, Аудио/Видео — готовиться не нужно',
      );
    });

    // Seen on the stand: «Новое: Ср 7 октября, …: Председатель» and, under
    // it, the same day and meeting again for the group's cleaning.
    it('the cleaning joins the line of its meeting, news or not', () => {
      const cleaning = {
        type: 'cleaning' as const,
        id: 'cl1:midweek',
        labelKey: 'cleaning',
      };
      const withNews = writeDigest(
        [line('new', 1), line('reminder', 1, cleaning)],
        'ru',
      )!;
      // Still «Вам назначено»: cleaning is nobody's news.
      expect(withNews.title).toBe('Вам назначено');
      expect(withNews.body).toBe(
        'Чт 22 октября (завтра), встреча среди недели: Чтение Библии, уборка после встречи (ваша группа)',
      );

      const withReminder = writeDigest(
        [line('reminder', 1), line('reminder', 1, cleaning)],
        'ru',
      )!;
      expect(withReminder.title).toBe('Завтра у вас');
      expect(withReminder.body).toBe(
        'Чт 22 октября, встреча среди недели: Чтение Библии, уборка после встречи (ваша группа)',
      );

      const alone = writeDigest([line('reminder', 1, cleaning)], 'de')!;
      expect(alone.title).toBe('Morgen haben Sie');
      expect(alone.body).toBe(
        'Do 22. Oktober, Zusammenkunft unter der Woche: Reinigung nach der Zusammenkunft (Ihre Gruppe)',
      );
    });

    it('two field-service meetings on one day stay two lines', () => {
      const service = (id: string, time: string, place: string) =>
        line('reminder', 1, {
          type: 'service',
          kind: 'service',
          id,
          labelKey: 'service',
          time,
          place,
        });
      const t = writeDigest(
        [
          service('s1', '10:00:00', 'Hauptstr. 1'),
          service('s2', '15:00:00', 'Parkweg 2'),
        ],
        'ru',
      )!;
      expect(t.body.split('\n')).toEqual([
        'Чт 22 октября, 10:00: встреча для проповеди — ведёте вы, Hauptstr. 1',
        'Чт 22 октября, 15:00: встреча для проповеди — ведёте вы, Parkweg 2',
      ]);
    });
  });

  it('several things on one evening are one message', () => {
    const t = writeDigest(
      [
        line('reminder', 3, {
          date: '2026-10-11',
          kind: 'weekend',
          labelKey: 'weekend_chairman',
        }),
        line('new', 7, { id: 'a2' }),
      ],
      'ru',
    )!;
    expect(t.title).toBe('Ваши ближайшие задания');
    expect(t.body.split('\n')).toHaveLength(2);
    expect(t.body).toContain('(через 3 дня)');
    // Heard for the first time inside a digest: marked as such.
    expect(t.body).toContain('Новое: ');
  });

  it('a cancellation says there is nothing to prepare', () => {
    const t = writeDigest([line('cancelled', 5)], 'ru')!;
    expect(t.title).toBe('Назначение отменено');
    expect(t.body).toBe('Чт 22 октября: Чтение Библии — готовиться не нужно');
  });

  it('an assistant is told so', () => {
    const t = writeDigest([line('new', 7, { assistant: true })], 'ru')!;
    expect(t.body).toContain('Чтение Библии (помощник)');
  });

  // A student part is called what its title calls it — and only the name of
  // it, not the note the import keeps after the colon.
  it("a student part goes by its title's name, without the note", () => {
    const t = writeDigest(
      [
        line('new', 7, {
          labelKey: 'apply_yourself_2',
          labelTitle: 'Начинайте разговор: (3 мин) ПО ДОМАМ. Используйте…',
        }),
      ],
      'ru',
    )!;
    expect(t.body).toBe(
      'Чт 22 октября (через неделю), встреча среди недели: Начинайте разговор',
    );
    expect(t.body).not.toContain('ПО ДОМАМ');
  });

  // The conductor's title is the article; the prayer's is a song. Neither
  // says what the brother was asked to do.
  it('a role is named as a role, whatever title the part carries', () => {
    const t = writeDigest(
      [
        line('new', 7, {
          kind: 'weekend',
          labelKey: 'watchtower_conductor',
          labelTitle: 'Доверяйте Иегове',
        }),
      ],
      'ru',
    )!;
    expect(t.body).toContain('Изучение «Сторожевой башни» — ведущий');
    expect(t.body).not.toContain('Доверяйте Иегове');
  });

  it('news for tomorrow still says it is tomorrow', () => {
    const t = writeDigest([line('new', 1)], 'ru')!;
    expect(t.title).toBe('Вам назначено');
    expect(t.body).toContain('(завтра)');
  });

  // A raw key at somebody is worse than a plain word.
  it('never prints a key nobody can read', () => {
    const t = writeDigest([line('new', 7, { labelKey: 'zzz_unknown' })], 'ru')!;
    expect(t.body).not.toContain('zzz_unknown');
  });

  it('speaks German and English too', () => {
    expect(writeDigest([line('new', 14)], 'de')!.title).toBe(
      'Ihnen wurde zugeteilt',
    );
    expect(writeDigest([line('reminder', 1)], 'en')!.title).toBe(
      'Tomorrow you have',
    );
  });

  it('says nothing when there is nothing to say', () => {
    expect(writeDigest([], 'ru')).toBeNull();
  });

  // A duty is announced when it is given, on whatever day that is — so the
  // distance is any number, not only a step of the ladder.
  it('counts days in Russian for any distance, and says «сегодня»', () => {
    const at = (d: number) =>
      writeDigest([line('new', d, { type: 'duty', labelKey: 'av' })], 'ru')!
        .body;
    expect(at(0)).toContain('(сегодня)');
    expect(at(2)).toContain('(через 2 дня)');
    expect(at(5)).toContain('(через 5 дней)');
    expect(at(12)).toContain('(через 12 дней)');
    expect(at(22)).toContain('(через 22 дня)');
    expect(at(31)).toContain('(через 31 день)');
  });
});

describe('a part done by two, in each language', () => {
  const lead = { assistant: false, with: ['Urban Julia'] };
  const helper = { assistant: true, with: ['Urban Julia'] };

  it('names the other half from either side', () => {
    expect(withPair('Gespräche beginnen', lead, 'de')).toBe(
      'Gespräche beginnen (Partner: Urban Julia)',
    );
    expect(withPair('Gespräche beginnen', helper, 'de')).toBe(
      'Gespräche beginnen (Partner von Urban Julia)',
    );
    expect(withPair('Starting a conversation', helper, 'en')).toBe(
      'Starting a conversation (assistant to Urban Julia)',
    );
  });

  it('a part with nobody beside it stays as it was', () => {
    expect(withPair('Речь', { assistant: false, with: [] }, 'ru')).toBe('Речь');
    expect(withPair('Речь', { assistant: true, with: [] }, 'ru')).toBe(
      'Речь (помощник)',
    );
  });

  it('a change is read only from a mark that knows the pair', () => {
    const now = { type: 'part' as const, partnerId: 'p-2' };
    expect(partnerChangeOf({ partnerId: 'p-1', partnerKnown: true }, now)).toBe(
      'new',
    );
    expect(
      partnerChangeOf(
        { partnerId: 'p-1', partnerKnown: true },
        {
          type: 'part',
          partnerId: null,
        },
      ),
    ).toBe('none');
    expect(
      partnerChangeOf({ partnerId: null, partnerKnown: false }, now),
    ).toBeUndefined();
    expect(
      partnerChangeOf({ partnerId: 'p-2', partnerKnown: true }, now),
    ).toBeUndefined();
  });
});

describe('a pair is asked to meet before its part', () => {
  const pair = { with: ['Кох Виктория'], labelKey: 'apply_yourself_1' };
  const line = (
    tone: DigestLine['tone'],
    daysLeft: number,
    over: Partial<ReminderItem> = {},
  ): DigestLine => ({ tone, daysLeft, item: part(over) });
  const hint = 'Договоритесь с напарником, когда подготовитесь вместе.';

  it('a week before, once, under the lines', () => {
    const t = writeDigest(
      [line('reminder', 7, pair), line('reminder', 7, { ...pair, id: 'a2' })],
      'ru',
    )!;
    expect(t.body.split('\n').at(-1)).toBe(hint);
    expect(t.body.split(hint).length - 1).toBe(1);
  });

  it('at the first word of a part given less than a week before', () => {
    expect(writeDigest([line('new', 4, pair)], 'ru')!.body).toContain(hint);
  });

  it('not three weeks or two weeks out, not on the eve, not alone', () => {
    for (const [tone, d] of [
      ['reminder', 21],
      ['reminder', 14],
      ['reminder', 3],
      ['reminder', 1],
      ['new', 1],
    ] as const) {
      expect(writeDigest([line(tone, d, pair)], 'ru')!.body).not.toContain(
        hint,
      );
    }
    expect(writeDigest([line('reminder', 7)], 'ru')!.body).not.toContain(hint);
  });

  it('in each language', () => {
    expect(writeDigest([line('reminder', 7, pair)], 'de')!.body).toContain(
      'Sprecht ab, wann ihr gemeinsam übt.',
    );
    expect(writeDigest([line('reminder', 7, pair)], 'en')!.body).toContain(
      'Agree with your partner when to prepare together.',
    );
  });
});

describe('a circuit overseer visit line (18 November 2026)', () => {
  const co = part({
    type: 'co',
    id: 'c1',
    kind: 'co',
    labelKey: 'field_service',
    time: '10:00',
    place: '§hall',
    co: {
      side: 'co',
      withWife: false,
      name: 'Пётр Иванов',
      wife: 'Мария',
      note: 'по домам',
    },
  });

  it('comes back a week before and the evening before, and is never announced here', () => {
    expect(evenings(co, 'full', false)).toEqual([7, 1]);
    const plan = planDigest({
      today: '2026-10-21',
      ladder: 'full',
      items: [co],
      marks: [],
    });
    expect(plan.lines[0].tone).toBe('reminder');
    expect(plan.mark).toEqual([]);
  });

  it('is worded as the notice: day, hour, with whom, where', () => {
    const plan = planDigest({
      today: '2026-10-21',
      ladder: 'full',
      items: [co],
      marks: [],
    });
    const text = writeDigest(plan.lines, 'ru')!;
    expect(text.title).toBe('Завтра у вас');
    expect(text.body).toBe(
      'Чт 22 октября, 10:00: служение с районным старейшиной (Пётр Иванов), Зал Царства · по домам',
    );
  });

  it('a shepherding call is reminded of without the family', () => {
    const call = {
      ...co,
      labelKey: 'pastoral',
      place: null,
      co: { ...co.co!, side: null, note: 'Сафоновы' },
    };
    const plan = planDigest({
      today: '2026-10-21',
      ladder: 'full',
      items: [call],
      marks: [],
    });
    expect(writeDigest(plan.lines, 'ru')!.body).toBe(
      'Чт 22 октября, 10:00: пастырский визит с районным старейшиной',
    );
  });

  it("the wife's partner hears of the wife, a group meeting of the group", () => {
    const wife = {
      ...co,
      co: { ...co.co!, side: 'wife' as const, note: null },
    };
    const elders = {
      ...co,
      id: 'e',
      labelKey: 'elders',
      time: '19:00',
      co: { ...co.co!, side: null, note: null },
    };
    const plan = planDigest({
      today: '2026-10-21',
      ladder: 'full',
      items: [wife, elders],
      marks: [],
    });
    const body = writeDigest(plan.lines, 'ru')!.body;
    expect(body).toContain(
      'служение с женой районного старейшины (Мария), Зал Царства',
    );
    expect(body).toContain(
      'встреча районного старейшины со старейшинами и помощниками',
    );
  });
});
