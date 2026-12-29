import {
  SECOND_PRAYER_LABEL,
  TALK_AND_PRAYER_LABEL,
  closingPrayerOf,
  closingPrayers,
  guestKeyOf,
  partLabelKey,
  sameSaidBetter,
} from './closing-prayer';
import { AssignmentStatus } from './enums/assignment-status.enum';
import { countProgramme } from '../readiness/readiness.service';
import { PART_NAMES } from './i18n/push-strings';
import { labelOf } from '../assignment-reminders/digest';

const WEEK = '2027-01-04';
const row = (partKey: string, over: Record<string, unknown> = {}): any => ({
  partKey,
  weekStartDate: WEEK,
  eventType: 'weekend',
  status: AssignmentStatus.PUBLISHED,
  publisherId: null,
  speakerName: null,
  talkExchangeId: null,
  visitingSpeakerId: null,
  speakerStays: null,
  speakerStaysFor: null,
  ...over,
});
const guest = (over = {}) =>
  row('public_talk_speaker', {
    speakerName: 'Guest One',
    talkExchangeId: 'e1',
    visitingSpeakerId: 'v1',
    ...over,
  });
const prayer = (over = {}) => row('weekend_closing_prayer', over);

describe('who says the closing prayer at the weekend (R-87)', () => {
  it('a guest speaks: he prays, the brother on the line is the second', () => {
    expect(closingPrayerOf([guest(), prayer({ publisherId: 'p2' })])).toEqual({
      who: 'guest',
      secondId: 'p2',
      stays: null,
    });
    expect(closingPrayerOf([guest(), prayer()])).toEqual({
      who: 'guest',
      secondId: null,
      stays: null,
    });
  });

  it('the answer stands for the guest it was about, and for no other', () => {
    const said = prayer({
      speakerStays: false,
      speakerStaysFor: guestKeyOf(guest()),
    });
    expect(closingPrayerOf([guest(), said])).toMatchObject({ stays: false });
    expect(
      closingPrayerOf([
        guest({ talkExchangeId: 'e2', visitingSpeakerId: 'v2' }),
        said,
      ]),
    ).toMatchObject({ stays: null });
  });

  it('our own speaker prays himself unless another brother is named', () => {
    const ours = row('public_talk_speaker', { publisherId: 'p1' });
    expect(closingPrayerOf([ours, prayer()])).toEqual({
      who: 'ours',
      speakerId: 'p1',
    });
    expect(closingPrayerOf([ours, prayer({ publisherId: 'p2' })])).toBeNull();
  });

  it('is silent on a visit, a typed name, no speaker, a cancelled line, weeks gone by', () => {
    expect(
      closingPrayerOf([guest(), prayer(), row('co_concluding_talk')]),
    ).toBeNull();
    expect(
      closingPrayerOf([guest(), prayer({ speakerName: 'Overseer' })]),
    ).toBeNull();
    expect(closingPrayerOf([row('public_talk_speaker'), prayer()])).toBeNull();
    expect(
      closingPrayerOf([
        guest({ status: AssignmentStatus.CANCELLED }),
        prayer(),
      ]),
    ).toBeNull();
    expect(
      closingPrayerOf([
        guest({ weekStartDate: '2026-12-21' }),
        prayer({ weekStartDate: '2026-12-21' }),
      ]),
    ).toBeNull();
  });

  it('names the part to each of them, until it is known that the guest leaves', async () => {
    const find = jest.fn().mockResolvedValue([guest(), prayer()]);
    const by = await closingPrayers({ find } as never, 'c', [WEEK]);
    expect(partLabelKey(prayer(), by)).toBe(SECOND_PRAYER_LABEL);
    expect(partLabelKey(guest(), by)).toBe('public_talk_speaker');
    // The midweek meeting of the same week is not concerned.
    expect(
      partLabelKey(row('midweek_closing_prayer', { eventType: 'midweek' }), by),
    ).toBe('midweek_closing_prayer');

    find.mockResolvedValue([
      guest(),
      prayer({ speakerStays: false, speakerStaysFor: 'e1:v1' }),
    ]);
    const left = await closingPrayers({ find } as never, 'c', [WEEK]);
    expect(partLabelKey(prayer(), left)).toBe('weekend_closing_prayer');

    const ours = row('public_talk_speaker', { publisherId: 'p1' });
    find.mockResolvedValue([ours, prayer()]);
    const own = await closingPrayers({ find } as never, 'c', [WEEK]);
    expect(partLabelKey(ours, own)).toBe(TALK_AND_PRAYER_LABEL);
  });

  it('the same part said better is no change; the prayer becoming his is', () => {
    const n = PART_NAMES.ru;
    const plain = n.weekend_closing_prayer;
    const second = n[SECOND_PRAYER_LABEL];
    expect(sameSaidBetter(plain, second, n)).toBe(true);
    expect(
      sameSaidBetter(n.public_talk_speaker, n[TALK_AND_PRAYER_LABEL], n),
    ).toBe(true);
    expect(sameSaidBetter(second, plain, n)).toBe(false);
    expect(sameSaidBetter(n.weekend_chairman, second, n)).toBe(false);
  });

  it('asks nothing for weeks before the rule', async () => {
    const find = jest.fn();
    await closingPrayers({ find } as never, 'c', ['2026-12-21']);
    expect(find).not.toHaveBeenCalled();
  });

  it('is said in every language, by what it is and not by the song', () => {
    for (const lang of ['ru', 'en', 'de'] as const)
      for (const key of [SECOND_PRAYER_LABEL, TALK_AND_PRAYER_LABEL]) {
        expect(PART_NAMES[lang][key]).toBeTruthy();
        expect(
          labelOf(
            {
              type: 'part',
              labelKey: key,
              labelTitle: 'Song 151 and prayer',
              assistant: false,
              slot: null,
            },
            lang,
          ),
        ).toBe(PART_NAMES[lang][key]);
      }
  });

  it('readiness: a guest without a second brother is a gap, our own speaker is not', () => {
    expect(countProgramme([guest(), prayer()])).toMatchObject({
      assigned: 1,
      total: 2,
      missing: ['weekend_closing_prayer'],
      secondPrayer: true,
    });
    const full = countProgramme([guest(), prayer({ publisherId: 'p2' })]);
    expect(full).toMatchObject({ assigned: 2, missing: [] });
    expect(full.secondPrayer).toBeUndefined();
    expect(
      countProgramme([
        row('public_talk_speaker', { publisherId: 'p1' }),
        prayer(),
      ]),
    ).toMatchObject({ assigned: 2, total: 2, missing: [] });
    expect(countProgramme([row('public_talk_speaker'), prayer()])).toEqual(
      expect.objectContaining({
        missing: ['public_talk_speaker', 'weekend_closing_prayer'],
      }),
    );
  });
});
