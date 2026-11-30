import { EntityManager, In, IsNull } from 'typeorm';
import { Territory } from '../entities/territory.entity';
import { TerritoryAssignment } from '../entities/territory-assignment.entity';

/**
 * What a field service meeting may go out to: a territory its conductor
 * holds, or one given to its group — open, not archived. The one rule, for
 * the territory screens and for a deleted meeting brought back (30 November
 * 2026), which may have lain deleted while its territory changed hands.
 */
export async function meetingTerritoryOptions(
  manager: EntityManager,
  m: {
    congregationId: string;
    conductorPublisherId: string | null;
    serviceGroupId: string | null;
  },
): Promise<{ territoryId: string; number: string; locality: string | null }[]> {
  const open = { completedOn: IsNull(), returnedOn: IsNull() };
  const where = [
    ...(m.conductorPublisherId
      ? [
          {
            congregationId: m.congregationId,
            publisherId: m.conductorPublisherId,
            ...open,
          },
        ]
      : []),
    ...(m.serviceGroupId
      ? [
          {
            congregationId: m.congregationId,
            forGroupId: m.serviceGroupId,
            ...open,
          },
        ]
      : []),
  ];
  if (where.length === 0) return [];
  const held = await manager.getRepository(TerritoryAssignment).find({ where });
  const ids = [...new Set(held.map((a) => a.territoryId))];
  if (ids.length === 0) return [];
  const terr = await manager.getRepository(Territory).find({
    where: {
      id: In(ids),
      congregationId: m.congregationId,
      archivedAt: IsNull(),
    },
    select: { id: true, number: true, locality: true },
    order: { number: 'ASC' },
  });
  return terr.map((t) => ({
    territoryId: t.id,
    number: t.number,
    locality: t.locality,
  }));
}
