import { addMonths } from './without-login.service';

/** «Вход не нужен» stands twelve months by the calendar (R-25). */
describe('addMonths', () => {
  it('a year on, the same day', () => {
    expect(addMonths('2026-12-10', 12)).toBe('2027-12-10');
  });
  it('the 29th of February keeps inside February', () => {
    expect(addMonths('2028-02-29', 12)).toBe('2029-02-28');
  });
  it('the 31st keeps inside a short month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
  });
});
