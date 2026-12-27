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
import type { Pt } from './split';
import {
  EDGE_M,
  isOurTown,
  likelyStreets,
  locate,
  parseAddress,
  regionOf,
  registryIndex,
  strangers,
  streetName,
  streetsOf,
  suggestAddresses,
  surnameStem,
  type NotPlaced,
  type ParsedAddress,
  type RegistryAddress,
  type TownOutline,
} from './member-homes';

export interface MemberHomes {
  /** One point per house; the people of it together. */
  homes: { lon: number; lat: number; people: { id: string; name: string }[] }[];
  /** An address is written, but no house was found for it with certainty. */
  notFound: { id: string; name: string; why: NotPlaced }[];
  /** How many have no address on the card, or asked not to be shown. */
  withoutAddress: number;
}

/** `off`: no registry here, nothing to say. */
export type AddressCheck =
  | { state: 'off' }
  | { state: 'found' }
  | { state: 'unknown'; why: NotPlaced; suggestions: string[] };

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
   * The registry's own spellings of the streets. It has some hundred thousand
   * houses but only a few thousand streets, so the comparing is done on those
   * and the houses are picked by the database.
   */
  private async officialStreets(tenantId: string): Promise<string[]> {
    const rows: { street: string }[] = await this.db.query(
      `SELECT DISTINCT street FROM map_addresses WHERE congregation_id = $1`,
      [tenantId],
    );
    return rows.map((r) => r.street);
  }

  private housesOf(
    tenantId: string,
    numbers: string[],
    streets: string[],
  ): Promise<RegistryAddress[]> {
    if (!numbers.length || !streets.length) return Promise.resolve([]);
    return this.db.query(
      `SELECT lon, lat, number, street FROM map_addresses
        WHERE congregation_id = $1 AND street = ANY($3)
          AND lower(replace(number, ' ', '')) = ANY($2)
        ORDER BY oid`,
      [tenantId, numbers, streets],
    );
  }

  /** The territories in use, by the town each is of. */
  private async outlines(tenantId: string): Promise<TownOutline[]> {
    return (
      await this.territories.find({
        where: { congregationId: tenantId, archivedAt: IsNull() },
      })
    ).map((t) => ({ label: t.locality ?? t.number, geometry: t.geometry }));
  }

  /** What the map itself is drawn from: whoever asked to be left out is not in it. */
  private async visibleAddresses(tenantId: string): Promise<ParsedAddress[]> {
    return (await this.cards(tenantId)).flatMap((p) => {
      const a =
        !p.homeOffMap && p.address?.trim() ? parseAddress(p.address) : null;
      return a ? [a] : [];
    });
  }

  /**
   * Is this address found, asked while it is being typed (R-78, 27 December
   * 2026) — on a card, and by the person himself in «Мои контакты». Any
   * address may be saved all the same. The registry is public and nothing is
   * said of anybody: no names, no «somebody lives there». Nothing is written.
   */
  async check(user: AuthenticatedUser, raw: string): Promise<AddressCheck> {
    const tenantId = user.congregationId;
    const [official, towns] = await Promise.all([
      this.officialStreets(tenantId),
      this.outlines(tenantId),
    ]);
    if (!official.length || !towns.length) return { state: 'off' };
    const address = parseAddress(raw);
    if (!address) return { state: 'unknown', why: 'address', suggestions: [] };
    // «57577 Hamm» is another town of that name; the postcode then goes out
    // of the question asked back.
    let elsewhere = false;
    if (address.code && address.town) {
      const all = await this.visibleAddresses(tenantId);
      const code = address.code.slice(0, 2);
      const region = regionOf(address.town, all);
      elsewhere = !!region && code !== region;
      if (elsewhere) address.code = null;
      // «73430 Aalen» is no slip for Ahlen: nothing to ask back.
      const ours = regionOf(undefined, all);
      if (!isOurTown(address.town, towns) && ours && code !== ours) {
        return { state: 'unknown', why: 'place', suggestions: [] };
      }
    }
    address.streets = streetsOf(address, official);
    const likely = likelyStreets(address, official);
    const rows = await this.housesOf(tenantId, [address.number], likely);
    const why = elsewhere
      ? 'place'
      : locate(address, registryIndex(rows), towns);
    if (typeof why !== 'string') return { state: 'found' };
    const order = new Map(likely.map((s, i) => [s, i]));
    return {
      state: 'unknown',
      why,
      suggestions: suggestAddresses(
        address,
        [...rows].sort((a, b) => order.get(a.street)! - order.get(b.street)!),
        towns,
      ),
    };
  }

  /** The cards the map speaks of: active, no students. */
  private async cards(tenantId: string): Promise<Publisher[]> {
    return (
      await this.publishers.find({
        where: {
          congregationId: tenantId,
          isActive: true,
          appointment: Not(PublisherAppointment.STUDENT),
        },
        order: { lastName: 'ASC', firstName: 'ASC' },
      })
    ).filter((p) => p.status !== PublisherStatus.INACTIVE);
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
    const all = await this.cards(tenantId);

    // Whoever asked to be left out is counted with those without an address:
    // the count alone must not tell who asked.
    const cards = all.filter((p) => !p.homeOffMap);
    const written = cards
      .filter((p) => p.address?.trim())
      .map((p) => ({
        id: p.id,
        name: `${p.firstName} ${p.lastName}`.trim(),
        surname: surnameStem(p.lastName),
        address: parseAddress(p.address!),
      }));
    const official = await this.officialStreets(tenantId);
    const wanted = new Set<string>();
    for (const { address } of written) {
      if (!address) continue;
      address.streets = streetsOf(address, official);
      address.streets.forEach((s) => wanted.add(s));
    }
    const rows = await this.housesOf(
      tenantId,
      [
        ...new Set(
          written.flatMap((w) => (w.address ? [w.address.number] : [])),
        ),
      ],
      official.filter((s) => wanted.has(streetName(s))),
    );
    const towns = await this.outlines(tenantId);
    const registry = registryIndex(rows);
    const strange = strangers(
      written.flatMap((w) => (w.address ? [w.address] : [])),
    );

    const homes = new Map<string, MemberHomes['homes'][number]>();
    const notFound: MemberHomes['notFound'] = [];
    const found = written.map((w) => ({
      ...w,
      at: !w.address
        ? ('address' as const)
        : strange.has(w.address)
          ? ('place' as const)
          : locate(w.address, registry, towns),
    }));
    const kin = all
      .filter((p) => p.address?.trim())
      .map((p) => ({
        id: p.id,
        surname: surnameStem(p.lastName),
        address: parseAddress(p.address!),
      }));
    // «Musterstr. 5» with no town, and another of the same surname in that
    // very street and house, found by his whole address: one family, one
    // home. All such must agree; anything less stays not found.
    const familyAt = (w: (typeof found)[number]): Pt | null => {
      if (w.at !== 'town' || !w.address || w.address.code) return null;
      const { street, number } = w.address;
      const homes = found.flatMap((o) =>
        typeof o.at !== 'string' &&
        o.surname === w.surname &&
        o.address?.street === street &&
        o.address.number === number
          ? [o.at]
          : [],
      );
      const home = homes[0]?.join();
      if (!home || homes.some((h) => h.join() !== home)) return null;
      // Anybody else of the name with a house of that number, or an address
      // nobody can read, leaves it open which of them she lives with —
      // whether or not he is shown himself.
      const open = kin.some((o) => {
        if (o.id === w.id || o.surname !== w.surname) return false;
        if (!o.address) return true;
        if (o.address.number !== number) return false;
        const at = found.find((f) => f.id === o.id)?.at;
        if (at && typeof at !== 'string') return at.join() !== home;
        return !(
          o.address.street === street &&
          !o.address.town &&
          !o.address.code
        );
      });
      return open ? null : homes[0];
    };
    for (const w of found) {
      const { id, name } = w;
      const at = familyAt(w) ?? w.at;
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
