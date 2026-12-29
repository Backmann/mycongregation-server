import {
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThanOrEqual, Repository } from 'typeorm';
import { Territory } from '../entities/territory.entity';
import { TerritoryNoCall } from '../entities/territory-no-call.entity';
import { Congregation } from '../entities/congregation.entity';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { refusal } from '../common/errors/refusal';
import { todayIn } from '../common/congregation-clock';
import { TerritoryAccessService } from './territory-access.service';
import { TerritoryAssignmentsService } from './territory-assignments.service';
import { boxOf } from './geometry';
import { placesOf } from './no-call-places';
import type { RegistryAddress } from './member-homes';
import { addDays } from './service-year';
import type { CreateNoCallDto, UpdateNoCallDto } from './dto/no-call.dto';

/** Two years after it was noted, the address comes up for review. */
export const NO_CALL_REVIEW_DAYS = 730;
/** The review is announced this many days ahead. */
export const NO_CALL_REVIEW_AHEAD = 30;

/**
 * The same address however it is written: case, spaces, hyphens and dots
 * aside, and «Straße», «Strasse», «Str.» read alike.
 */
export function addressKey(address: string): string {
  return address
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/strasse\b|str\.?(?=\s|\d|$)/g, 'str')
    .replace(/[\s.,\-–]+/g, '');
}

/**
 * «Не посещать» addresses kept by hand (12 November 2026).
 *
 * The territory servant and his assistant do everything: add, correct,
 * delete, keep for two more years. The service committee may decide only
 * when an address is up for review (Lionel, 12 November 2026). The journal
 * records that something changed and on which territory, never the address
 * itself — the same rule as for contact details.
 */
/** How long after a delete «Отменить» may give an address back. */
const NO_CALL_UNDO_MS = 10 * 60 * 1000;

@Injectable()
export class TerritoryNoCallsService {
  constructor(
    private readonly access: TerritoryAccessService,
    private readonly given: TerritoryAssignmentsService,
    private readonly audit: AuditLogService,
    @InjectRepository(Territory)
    private readonly territories: Repository<Territory>,
    @InjectRepository(TerritoryNoCall)
    private readonly noCalls: Repository<TerritoryNoCall>,
    @InjectRepository(Congregation)
    private readonly congregations: Repository<Congregation>,
  ) {}

  private async today(congregationId: string): Promise<string> {
    const c = await this.congregations.findOne({
      where: { id: congregationId },
      select: { id: true, timezone: true },
    });
    return todayIn(new Date(), c?.timezone);
  }

  private async territoryOf(user: AuthenticatedUser, id: string) {
    const t = await this.territories.findOne({
      where: { id, congregationId: user.congregationId, archivedAt: IsNull() },
    });
    if (!t) throw new NotFoundException('Territory not found');
    return t;
  }

  /**
   * Where the «не посещать» addresses of one territory stand, for its map in
   * the app (29 December 2026): whoever reads the list there — the keepers
   * and the committee, the holder, his group — and nobody else; a link
   * without login still tells only how many. Worked out anew each time, the
   * registry is our own: no address leaves the server for it.
   */
  async places(user: AuthenticatedUser, territoryId: string) {
    const access = await this.access.of(user);
    const sees =
      (access.seesAll && access.verified) ||
      (await this.given.mine(user)).some((t) => t.id === territoryId);
    if (!sees) throw new NotFoundException('Territory not found');
    const t = await this.territoryOf(user, territoryId);
    const calls = await this.noCalls.find({
      where: { territoryId: t.id, congregationId: user.congregationId },
      order: { notedOn: 'DESC' },
    });
    if (!calls.length) return [];
    const [x0, y0, x1, y1] = boxOf(t.geometry);
    const m = 0.0005; // some 50 m: a house on the line itself
    const rows: RegistryAddress[] = await this.noCalls.manager.query(
      `SELECT lon, lat, number, street FROM map_addresses
        WHERE congregation_id = $1 AND lat BETWEEN $2 AND $3 AND lon BETWEEN $4 AND $5
        ORDER BY oid`,
      [user.congregationId, y0 - m, y1 + m, x0 - m, x1 + m],
    );
    // No registry yet: nothing is said of any address, not «not found».
    if (!rows.length) return [];
    const streets: { street: string }[] = await this.noCalls.manager.query(
      `SELECT DISTINCT street FROM map_addresses WHERE congregation_id = $1`,
      [user.congregationId],
    );
    const at = placesOf(
      calls.map((c) => c.address),
      rows,
      streets.map((r) => r.street),
      t,
    );
    return calls.map((c, i) => ({ id: c.id, ...at[i] }));
  }

