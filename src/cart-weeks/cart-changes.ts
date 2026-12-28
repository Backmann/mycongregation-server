import { Span, merge, overlaps } from './cart-time';

/**
 * What changed in a published plan since its people were told (28 December
 * 2026). A person taken off and put back, or moved three times, hears once —
 * how it stands — or nothing at all: the plan as it was last said is compared
 * with the plan as it is, not one tap with the next. Pure.
 */

/** One place on the plan, as it was said. */
export interface ToldShift {
  id: string;
  dayId: string;
  publisherId: string | null;
  guest: string | null;
  startTime: string;
  endTime: string;
}

export type ChangeKind = 'added' | 'changed' | 'removed' | 'crew';

export interface DayChange {
  dayId: string;
  kind: ChangeKind;
  /** His time that day as it was said, joined. */
  before: Span[];
}

const who = (s: ToldShift) => s.publisherId ?? `guest:${s.guest ?? ''}`;
const text = (spans: Span[]) =>
  spans.map((s) => `${s.startTime}-${s.endTime}`).join(',');

/** Who stands at the same time, by person and hours — not by row. */
function crewOf(plan: ToldShift[], me: string, own: Span[]): string {
  const by = new Map<string, Span[]>();
  for (const s of plan) {
    if (who(s) === me || !own.some((o) => overlaps(o, s))) continue;
    by.set(who(s), [...(by.get(who(s)) ?? []), s]);
  }
  return [...by]
    .map(([k, spans]) => `${k}=${text(merge(spans))}`)
    .sort()
    .join(';');
}

/** Per publisher: the days that are not as he was told. */
export function planChanges(
  told: ToldShift[],
  now: ToldShift[],
): Map<string, DayChange[]> {
  const out = new Map<string, DayChange[]>();
  const days = [...new Set([...told, ...now].map((s) => s.dayId))];
  for (const dayId of days) {
    const was = told.filter((s) => s.dayId === dayId);
    const is = now.filter((s) => s.dayId === dayId);
    const people = new Set(
      [...was, ...is].map((s) => s.publisherId).filter((x) => !!x) as string[],
    );
    for (const pid of people) {
      const before = merge(was.filter((s) => s.publisherId === pid));
      const after = merge(is.filter((s) => s.publisherId === pid));
      const kind: ChangeKind | null = !before.length
        ? 'added'
        : !after.length
          ? 'removed'
          : text(before) !== text(after)
            ? 'changed'
            : crewOf(was, pid, before) !== crewOf(is, pid, after)
              ? 'crew'
              : null;
      if (kind)
        out.set(pid, [...(out.get(pid) ?? []), { dayId, kind, before }]);
    }
  }
  return out;
}
