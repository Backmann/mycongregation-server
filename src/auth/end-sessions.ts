import { IsNull, MoreThan, Repository } from 'typeorm';
import { RefreshSession } from '../entities/refresh-session.entity';
import { SignInCode } from '../entities/sign-in-code.entity';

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
  await endCodesOf(sessions, where);
  return Math.max(stamped.affected ?? 0, expired.affected ?? 0);
}

/**
 * Unspent codes for another device end with the sign-ins that made them
 * (3 December 2026). Every sign-in of a person ended — a new password,
 * «выйти везде» — ends all of that person's codes; one chain ended — «выйти
 * там», a stolen token, signing out — ends the codes made from it. Otherwise
 * whoever held the phone could make a code before being thrown out and come
 * back in with it.
 *
 * Specs that build services by hand pass a repository without a manager; a
 * real one always has it.
 */
async function endCodesOf(
  sessions: Pick<Repository<RefreshSession>, 'update'>,
  where: { userId?: string; familyId?: string; id?: string },
): Promise<void> {
  const manager = (sessions as Partial<Repository<RefreshSession>>).manager;
  if (typeof manager?.getRepository !== 'function') return;
  const qb = manager
    .getRepository(SignInCode)
    .createQueryBuilder()
    .update(SignInCode)
    .set({ cancelledAt: () => 'now()' })
    .where('used_at IS NULL AND cancelled_at IS NULL');
  if (where.familyId) {
    qb.andWhere('issued_session_id = :familyId', { familyId: where.familyId });
    // A chain id alone is not enough: «Выйти там» names the person too, and
    // a chain of somebody else's — another person, another congregation —
    // must not have his codes called off (review of 10 December 2026).
    if (where.userId) {
      qb.andWhere('user_id = :userId', { userId: where.userId });
    }
  } else if (where.id) {
    qb.andWhere(
      'issued_session_id IN (SELECT family_id FROM refresh_sessions WHERE id = :id)',
      { id: where.id },
    );
  } else if (where.userId) {
    qb.andWhere('user_id = :userId', { userId: where.userId });
  } else {
    return;
  }
  await qb.execute();
}