  private async noCallOf(user: AuthenticatedUser, id: string) {
    const n = await this.noCalls.findOne({
      where: { id, congregationId: user.congregationId },
    });
    if (!n) throw new NotFoundException('Address not found');
    return n;
  }

  private async mustBeUnique(
    territoryId: string,
    address: string,
    except?: string,
  ) {
    const key = addressKey(address);
    const all = await this.noCalls.find({ where: { territoryId } });
    if (all.some((n) => n.id !== except && addressKey(n.address) === key)) {
      throw new BadRequestException(
        refusal('TERRITORY_NO_CALL_TWICE', 'This address is already noted.'),
      );
    }
  }

  private mustNotBeFuture(notedOn: string, today: string) {
    if (notedOn > today) {
      throw new BadRequestException(
        refusal('TERRITORY_DATES', 'The date is in the future.'),
      );
    }
  }

  /** The keepers always; the committee only for an address up for review. */
  private async mustDecide(user: AuthenticatedUser, n: TerritoryNoCall) {
    const a = await this.access.mustSeeAll(user);
    if (a.keeps) return;
    const today = await this.today(user.congregationId);
    if (n.reviewOn > addDays(today, NO_CALL_REVIEW_AHEAD)) {
      throw new ForbiddenException(
        refusal('NEEDS_RESPONSIBILITY', 'Requires the territory servant.'),
      );
    }
  }

  private shape(n: TerritoryNoCall) {
    return {
      id: n.id,
      address: n.address,
      surname: n.surname,
      notedOn: n.notedOn,
      reviewOn: n.reviewOn,
    };
  }

  private log(
    user: AuthenticatedUser,
    n: TerritoryNoCall,
    number: string,
    action: 'CREATE' | 'UPDATE' | 'DELETE' | 'RESTORE',
    detail: Record<string, unknown>,
  ) {
    return this.audit.logFact({
      tenantId: user.congregationId,
      entityType: 'territory_no_call',
      entityId: n.id,
      action,
      actorUserId: user.id,
      detail: { territory: number, ...detail },
    });
  }

  async create(
    user: AuthenticatedUser,
    territoryId: string,
    dto: CreateNoCallDto,
  ) {
    await this.access.mustKeep(user);
    const t = await this.territoryOf(user, territoryId);
    const today = await this.today(user.congregationId);
    const notedOn = dto.notedOn ?? today;
    this.mustNotBeFuture(notedOn, today);
    const address = dto.address.trim();
    await this.mustBeUnique(t.id, address);
    const n = await this.noCalls.save(
      this.noCalls.create({
        congregationId: user.congregationId,
        territoryId: t.id,
        address,
        surname: dto.surname?.trim() || null,
        notedOn,
        reviewOn: addDays(notedOn, NO_CALL_REVIEW_DAYS),
        createdByUserId: user.id,
      }),
    );
    await this.log(user, n, t.number, 'CREATE', {});
    return this.shape(n);
  }

  async update(user: AuthenticatedUser, id: string, dto: UpdateNoCallDto) {
    await this.access.mustKeep(user);
    const n = await this.noCallOf(user, id);
    const t = await this.territoryOf(user, n.territoryId);
    const changed: string[] = [];
    if (dto.address !== undefined && dto.address.trim() !== n.address) {
      const address = dto.address.trim();
      await this.mustBeUnique(t.id, address, n.id);
      n.address = address;
      changed.push('address');
    }
    if (dto.surname !== undefined) {
      const surname = dto.surname.trim() || null;
      if (surname !== n.surname) {
        n.surname = surname;
        changed.push('surname');
      }
    }
    if (dto.notedOn !== undefined && dto.notedOn !== n.notedOn) {
      this.mustNotBeFuture(dto.notedOn, await this.today(user.congregationId));
      n.notedOn = dto.notedOn;
      n.reviewOn = addDays(dto.notedOn, NO_CALL_REVIEW_DAYS);
      changed.push('notedOn');
    }
    // To the neighbour, when a boundary drawn again put the house there
    // (12 November 2026).
    let movedTo: string | null = null;
    if (dto.territoryId !== undefined && dto.territoryId !== n.territoryId) {
      const to = await this.territoryOf(user, dto.territoryId);
      await this.mustBeUnique(to.id, n.address, n.id);
      n.territoryId = to.id;
      movedTo = to.number;
      changed.push('territory');
    }
    if (changed.length === 0) return this.shape(n);
    await this.noCalls.save(n);
    await this.log(user, n, t.number, 'UPDATE', {
      changed,
      ...(movedTo ? { movedTo } : {}),
    });
    return this.shape(n);
  }

