import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { TerritoryNoCall } from '../entities/territory-no-call.entity';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { Territory } from '../entities/territory.entity';
import { TerritoryAssignment } from '../entities/territory-assignment.entity';
import { TerritorySettings } from '../entities/territory-settings.entity';
import { Congregation } from '../entities/congregation.entity';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { refusal } from '../common/errors/refusal';
import { todayIn } from '../common/congregation-clock';
import { TerritoryAccessService } from './territory-access.service';
import { TerritoryAssignmentsService } from './territory-assignments.service';
import { addDays } from './service-year';

/** How long a link outlives the day the territory was due (13 November 2026). */
export const LINK_GRACE_DAYS = 60;

/** How long a view link opened from the app works. */
const VIEW_SECONDS = 2 * 60 * 60;

const SHARE_RE = /^[A-Za-z0-9_-]{32}$/;
const VIEW_RE = /^v\.([0-9a-f]{32})\.([0-9a-z]{1,10})\.([0-9a-f]{32})$/;

/** The same for a territory by itself, given out or not (29 December 2026). */
const TERRITORY_RE = /^m\.([0-9a-f]{32})\.([0-9a-z]{1,10})\.([0-9a-f]{32})$/;

const hashOf = (token: string) =>
  createHash('sha256').update(token).digest('hex');

