import { IsNull, Not, type Repository } from 'typeorm';
import type { ConductLive } from '../entities/conduct-live.entity';
import type { Duty } from '../entities/duty.entity';
import type { Publisher } from '../entities/publisher.entity';
import { DutyType } from './enums/duty-type.enum';
import type { ConductKind } from './conduct-kind';

/**
 * WHO KEEPS THE TIME of a meeting (R-86, 29 December 2026).
 *
 * The brother named in «Ведущий времени» — and where the place is empty, the
 * one who runs the Zoom at that meeting: he sits at a device all the evening
 * and follows the programme as it is. The place was empty at 19 meetings of
 * 20, and then nobody but the chairman could tap — the one man who should not.
 *
 * One rule for whoever asks: who may run the meeting (conduct-live), who
 * saves its result (conduct-runs), who is reminded (timekeeper-reminder).
 */
export interface Timekeeper {
  publisherId: string;
  /** His account; null — a named brother who has none. */
  userId: string | null;
  /** Nobody is named: he stands in, from the Zoom. */
  reserve: boolean;
}

export async function timekeeperOf(
  duties: Pick<Repository<Duty>, 'findOne'>,
  publishers: Pick<Repository<Publisher>, 'findOne'>,
  congregationId: string,
  week: string,
  kind: ConductKind,
): Promise<Timekeeper | null> {
  const at = async (dutyType: DutyType) =>
    (
      await duties.findOne({
        where: {
          congregationId,
          weekStartDate: week,
          eventType: kind,
          dutyType,
          publisherId: Not(IsNull()),
        },
        order: { slotIndex: 'ASC' },
      })
    )?.publisherId ?? null;
  const userOf = async (id: string) =>
    (await publishers.findOne({ where: { id, congregationId } }))?.userId ??
    null;

  const named = await at(DutyType.TIMEKEEPER);
  if (named)
    return { publisherId: named, userId: await userOf(named), reserve: false };
  const zoom = await at(DutyType.ZOOM);
  if (!zoom) return null;
  const userId = await userOf(zoom);
  // Without an account he cannot stand in: then it is the chairman's.
  return userId ? { publisherId: zoom, userId, reserve: true } : null;
}

/**
 * Whether this account runs the meeting now: its taps are the ones the row
 * holds, and the meeting has begun. Whatever the duties have come to say
 * since, it stays his until somebody takes it over.
 */
export function runsIt(
  row: Pick<ConductLive, 'controllerUserId' | 'state' | 'practice'> | null,
  userId: string,
): boolean {
  return (
    !!row &&
    !row.practice &&
    row.controllerUserId === userId &&
    typeof (row.state as { meetingStartedAt?: unknown } | null)
      ?.meetingStartedAt === 'number'
  );
}
