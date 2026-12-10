import {
  cameBy,
  memberAtEndOf,
  memberAtServiceYearEnd,
  owesReportFor,
} from './members-of-period';

describe('memberAtEndOf — who belonged when a month ended', () => {
  const august = memberAtEndOf('2026-08-01');

  it('keeps somebody who left on the first day after the month', () => {
    expect(
      august({
        removedAt: new Date('2026-09-01'),
        deletedAt: new Date('2026-09-27T10:00:00Z'),
      }),
    ).toBe(true);
  });

  it('drops somebody who left inside the month', () => {
    expect(
      august({
        removedAt: new Date('2026-08-12'),
        deletedAt: new Date('2026-08-13T10:00:00Z'),
      }),
    ).toBe(false);
  });

  it('goes by the day he left, not the day it was entered', () => {
    // Left in August, entered in September: gone for August all the same.
    expect(
      august({
        removedAt: new Date('2026-08-20'),
        deletedAt: new Date('2026-09-27T10:00:00Z'),
      }),
    ).toBe(false);
  });

  it('counts a card put back on the roll, whatever its old departure says', () => {
    expect(
      august({
        removedAt: new Date('2026-03-01'),
        deletedAt: null,
        restoredAt: new Date('2026-04-02T10:00:00Z'),
      }),
    ).toBe(true);
  });

  it('counts somebody who never left', () => {
    expect(august({ removedAt: null, deletedAt: null })).toBe(true);
  });
});

describe('memberAtServiceYearEnd — the line the annual report is drawn at', () => {
  it('is 31 August of the year that closes the service year', () => {
    const y2025 = memberAtServiceYearEnd(2025);
    expect(y2025({ removedAt: '2026-08-31' })).toBe(false);
    expect(y2025({ removedAt: '2026-09-01' })).toBe(true);
  });
});

describe('memberAtEndOf — not a member before he came (1 November 2026)', () => {
  it('a brother who came in September is no member of August', () => {
    const p = { memberSince: '2026-09-01' };
    expect(memberAtEndOf('2026-08-01')(p)).toBe(false);
    expect(memberAtEndOf('2026-09-01')(p)).toBe(true);
  });
});

describe('cameBy — who is owed a report for a month (R-41)', () => {
  it('the month he came and after; not the month before', () => {
    const p = { memberSince: '2026-12-01' };
    expect(cameBy('2026-11-01')(p)).toBe(false);
    expect(cameBy('2026-11')(p)).toBe(false);
    expect(cameBy('2026-12-01')(p)).toBe(true);
    expect(cameBy('2027-01')(p)).toBe(true);
  });

  it('here for as long as the records go, with no month at all', () => {
    expect(cameBy('2026-11-01')({ memberSince: null })).toBe(true);
    expect(cameBy('2026-11-01')({})).toBe(true);
  });
});

describe('owesReportFor — a report owed here for a month (R-41)', () => {
  it('not before his reporting began, though «with us since» is empty', () => {
    const p = { memberSince: null, ministryStartDate: '2026-12-01' };
    expect(owesReportFor('2026-11-01')(p)).toBe(false);
    expect(owesReportFor('2026-12')(p)).toBe(true);
  });

  it('not before he came; and from both on', () => {
    const p = { memberSince: '2026-12-01', ministryStartDate: '2019-01-01' };
    expect(owesReportFor('2026-11')(p)).toBe(false);
    expect(owesReportFor('2026-12')(p)).toBe(true);
  });

  it('a card with no dates at all is owed for', () => {
    expect(owesReportFor('2026-11')({})).toBe(true);
  });
});
