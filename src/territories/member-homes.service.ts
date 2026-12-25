import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Not, Repository } from 'typeorm';
import { Publisher } from '../entities/publisher.entity';
import { Territory } from '../entities/territory.entity';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { PublisherStatus } from '../common/enums/publisher-status.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { AuditLogService } from '../audit-log/audit-log.service';
import { TerritoryAccessService } from './territory-access.service';
import {
  locate,
  parseAddress,
  registryIndex,
  strangers,
  streetName,
  type NotPlaced,
  type ParsedAddress,
  type RegistryAddress,
} from './member-homes';

export interface MemberHomes {
  /** One point per house; the people of it together. */
  homes: { lon: number; lat: number; people: { id: string; name: string }[] }[];
  /** An address is written, but no house was found for it with certainty. */
  notFound: { id: string; name: string; why: NotPlaced }[];
  /** How many have no address on the card, or asked not to be shown. */
  withoutAddress: number;
}

/**
 * «Где живут» (R-75, 25 December 2026): the congregation's own people on the
 * map of the territories, so that the territory servant can give out what is
 * near a man's home.
 *
 * - For the territory servant, and for keepers who read addresses anyway;
 *   nobody else (TerritoryAccessService.mustSeeHomes).
 * - Worked out anew each time and kept nowhere: no coordinates in the
 *   database, no address leaves this server — neither for the look-up (the
 *   registry is ours) nor in the answer, which has the point and the names.
 * - Whoever does not want it is left out altogether, name and all
 *   (`homeOffMap`); so are the inactive and students, whom the roster of a
 *   ministerial servant does not have either.
 * - Every look is written in the journal.
 */
@Injectable()
export class MemberHomesService {
  constructor(
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    @InjectRepository(Territory)
    private readonly territories: Repository<Territory>,
    private readonly db: DataSource,
    private readonly access: TerritoryAccessService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * The registry's own spellings of the streets written. The registry has
   * some hundred thousand houses but only a few thousand streets, so the
   * comparing is done on those and the houses are picked by the database.
   */
  private async streets(
    tenantId: string,
    written: { address: ParsedAddress | null }[],
  ): Promise<string[]> {
    const wanted = new Set(written.map((w) => w.address?.street));
    const rows: { street: string }[] = await this.db.query(
      `SELECT DISTINCT street FROM map_addresses WHERE congregation_id = $1`,
      [tenantId],
    );
    return rows.map((r) => r.street).filter((s) => wanted.has(streetName(s)));
  }

  async homes(user: AuthenticatedUser): Promise<MemberHomes> {
    await this.access.mustSeeHomes(user);
    const tenantId = user.congregationId;
    const all = (
      await this.publishers.find({
        where: {
          congregationId: tenantId,
          isActive: true,
          appointment: Not(PublisherAppointment.STUDENT),
        },
        order: { lastName: 'ASC', firstName: 'ASC' },
      })
    ).filter((p) => p.status !== PublisherStatus.INACTIVE);

    // Whoever asked to be left out is counted with those without an address:
    // the count alone must not tell who asked.
    const cards = all.filter((p) => !p.homeOffMap);
    const written = cards
      .filter((p) => p.address?.trim())
      .map((p) => ({
        id: p.id,
        name: `${p.firstName} ${p.lastName}`.trim(),
        address: parseAddress(p.address!),
      }));
    const numbers = [
      ...new Set(written.flatMap((w) => (w.address ? [w.address.number] : []))),
    ];
    const rows: RegistryAddress[] = numbers.length
      ? await this.db.query(
          `SELECT lon, lat, number, street FROM map_addresses
            WHERE congregation_id = $1 AND street = ANY($3)
              AND lower(replace(number, ' ', '')) = ANY($2)
            ORDER BY oid`,
          [tenantId, numbers, await this.streets(tenantId, written)],
        )
      : [];
    const towns = (
      await this.territories.find({
        where: { congregationId: tenantId, archivedAt: IsNull() },
      })
    ).map((t) => ({ label: t.locality ?? t.number, geometry: t.geometry }));
    const registry = registryIndex(rows);
    const strange = strangers(
      written.flatMap((w) => (w.address ? [w.address] : [])),
    );

    const homes = new Map<string, MemberHomes['homes'][number]>();
    const notFound: MemberHomes['notFound'] = [];
    for (const { id, name, address } of written) {
      const at = !address
        ? 'address'
        : strange.has(address)
          ? 'place'
          : locate(address, registry, towns);
      if (typeof at === 'string') {
        notFound.push({ id, name, why: at });
        continue;
      }
      const home = homes.get(at.join());
      if (home) home.people.push({ id, name });
      else {
        homes.set(at.join(), {
          lon: at[0],
          lat: at[1],
          people: [{ id, name }],
        });
      }
    }
    await this.audit.logEvent({
      tenantId,
      entityType: 'territory',
      entityId: tenantId,
      action: 'VIEW',
      detail: { document: 'member-homes' },
    });
    return {
      homes: [...homes.values()],
      notFound,
      withoutAddress: all.length - written.length,
    };
  }
}
