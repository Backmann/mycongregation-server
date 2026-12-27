import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Not, Repository } from 'typeorm';
import { Publisher } from '../entities/publisher.entity';
import { Territory } from '../entities/territory.entity';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { PublisherStatus } from '../common/enums/publisher-status.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { AuditLogService } from '../audit-log/audit-log.service';
import { TerritoryAccessService } from './territory-access.service';
import { metresToOutline } from './geometry';
import {
  EDGE_M,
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

/** A house on the drawn line itself is of both territories. */
const ON_LINE_M = 2;

/** How far from his home a territory is, for whoever gives it out (R-76). */
export interface TerritoryNear {
  /** Kilometres to its nearest edge, in a straight line; 0 — he lives in it. */
  people: { publisherId: string; km: number }[];
}

/** The other way round: how far the territories are from one person's home. */
export interface HomeNear {
  territories: { territoryId: string; km: number }[];
}

/** The same for one territory: who lives inside its outline. */
export interface TerritoryPeople {
  /** `near`: not inside, but this is the nearest territory (a gap in the lines). */
  homes: (MemberHomes['homes'][number] & { near?: true })[];
  /** People of the congregation whose home is not known: they may live here too. */
  unknown: number;
}

/**
 * «Где живут» (R-75, 25 December 2026): the congregation's own people on the
 * map of the territories, so that the territory servant can give out what is
 * near a man's home.
 *
 * - For the territory servant and the admins; nobody else (TerritoryAccessService.mustSeeHomes).
 * - Worked out anew each time and kept nowhere: no coordinates in the
 *   database, no address leaves this server — neither for the look-up (the
 *   registry is ours) nor in the answer, which has the point and the names.
 * - Whoever does not want it is left out altogether, name and all
 *   (`homeOffMap`); so are the inactive and students, whom the roster of a
 *   ministerial servant does not have either.
 * - Looks are written in the journal: each one of the whole map, the first
 *   in a half-day of one territory.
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
    const all = await this.placed(user.congregationId);
    await this.audit.logEvent({
      tenantId: user.congregationId,
      entityType: 'territory',
      entityId: user.congregationId,
      action: 'VIEW',
      detail: { document: 'member-homes' },
    });
    return all;
  }

  /**
   * Who lives in one territory (Lionel, 25 December 2026), shown on its card
   * by itself. The card is opened many times a day, so the journal has one
   * line a half-day for each territory and reader: that he looked, not how often.
   */
  async homesIn(user: AuthenticatedUser, id: string): Promise<TerritoryPeople> {
    await this.access.mustSeeHomes(user);
    const tenantId = user.congregationId;
    const territory = await this.territories.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!territory) throw new NotFoundException('Territory not found');
    const all = await this.placed(tenantId);
    const others = (
      await this.territories.find({
        where: { congregationId: tenantId, archivedAt: IsNull() },
      })
    ).filter((t) => t.id !== territory.id);
    const homes = all.homes.flatMap((h) => {
      const at: [number, number] = [h.lon, h.lat];
      const mine = metresToOutline(at, territory.geometry);
      if (mine <= ON_LINE_M) return [h];
      // A house the lines pass by (a shop street, a gap between two
      // territories) is shown by the nearest one, and said to be so.
      if (mine > EDGE_M) return [];
      return others.every((o) => metresToOutline(at, o.geometry) > mine)
        ? [{ ...h, near: true as const }]
        : [];
    });
    await this.audit.logViewOnce({
      tenantId,
      entityType: 'territory',
      entityId: territory.id,
      actorUserId: user.id,
      detail: { document: 'territory-homes', number: territory.number },
    });
    return { homes, unknown: all.notFound.length + all.withoutAddress };
  }

  /**
   * «Живут рядом» in the giving-out window (R-76, 27 December 2026). Only
   * those whose home is known; whoever is not here is not «far», his home is
   * unknown — or he asked not to be shown, which the answer does not tell
   * apart. To the edge, not the middle: that is where the walk begins, and
   * on the congregation's records it goes with a shorter time in hand.
   */
  async near(user: AuthenticatedUser, id: string): Promise<TerritoryNear> {
    await this.access.mustSeeHomes(user);
    const tenantId = user.congregationId;
    const territory = await this.territories.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!territory) throw new NotFoundException('Territory not found');
    const { homes } = await this.placed(tenantId);
    await this.audit.logViewOnce({
      tenantId,
      entityType: 'territory',
      entityId: territory.id,
      actorUserId: user.id,
      detail: { document: 'territory-near', number: territory.number },
    });
    return {
      people: homes.flatMap((h) => {
        const km = this.kmTo(h, territory);
        return h.people.map((p) => ({ publisherId: p.id, km }));
      }),
    };
  }

  /**
   * The person first, then the territory (R-77, 27 December 2026): how far
   * each is from his home, for «Выдача и приём». Empty where the home is not
   * known, not placed, or off the map by his own wish — one answer for all
   * of them, so that it does not tell who asked. The look is journalled in
   * every case, for the same reason.
   */
  async nearHome(
    user: AuthenticatedUser,
    publisherId: string,
  ): Promise<HomeNear> {
    await this.access.mustSeeHomes(user);
    const tenantId = user.congregationId;
    const person = await this.publishers.findOne({
      where: { id: publisherId, congregationId: tenantId },
      select: { id: true },
    });
    if (!person) throw new NotFoundException('Publisher not found');
    const { homes } = await this.placed(tenantId);
    await this.audit.logViewOnce({
      tenantId,
      entityType: 'publisher',
      entityId: person.id,
      actorUserId: user.id,
      detail: { document: 'home-near' },
    });
    const home = homes.find((h) => h.people.some((p) => p.id === person.id));
    if (!home) return { territories: [] };
    const all = await this.territories.find({
      where: { congregationId: tenantId, archivedAt: IsNull() },
    });
    return {
      territories: all.map((t) => ({
        territoryId: t.id,
        km: this.kmTo(home, t),
      })),
    };
  }

  /** To the edge; a house on the line itself is of the territory, as on its card. */
  private kmTo(at: { lon: number; lat: number }, territory: Territory): number {
    const m = metresToOutline([at.lon, at.lat], territory.geometry);
    return m <= ON_LINE_M ? 0 : Math.max(0.1, Math.round(m / 100) / 10);
  }

  private async placed(tenantId: string): Promise<MemberHomes> {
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
    return {
      homes: [...homes.values()],
      notFound,
      withoutAddress: all.length - written.length,
    };
  }
}
