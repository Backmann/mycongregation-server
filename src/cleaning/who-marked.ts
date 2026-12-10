import { EntityManager, In } from 'typeorm';
import { Publisher } from '../entities/publisher.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { User } from '../entities/user.entity';

/**
 * Who said «Убрано» (cleaning R-14, 10 December 2026): a name, and whether
 * he leads the group that cleaned — the coordinator's own mark, made after
 * a word with the group, reads «отметил координатор» on the screens.
 */
export interface DoneBy {
  /** The name on his card, else his sign-in name; null when unknown. */
  name: string | null;
  /** The overseer of the cleaning group or his assistant. */
  leader: boolean;
}

export async function whoMarked(
  manager: EntityManager,
  congregationId: string,
  rows: {
    id: string;
    serviceGroupId: string | null;
    doneByUserId: string | null;
  }[],
): Promise<Map<string, DoneBy>> {
  const marked = rows.filter((r) => !!r.doneByUserId);
  const out = new Map<string, DoneBy>();
  if (marked.length === 0) return out;
  const userIds = [...new Set(marked.map((r) => r.doneByUserId!))];
  const groupIds = [
    ...new Set(
      marked.map((r) => r.serviceGroupId).filter((x): x is string => !!x),
    ),
  ];
  const [cards, users, groups] = await Promise.all([
    manager.getRepository(Publisher).find({
      where: { congregationId, userId: In(userIds) },
      select: { id: true, userId: true, displayName: true },
    }),
    manager.getRepository(User).find({
      where: { congregationId, id: In(userIds) },
      select: { id: true, loginName: true },
    }),
    groupIds.length
      ? manager.getRepository(ServiceGroup).find({
          where: { congregationId, id: In(groupIds) },
          select: {
            id: true,
            overseerPublisherId: true,
            assistantPublisherId: true,
          },
        })
      : Promise.resolve([] as ServiceGroup[]),
  ]);
  for (const r of marked) {
    const card = cards.find((c) => c.userId === r.doneByUserId);
    const login = users.find((u) => u.id === r.doneByUserId);
    const g = groups.find((x) => x.id === r.serviceGroupId);
    out.set(r.id, {
      name: card?.displayName ?? login?.loginName ?? null,
      leader:
        !!card &&
        !!g &&
        (g.overseerPublisherId === card.id ||
          g.assistantPublisherId === card.id),
    });
  }
  return out;
}
