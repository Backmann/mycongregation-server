import { NotFoundException } from '@nestjs/common';
import { ObjectLiteral, Repository } from 'typeorm';

/**
 * «Отменить» after a soft delete: clears `deleted_at` of one row of one
 * congregation. True only for the call that brought it back — a second tap,
 * or two at once, finds it living already and says false (twice is once).
 */
export async function unDelete<T extends ObjectLiteral>(
  repo: Repository<T>,
  id: string,
  congregationId: string,
): Promise<boolean> {
  const done = await repo
    .createQueryBuilder()
    .update()
    .set({ deletedAt: null } as never)
    .where('id = :id AND congregation_id = :c AND deleted_at IS NOT NULL', {
      id,
      c: congregationId,
    })
    .execute();
  return (done.affected ?? 0) > 0;
}

/** A unique index over living rows refused the row back. */
export function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string })?.code === '23505';
}

/**
 * A row another row is about to point at must be a living one: a foreign key
 * no longer refuses a kept (soft-deleted) row, so the service does.
 */
export async function assertLiving<T extends ObjectLiteral>(
  repo: Repository<T>,
  id: string | null | undefined,
  congregationId: string,
  what: string,
): Promise<void> {
  if (!id) return;
  const n = await repo.count({ where: { id, congregationId } as never });
  if (n === 0) throw new NotFoundException(`${what} not found`);
}
