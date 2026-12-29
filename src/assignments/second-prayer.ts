import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { AuditLogService } from '../audit-log/audit-log.service';
import type { Assignment } from '../entities/assignment.entity';
import { isInactive } from '../common/inactive';
import { AssignmentNotice } from '../entities/assignment-notice.entity';
import { Publisher } from '../entities/publisher.entity';
import { AssignmentStatus } from '../common/enums/assignment-status.enum';
import { EventType } from '../common/enums/event-type.enum';
import {
  CLOSING_PRAYER_FROM,
  CLOSING_PRAYER_PART,
  closingPrayerOf,
} from '../common/closing-prayer';
import { logSlotFollowed, slotSnapshot } from './slot-journal';

/**
 * THE SECOND BROTHER GOES WITH THE GUEST (R-88, 29 December 2026).
 *
 * He stands on the closing prayer for one case: the guest speaker leaves
 * early. A brother of ours who speaks prays himself — so when the guest is
 * replaced by one of ours, the second brother is taken off, and told so like
 * anybody whose part is gone. The guest comes back (the replacement undone,
 * the choice corrected) — so does he.
 *
 * `secondPublisherId` on the prayer's line remembers that he was chosen AS
 * the second: a brother named for the prayer beside our own speaker, on
 * purpose, is not that and stays. It is remembered and not guessed from the
 * change itself, because the programme's window takes the guest off first and
 * puts our brother on afterwards: two saves, «nobody» between them.
 *
 * Called after every save of the talk's line or the prayer's, for the week as
 * it then stands; `by` says which of the two a person touched. Not for a
 * meeting already held — the callers see to that.
 */
export async function followSecondPrayer(
  assignments: Repository<Assignment>,
  auditLog: AuditLogService | undefined,
  congregationId: string,
  weekStartDate: string,
  by: 'talk' | 'prayer',
): Promise<void> {
  try {
    const week = String(weekStartDate).slice(0, 10);
    if (week < CLOSING_PRAYER_FROM) return;
    const rows = await assignments.find({
      where: {
        congregationId,
        weekStartDate: week,
        eventType: EventType.WEEKEND,
      },
    });
    const next = secondAfter(rows ?? [], by);
    if (!next) return;
    const prayer = rows.find((r) => r.id === next.id)!;
    const was = slotSnapshot(prayer);
    // Coming back he is given the part anew: not to a brother who has become
    // inactive, or whose card is gone. The line then waits for another.
    if (next.publisherId && next.publisherId !== prayer.publisherId) {
      const card = await assignments.manager.getRepository(Publisher).findOne({
        where: { id: next.publisherId, congregationId },
        select: { id: true, status: true },
      });
      if (!card || isInactive(card)) {
        next.publisherId = null;
        next.secondPublisherId = null;
      }
    }
    const moved = (prayer.publisherId ?? null) !== next.publisherId;
    prayer.publisherId = next.publisherId;
    prayer.secondPublisherId = next.secondPublisherId;
    if (moved && prayer.status === AssignmentStatus.PUBLISHED)
      // Off and on again before anybody was told: he knows what he knew, and
      // hears nothing. Once his removal was said, his return is said too.
      prayer.changedSincePublish = !(await stillTold(
        assignments,
        congregationId,
        prayer,
      ));
    await assignments.save(prayer);
    if (moved) await logSlotFollowed(auditLog, was, prayer);
  } catch (err) {
    // The speaker is in the programme already: his replacement does not fail
    // because of the prayer's line. The line shows as it was, and is seen.
    new Logger('SecondPrayer').error(
      `the second brother did not follow the speaker, week ${weekStartDate}: ${String(err)}`,
    );
  }
}

/** The last word this brother had about this line is that it is his. */
async function stillTold(
  assignments: Repository<Assignment>,
  congregationId: string,
  prayer: Assignment,
): Promise<boolean> {
  if (!prayer.publisherId) return false;
  const card = await assignments.manager.getRepository(Publisher).findOne({
    where: { id: prayer.publisherId, congregationId },
    select: { id: true, userId: true },
  });
  if (!card?.userId) return false;
  // Told of a part he then lost, his mark is dropped (announceRemovals).
  return (
    (await assignments.manager.getRepository(AssignmentNotice).count({
      where: {
        congregationId,
        userId: card.userId,
        itemType: 'part',
        itemId: prayer.id,
        assistant: false,
      },
    })) > 0
  );
}

type Next = Pick<Assignment, 'id' | 'publisherId' | 'secondPublisherId'>;

/** What the prayer's line should become; null — it stays as it is. Pure. */
export function secondAfter(
  rows: Assignment[],
  by: 'talk' | 'prayer',
): Next | null {
  const lives = (key: string) =>
    rows.find(
      (r) =>
        r.partKey === key &&
        !r.deletedAt &&
        r.status !== AssignmentStatus.CANCELLED,
    );
  const prayer = lives(CLOSING_PRAYER_PART);
  const talk = lives('public_talk_speaker');
  // The overseer closes his visit's meeting by its own rules.
  if (!prayer || !talk || lives('co_concluding_talk')) return null;
  const id = prayer.id;
  const now = prayer.publisherId ?? null;
  const second = prayer.secondPublisherId ?? null;
  const set = (publisherId: string | null, as: string | null): Next | null =>
    publisherId === now && as === second
      ? null
      : { id, publisherId, secondPublisherId: as };

  if (closingPrayerOf(rows)?.who === 'guest') {
    if (now) return set(now, now);
    // Emptied by hand he is not wanted; emptied with the guest he is back.
    return by === 'talk' ? set(second, second) : set(null, null);
  }
  // Nobody speaks yet: between two saves, or a guest still sought.
  // What a person does to the prayer meanwhile is his word: taken off by hand
  // the second is forgotten, and does not come back with the next guest.
  if (!talk.publisherId)
    return by === 'prayer' ? set(now, now === second ? second : null) : null;
  if (by === 'prayer') return set(now, null);
  // Our own brother speaks and prays.
  return now && now === second && now !== talk.publisherId
    ? set(null, second)
    : null;
}
