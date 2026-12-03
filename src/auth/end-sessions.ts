import { IsNull, MoreThan, Repository } from 'typeorm';
import { RefreshSession } from '../entities/refresh-session.entity';

/**
 * Ends sign-ins on purpose: signing out, a new password, «выйти там», a
 * stolen token (3 December 2026).
 *
 * Stamping `revoked_at` alone is what token rotation does, and rotation is
 * forgiven for a minute (the reply carrying the next token can be lost). An
 * ending must not be forgiven, so it also moves `expires_at` to now — the
 * refresh checks expiry after the replay minute. Rows rotated a few seconds
 * earlier are ended too, and so is a row a refresh slipped in between the
 * two statements: the second one runs last on purpose.
 *
 * Returns how many sign-ins were still alive.
 */
export async function endSessions(
  sessions: Pick<Repository<RefreshSession>, 'update'>,
  where: { userId?: string; familyId?: string; id?: string },
): Promise<number> {
  if (!where.userId && !where.familyId && !where.id) {
    throw new Error('endSessions: nothing to end by');
  }
  const now = new Date();
  const stamped = await sessions.update(
    { ...where, revokedAt: IsNull() },
    { revokedAt: now },
  );
  const expired = await sessions.update(
    { ...where, expiresAt: MoreThan(now) },
    { expiresAt: now },
  );
  return Math.max(stamped.affected ?? 0, expired.affected ?? 0);
}