  async remove(user: AuthenticatedUser, id: string) {
    const n = await this.noCallOf(user, id);
    await this.mustDecide(user, n);
    const t = await this.territories.findOne({ where: { id: n.territoryId } });
    // Kept, not erased (undo stage 1, 2 December 2026), so «Отменить» can
    // give it back. Retention erases a deleted address after 30 days; until
    // then nothing that lists, counts or prints addresses sees it.
    await this.noCalls.softDelete({ id: n.id });
    await this.log(user, n, t?.number ?? '', 'DELETE', {});
    return { ok: true };
  }

  /**
   * «Отменить» after a delete: the same address, its date and review, by
   * the same right as the delete — not when it was noted again since.
   */
  async restore(user: AuthenticatedUser, id: string) {
    const n = await this.noCalls.findOne({
      where: { id, congregationId: user.congregationId },
      withDeleted: true,
    });
    if (!n) throw new NotFoundException('Address not found');
    await this.mustDecide(user, n);
    if (!n.deletedAt) return this.shape(n);
    // Right after the bin only: a deleted address stays on the territory it
    // was on, and a reshape or recut since moves the living ones without it —
    // brought back later it could sit on a territory it no longer lies in.
    if (Date.now() - n.deletedAt.getTime() > NO_CALL_UNDO_MS) {
      throw new ConflictException(
        refusal(
          'NO_CALL_UNDO_EXPIRED',
          'Too long since the delete; note the address again instead.',
        ),
      );
    }
    // Not onto a territory put away since: a new address is refused there.
    await this.territoryOf(user, n.territoryId);
    await this.mustBeUnique(n.territoryId, n.address, n.id);
    const done = await this.noCalls
      .createQueryBuilder()
      .update()
      .set({ deletedAt: null })
      .where('id = :id AND congregation_id = :c AND deleted_at IS NOT NULL', {
        id: n.id,
        c: user.congregationId,
      })
      .execute();
    n.deletedAt = null;
    if (done.affected) {
      const t = await this.territories.findOne({
        where: { id: n.territoryId },
      });
      await this.log(user, n, t?.number ?? '', 'RESTORE', {});
    }
    return this.shape(n);
  }

  /** «Оставить на 2 года»: the review moves two years from today. */
  async keep(user: AuthenticatedUser, id: string) {
    const n = await this.noCallOf(user, id);
    await this.mustDecide(user, n);
    const t = await this.territories.findOne({ where: { id: n.territoryId } });
    n.reviewOn = addDays(
      await this.today(user.congregationId),
      NO_CALL_REVIEW_DAYS,
    );
    await this.noCalls.save(n);
    await this.log(user, n, t?.number ?? '', 'UPDATE', { kept: true });
    return this.shape(n);
  }

  /** Addresses up for review now or within the month ahead. */
  async review(user: AuthenticatedUser) {
    await this.access.mustSeeAll(user);
    return this.dueOf(
      user.congregationId,
      await this.today(user.congregationId),
    );
  }

  async dueOf(congregationId: string, today: string) {
    const rows = await this.noCalls.find({
      where: {
        congregationId,
        reviewOn: LessThanOrEqual(addDays(today, NO_CALL_REVIEW_AHEAD)),
      },
      order: { reviewOn: 'ASC' },
    });
    if (rows.length === 0) return [];
    const ts = await this.territories.find({ where: { congregationId } });
    const numberOf = new Map(ts.map((t) => [t.id, t.number]));
    return rows.map((n) => ({
      ...this.shape(n),
      territoryId: n.territoryId,
      number: numberOf.get(n.territoryId) ?? '',
    }));
  }

  /**
   * For the home screen: how many addresses wait for this user's review, and
   * the earliest day — or null when none, or when they are not his to review.
   */
  async waitingFor(
    user: AuthenticatedUser,
  ): Promise<{ count: number; first: string } | null> {
    const a = await this.access.of(user);
    if (!a.seesAll || !a.verified) return null;
    const due = await this.dueOf(
      user.congregationId,
      await this.today(user.congregationId),
    );
    if (due.length === 0) return null;
    return { count: due.length, first: due[0].reviewOn };
  }
}
