import { ToldShift, planChanges } from './cart-changes';

const s = (
  publisherId: string | null,
  startTime: string,
  endTime: string,
  extra: Partial<ToldShift> = {},
): ToldShift => ({
  id: `${publisherId ?? 'g'}${startTime}`,
  dayId: 'd1',
  publisherId,
  guest: publisherId ? null : 'Гость',
  startTime,
  endTime,
  ...extra,
});
const kinds = (a: ToldShift[], b: ToldShift[]) =>
  Object.fromEntries(
    [...planChanges(a, b)].map(([p, c]) => [p, c.map((x) => x.kind)]),
  );

describe('what is not as it was told', () => {
  const was = [s('a', '09:00', '11:00'), s('b', '09:00', '11:00')];

  it('taken off and put back is nothing, whatever the new row is called', () => {
    expect(
      kinds(was, [s('a', '09:00', '11:00', { id: 'new' }), was[1]]),
    ).toEqual({});
  });

  it('each hears his own; the one beside him that his crew changed', () => {
    expect(kinds(was, [was[1]])).toEqual({ a: ['removed'], b: ['crew'] });
    expect(kinds(was, [...was, s('c', '10:00', '12:00')])).toEqual({
      a: ['crew'],
      b: ['crew'],
      c: ['added'],
    });
    expect(kinds(was, [s('a', '09:00', '10:00'), was[1]])).toEqual({
      a: ['changed'],
      b: ['crew'],
    });
  });

  it('nobody who does not stand with him hears of it', () => {
    const later = s('z', '14:00', '15:00');
    expect(kinds([...was, later], [was[1], later])).not.toHaveProperty('z');
  });

  it('one time cut in two that touch is the same time', () => {
    expect(
      kinds([was[0]], [s('a', '09:00', '10:00'), s('a', '10:00', '11:00')]),
    ).toEqual({});
  });

  it('a guest counts as company and is told nothing himself', () => {
    expect(kinds([was[0]], [was[0], s(null, '09:00', '10:00')])).toEqual({
      a: ['crew'],
    });
  });
});