const dashes = (hex: string) =>
  `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;

/** What a page without login may show: the map of one territory, no more. */
export interface SharedTerritory {
  number: string;
  locality: string | null;
  geometry: Territory['geometry'];
  dueOn: string | null;
  /** For the map file's address. */
  congregationId: string;
  mapReady: boolean;
  /** How many «не посещать» addresses the territory has; never which. */
  noCalls: number;
}

/**
 * Links without login to one territory's map (11 November 2026).
 *
 * Three kinds, one page:
 *  - a VIEW link, made when someone who sees the territory in the app opens
 *    its map in the phone's browser (the app has no map of its own yet).
 *    Signed, not stored, good for two hours;
 *  - a SHARE link, for a holder without the app or the partner he walks
 *    with. Only its hash is kept; a new one replaces the old; it works until
 *    two months past the day the territory is due (a late holder still
 *    walks it) and stops the moment it comes back.
 *
 *  - a TERRITORY link, the first kind for a territory nobody holds: the
 *    servant looks at what he is about to give out.
 *
 * The page shows the outline and the street map — never the «не
 * беспокоить» addresses, never a name. Every link that does not work gets
 * the same plain «not found»: nothing tells a wrong link from an old one.
 */
@Injectable()
export class TerritoryLinksService {
  constructor(
    private readonly access: TerritoryAccessService,
    private readonly given: TerritoryAssignmentsService,
    private readonly audit: AuditLogService,
    private readonly config: ConfigService,
    @InjectRepository(TerritoryAssignment)
    private readonly assignments: Repository<TerritoryAssignment>,
    @InjectRepository(Territory)
    private readonly territories: Repository<Territory>,
    @InjectRepository(TerritorySettings)
    private readonly settings: Repository<TerritorySettings>,
    @InjectRepository(Congregation)
    private readonly congregations: Repository<Congregation>,
    @InjectRepository(TerritoryNoCall)
    private readonly noCalls: Repository<TerritoryNoCall>,
  ) {}

  /**
   * Links for printed territory maps (12 November 2026), several at once:
   * a fresh share link for each open assignment — the one printed on a
   * sheet before stops, and the answer says when that one was made so the
   * app could warn first. With `withNoCalls`, the «не беспокоить» addresses
   * for the back of the sheet (the keeper ticks it for a holder without a
   * phone). Keepers only.
   */
  async printLinks(
    user: AuthenticatedUser,
    assignmentIds: string[],
    withNoCalls: boolean,
  ) {
    const access = await this.access.of(user);
    if (!access.keeps || !access.verified) {
      throw new NotFoundException('Assignment not found');
    }
    const ids = [...new Set(assignmentIds)];
    const rows = await this.assignments.find({
      where: {
        id: In(ids),
        congregationId: user.congregationId,
        completedOn: IsNull(),
        returnedOn: IsNull(),
      },
    });
    const calls = withNoCalls
      ? await this.noCalls.find({
          where: {
            congregationId: user.congregationId,
            territoryId: In([...new Set(rows.map((r) => r.territoryId))]),
          },
          order: { notedOn: 'DESC' },
        })
      : [];
    const out: {
      assignmentId: string;
      territoryId: string;
      path: string;
      dueOn: string | null;
      replacedLinkOf: Date | null;
      noCalls: { address: string; surname: string | null }[];
    }[] = [];
    for (const a of rows) {
      const token = randomBytes(24).toString('base64url');
      await this.assignments.update(
        { id: a.id },
        { linkHash: hashOf(token), linkCreatedAt: new Date() },
      );
      out.push({
        assignmentId: a.id,
        territoryId: a.territoryId,
        path: `/t/${token}`,
        dueOn: a.dueOn,
        replacedLinkOf: a.linkCreatedAt,
        noCalls: calls
          .filter((c) => c.territoryId === a.territoryId)
          .map((c) => ({ address: c.address, surname: c.surname })),
      });
    }
    if (out.length > 0) {
      await this.audit.logFact({
        tenantId: user.congregationId,
        entityType: 'territory_assignment',
        entityId: user.congregationId,
        action: 'UPDATE',
        actorUserId: user.id,
        detail: {
          printed: out.map((o) => o.assignmentId),
          withNoCalls,
        },
      });
    }
    return out;
  }

  private secret(): string {
    const s = this.config.get<string>('jwt.secret');
    if (!s) throw new Error('jwt.secret is not configured');
    return s;
  }

  private sign(
    hexId: string,
    exp: string,
    // Each kind its own word: an assignment's link is no territory's.
    kind: 'territory-view' | 'territory-map' = 'territory-view',
  ): string {
    return createHmac('sha256', this.secret())
      .update(`${kind}|${hexId}|${exp}`)
      .digest('hex')
      .slice(0, 32);
  }

  /** The open assignment, or refused as if it did not exist. */
  private async openOne(congregationId: string, id: string) {
    const a = await this.assignments.findOne({
      where: { id, congregationId },
    });
    if (!a) throw new NotFoundException('Assignment not found');
    if (a.completedOn || a.returnedOn) {
      throw new ConflictException(
        refusal('TERRITORY_ENDED', 'The territory has already come back.'),
      );
    }
    return a;
  }

  /** A two-hour link for someone who sees the territory in the app. */
  async viewLink(user: AuthenticatedUser, assignmentId: string) {
    const a = await this.openOne(user.congregationId, assignmentId);
    const access = await this.access.of(user);
    const sees =
      (access.seesAll && access.verified) ||
      (await this.given.mine(user)).some((t) => t.assignment.id === a.id);
    if (!sees) throw new NotFoundException('Assignment not found');
    const hexId = a.id.replace(/-/g, '');
    const exp = (Math.floor(Date.now() / 1000) + VIEW_SECONDS).toString(36);
    return { path: `/t/v.${hexId}.${exp}.${this.sign(hexId, exp)}` };
  }

  /** The same for a territory by itself: for those who see all of them. */
  async territoryLink(user: AuthenticatedUser, territoryId: string) {
    const access = await this.access.of(user);
    const t =
      access.seesAll && access.verified
        ? await this.territories.findOne({
            where: {
              id: territoryId,
              congregationId: user.congregationId,
              archivedAt: IsNull(),
            },
            select: { id: true },
          })
        : null;
    if (!t) throw new NotFoundException('Territory not found');
    const hexId = t.id.replace(/-/g, '');
    const exp = (Math.floor(Date.now() / 1000) + VIEW_SECONDS).toString(36);
    return {
      path: `/t/m.${hexId}.${exp}.${this.sign(hexId, exp, 'territory-map')}`,
    };
  }

  /** The id in a signed link, or null: wrong, or its two hours are over. */
  private signed(
    m: RegExpExecArray,
    kind: 'territory-view' | 'territory-map',
  ): string | null {
    const [, hexId, exp, sig] = m;
    const want = Buffer.from(this.sign(hexId, exp, kind));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    return parseInt(exp, 36) * 1000 < Date.now() ? null : dashes(hexId);
  }

  /** The holder's own, or a keeper's: a link while the territory is out. */
  private async mayShare(user: AuthenticatedUser, a: TerritoryAssignment) {
    const access = await this.access.of(user);
    if (access.keeps && access.verified) return;
    const me = await this.access.person(user);
    if (me.publisherId && a.publisherId === me.publisherId) return;
    throw new NotFoundException('Assignment not found');
  }

  async shareLink(user: AuthenticatedUser, assignmentId: string) {
    const a = await this.openOne(user.congregationId, assignmentId);
    await this.mayShare(user, a);
    const token = randomBytes(24).toString('base64url');
    await this.assignments.update(
      { id: a.id },
      { linkHash: hashOf(token), linkCreatedAt: new Date() },
    );
    await this.audit.logFact({
      tenantId: user.congregationId,
      entityType: 'territory_assignment',
      entityId: a.id,
      action: 'UPDATE',
      actorUserId: user.id,
      detail: { territoryId: a.territoryId, link: 'created' },
    });
    return { path: `/t/${token}`, dueOn: a.dueOn };
  }

  async revokeShare(user: AuthenticatedUser, assignmentId: string) {
    const a = await this.assignments.findOne({
      where: { id: assignmentId, congregationId: user.congregationId },
    });
    if (!a) throw new NotFoundException('Assignment not found');
    await this.mayShare(user, a);
    await this.assignments.update(
      { id: a.id },
      { linkHash: null, linkCreatedAt: null },
    );
    await this.audit.logFact({
      tenantId: user.congregationId,
      entityType: 'territory_assignment',
      entityId: a.id,
      action: 'UPDATE',
      actorUserId: user.id,
      detail: { territoryId: a.territoryId, link: 'revoked' },
    });
    return { ok: true };
  }

  /** The page behind a link; null for every link that does not work. */
  async shared(token: string): Promise<SharedTerritory | null> {
    const m = TERRITORY_RE.exec(token);
    if (m) {
      const id = this.signed(m, 'territory-map');
      const t =
        id &&
        (await this.territories.findOne({
          where: { id, archivedAt: IsNull() },
        }));
      return t ? this.page(t, null) : null;
    }
    let a: TerritoryAssignment | null = null;
    let view = false;
    const v = VIEW_RE.exec(token);
    if (v) {
      const id = this.signed(v, 'territory-view');
      if (!id) return null;
      a = await this.assignments.findOne({ where: { id } });
      view = true;
    } else if (SHARE_RE.test(token)) {
      a = await this.assignments.findOne({
        where: { linkHash: hashOf(token) },
      });
    }
    if (!a || a.completedOn || a.returnedOn) return null;
    if (!view) {
      const c = await this.congregations.findOne({
        where: { id: a.congregationId },
        select: { id: true, timezone: true },
      });
      const today = todayIn(new Date(), c?.timezone);
      // A holder past his day still holds the territory and needs its map
      // to finish (13 November 2026); two months on, the link stops.
      if (a.dueOn && today > addDays(a.dueOn, LINK_GRACE_DAYS)) return null;
    }
    const t = await this.territories.findOne({
      where: {
        id: a.territoryId,
        congregationId: a.congregationId,
        archivedAt: IsNull(),
      },
    });
    return t ? this.page(t, a.dueOn) : null;
  }

  private async page(
    t: Territory,
    dueOn: string | null,
  ): Promise<SharedTerritory | null> {
    // The records must be confirmed: before that nobody is told anything.
    const s = await this.settings.findOne({
      where: { congregationId: t.congregationId },
    });
    if (!s?.verifiedAt) return null;
    // The «не посещать» addresses never leave the app by a link that can
    // be passed on; the page says how many there are, so the walker asks
    // the territory servant (13 November 2026).
    const noCalls = await this.noCalls.count({
      where: { territoryId: t.id, congregationId: t.congregationId },
    });
    return {
      number: t.number,
      locality: t.locality,
      geometry: t.geometry,
      dueOn,
      congregationId: t.congregationId,
      mapReady: !!s.mapBuiltAt,
      noCalls,
    };
  }
}
