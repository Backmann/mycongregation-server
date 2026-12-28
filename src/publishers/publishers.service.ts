import { endSessions } from '../auth/end-sessions';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { reportedMinistry } from '../common/reported-ministry';
import {
  collectedReportMonth,
  isMonthClosingDay,
  lastClosedReportMonth,
  monthKey,
} from '../common/report-month-window';
import { CongregationClock } from '../common/congregation-clock.service';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, IsNull, LessThanOrEqual, Repository } from 'typeorm';
import { PioneerSpell } from '../entities/pioneer-spell.entity';
import { ReportSnapshot } from '../entities/report-snapshot.entity';
import { Publisher } from '../entities/publisher.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { User } from '../entities/user.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { RefreshSession } from '../entities/refresh-session.entity';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { ServiceReport } from '../entities/service-report.entity';
import { ReportMonthClosure } from '../entities/report-month-closure.entity';
import { PublisherStatus } from '../common/enums/publisher-status.enum';
import { UserRole } from '../common/enums/user-role.enum';
import { Gender } from '../common/enums/gender.enum';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { PioneerType } from '../common/enums/pioneer-type.enum';
import { AuditLogService } from '../audit-log/audit-log.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { OverrideStatusDto } from './dto/override-status.dto';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { deriveRoleFromAppointment } from './derive-role';
import { UsersService } from '../users/users.service';
import type { SignedInPlace } from '../users/users.service';
import { AuxiliaryPioneersService } from '../auxiliary-pioneers/auxiliary-pioneers.service';
import {
  PioneerSpellsService,
  type PastSpellInput,
  type PioneerHistory,
} from '../pioneer-spells/pioneer-spells.service';
import {
  noQuotaEligibility,
  type NoQuotaEligibility,
} from '../pioneer-spells/pioneer-history';
import { GrantAccessDto } from './dto/grant-access.dto';
import {
  addMonthKey,
  computeServiceStatus,
  explainServiceStatus,
  monthKeyOfDate,
  resolveReportingStartMonth,
  serviceYearOf,
  type ServiceStatusReasons,
} from '../common/service-status-rule';
import { UpdateAccessDto } from './dto/update-access.dto';

/**
 * Pure status-computation helper, exported for unit testing.
 *
 * A thin shell now: the rule itself lives in common/service-status-rule.ts,
 * because the same two questions — from when is this person counted, and how
 * does he stand — are asked from four places that used to answer them
 * separately and disagree.
 *
 * `lastClosedMonth` is a settled month rather than "today" on purpose. The old
 * version took the current month and ended the window at the month before it,
 * which meant July entered the window on 1 August — while its reports were
 * still being collected. Every publisher held a hole he had not yet had time
 * to fill, so the whole congregation turned irregular on the 1st and drifted
 * back to active as the reports were typed in.
 *
 * `collectedMonth` is the month being collected right now. Reports for it
 * count as sharing at once — a handed-in report is a fact — while silence in
 * it counts as nothing. Defaults to the month after the closed one, which is
 * what it always is in practice.
 *
 * A report counts as "served" when servedThisMonth=true OR hoursReported>0.
 * Months are de-duplicated, so multiple rows for the same month count once.
 */
export function computeStatusFromReports(
  reports: {
    reportMonth: string;
    servedThisMonth: boolean | null;
    hoursReported: number | null;
  }[],
  lastClosedMonth: Date,
  /**
   * The month this publisher's reporting life begins. Resolved by the caller
   * from the ministry start, the baptism date AND the first report — the
   * earliest of them, never the latest.
   */
  startMonth?: Date | null,
  collectedMonth?: Date | null,
): PublisherStatus {
  const participated = new Set<string>();
  for (const r of reports) {
    if (reportedMinistry(r)) participated.add(r.reportMonth.slice(0, 7));
  }
  const lastClosed = monthKeyOfDate(lastClosedMonth);
  return computeServiceStatus({
    participated,
    startMonth: startMonth ? monthKeyOfDate(startMonth) : null,
    lastClosedMonth: lastClosed,
    collectedMonth: collectedMonth
      ? monthKeyOfDate(collectedMonth)
      : addMonthKey(lastClosed, 1),
  });
}

import { CreatePublisherDto } from './dto/create-publisher.dto';
import { UpdatePublisherDto } from './dto/update-publisher.dto';
import {
  PublisherSortField,
  QueryPublishersDto,
} from './dto/query-publishers.dto';
import { RemovePublisherDto } from './dto/remove-publisher.dto';
import { refusal } from '../common/errors/refusal';

/**
 * What a reader's list leaves out (1 November 2026). Only elders and admins
 * may know who is inactive (Lionel: «неактивных могут видеть только
 * старейшины»), and an inactive publisher is assigned nowhere — so for
 * everybody else he is simply not in the list. `keepInactiveIn` is the one
 * exception: the group a reader oversees or assists, on the group's own
 * screen, where he collects that brother's reports.
 */
export interface RosterHide {
  students?: boolean;
  inactive?: boolean;
  keepInactiveIn?: string[];
  /** Sort only by what the reader may see. */
  plainOrder?: boolean;
}

/** 'YYYY-MM-DD' → the first day of its month. */
function firstOfMonth(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

export type RecomputeResult = 'skipped_override' | 'unchanged' | 'updated';

/**
 * The standings in order, so "did this get worse" is a comparison rather than
 * a list of special cases. `none` is a publisher whose status is not kept at
 * all (a student); it sits at the bottom so moving away from it never counts
 * as a decline.
 */
const LocalStatusRank: Record<string, number> = {
  none: 0,
  [PublisherStatus.INACTIVE]: 1,
  [PublisherStatus.IRREGULAR]: 2,
  [PublisherStatus.ACTIVE]: 3,
};

/** Who is told when a congregation-wide recompute changes something. */
export type RecomputeNotify = 'never' | 'onClosingDay' | 'always';

export interface AccessSummary {
  hasAccess: boolean;
  email: string | null;
  /** What this person types to sign in — so an elder can read it back to them. */
  loginName: string | null;
  /**
   * What the name WOULD be if generated from this card right now.
   *
   * The starting point for a correction, so the field is never empty and the
   * ordinary case is one tap. Transliteration cannot know that a man writes
   * himself Backmann on every document he owns.
   */
  suggestedLoginName: string;
  /**
   * The invitation code, present ONLY in the answer to granting access or
   * asking for a fresh one — never when simply reading the card.
   *
   * It is on the screen because for somebody with no address that is the only
   * way in: the elder reads it out, writes it down, sends it in a message.
   * Where a letter did go out, it is shown anyway — a letter can be missed,
   * and the person is often standing right there.
   */
  inviteCode?: string;
  /** Where the letter went, or null when there was nowhere to send it. */
  inviteSentTo?: string | null;
  /** When the code stops working. */
  inviteExpiresAt?: Date;
  /**
   * An invitation that is still waiting to be used, if any — always present
   * when reading the card, unlike inviteCode.
   *
   * Without it the elder has no way to tell «I invited her yesterday, she has
   * not got round to it» from «the code expired, issue another». Both look
   * identical: an account with no last-login.
   */
  invitePendingUntil?: Date | null;
  /** Whether a password has ever been set — i.e. whether they ever got in. */
  hasPassword?: boolean;
  /**
   * The last time this account was turned away, if that was after the last
   * time it got in — and which of four reasons. For the elder helping.
   */
  lastFailedLoginAt?: Date | null;
  lastFailedLoginReason?: string | null;
  /**
   * Where the account is signed in right now. Empty for somebody who «не
   * может войти» means exactly that; one row reading «браузер» for somebody
   * who says the app does not open answers the other half of such calls.
   */
  signedIn?: SignedInPlace[];
  role: UserRole | null;
  isActive: boolean | null;
  lastLoginAt: Date | null;
  canViewPrivateData: boolean | null;
}

/** Tables whose deleted rows are kept only for «Отменить» (30 November 2026). */
const KEPT_FOR_UNDO: ReadonlySet<string> = new Set([
  'auxiliary_pioneers',
  'field_service_meetings',
]);

/**
 * A new card of somebody who starts to serve here now (R-41): an unbaptized
 * publisher with no «in our congregation since» and a ministry begun in the
 * last two months.
 */
function startsHereNow(
  dto: {
    appointment?: string;
    memberSince?: string | null;
    ministryStartDate?: string | null;
  },
  today: string,
): boolean {
  if (dto.appointment !== PublisherAppointment.UNBAPTIZED_PUBLISHER)
    return false;
  if (dto.memberSince !== null) return false;
  const start = dto.ministryStartDate?.slice(0, 7);
  if (!start) return false;
  const [y, m] = today.slice(0, 7).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - 2, 1));
  const twoBack = d.toISOString().slice(0, 7);
  return start >= twoBack;
}

@Injectable()
export class PublishersService {
  private readonly logger = new Logger(PublishersService.name);

  constructor(
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
    @InjectRepository(ServiceReport)
    private readonly reportsRepo: Repository<ServiceReport>,
    private readonly clock: CongregationClock,
    @InjectRepository(ReportMonthClosure)
    private readonly closuresRepo: Repository<ReportMonthClosure>,
    private readonly auditLogService: AuditLogService,
    private readonly pushNotificationsService: PushNotificationsService,
    private readonly usersService: UsersService,
    private readonly auxiliaryPioneersService: AuxiliaryPioneersService,
    private readonly pioneerSpells: PioneerSpellsService,
  ) {}

  /**
   * Recompute and persist a publisher's status from the last 6 months of
   * reports. No-op when statusManuallyOverridden=true. Skips the save if
   * the computed status matches the stored value.
   */
  /**
   * The month from which a publisher is expected to report: their ministry
   * start (unbaptized) or baptism date (baptized). Returns null if neither is
   * set — the status logic then falls back to the plain 6-month window.
   */
  /**
   * The month the status window ends at: the LATER of two ways a month can be
   * settled.
   *
   *   - the deadline passed (the 20th of the month after it), or
   *   - the secretary pressed «Закрыть месяц» — the collection is over
   *     because the person who collects says so, and waiting for a date he
   *     has already overtaken would mean holding a status everyone knows is
   *     stale.
   *
   * An explicit closure is only honoured for a month that has actually ended.
   * Closing the current month must not drag the window forward into a month
   * whose reports nobody could have filed yet.
   */
  private async effectiveLastClosedMonth(
    tenantId: string,
    timezone: string | null,
    now: Date,
  ): Promise<Date> {
    const byDeadline = lastClosedReportMonth(now, timezone);
    const latestEnded = monthKey(collectedReportMonth(now, timezone));
    const closure = await this.closuresRepo.findOne({
      where: {
        congregationId: tenantId,
        reportMonth: LessThanOrEqual(latestEnded),
      },
      order: { reportMonth: 'DESC' },
    });
    if (!closure) return byDeadline;
    const declared = new Date(
      `${closure.reportMonth.slice(0, 7)}-01T00:00:00Z`,
    );
    return declared.getTime() > byDeadline.getTime() ? declared : byDeadline;
  }

  private reportingStartMonth(
    publisher: Publisher,
    firstReportMonth: string | null,
  ): Date | null {
    const month = resolveReportingStartMonth({
      ministryStartDate: publisher.ministryStartDate,
      baptismDate: publisher.baptismDate,
      firstReportMonth,
      memberSince: publisher.memberSince,
    });
    if (!month) return null;
    const d = new Date(`${month}-01T00:00:00Z`);
    return isNaN(d.getTime()) ? null : d;
  }

  /**
   * What the reports say a publisher's standing is — computed, not saved.
   * Shared by the recompute and by the preview of releasing manual statuses.
   */
  private async statusByReports(
    tenantId: string,
    publisher: Publisher,
    opts: { timezone?: string | null; lastClosedMonth?: Date } = {},
  ): Promise<PublisherStatus> {
    const now = new Date(Date.now());
    // The congregation's own calendar decides when a month closed. Passed in
    // by the nightly sweep, which already holds it, so a congregation is read
    // once per run rather than once per publisher.
    const timezone =
      opts.timezone !== undefined
        ? opts.timezone
        : await this.clock.timezoneOf(tenantId);
    const lastClosed =
      opts.lastClosedMonth ??
      (await this.effectiveLastClosedMonth(tenantId, timezone, now));
    // The WHOLE history, not the window. Two things need it: the first report
    // is part of deciding when this person's counting begins, and a lapse of
    // six closed months restarts that counting from the month he came back —
    // both of which can sit outside a six-month window.
    const reports = await this.reportsRepo.find({
      where: { publisherId: publisher.id, congregationId: tenantId },
      select: { reportMonth: true, servedThisMonth: true, hoursReported: true },
    });
    const firstReportMonth = reports.reduce<string | null>((earliest, r) => {
      const m = r.reportMonth.slice(0, 7);
      return earliest === null || m < earliest ? m : earliest;
    }, null);

    const startMonth = this.reportingStartMonth(publisher, firstReportMonth);
    return computeStatusFromReports(
      reports,
      lastClosed,
      startMonth,
      collectedReportMonth(now, timezone),
    );
  }

  /**
   * RELEASING THE MANUAL STATUSES — the preview (1 November 2026).
   *
   * A status set by hand freezes a person: the reports stop counting for
   * him, so a brother marked «inactive» once stays inactive after he serves
   * again — and since then an inactive brother is given no task at all.
   * Lionel decided the standing comes from the reports only. Before any
   * hand-set status is let go, this says what letting go would do: how many
   * are held, and which way each would move. Numbers only — no names.
   */
  async previewOverrideRelease(tenantId: string): Promise<{
    held: number;
    unchanged: number;
    moves: Record<string, number>;
  }> {
    const held = await this.publishersRepo.find({
      where: { congregationId: tenantId, statusManuallyOverridden: true },
    });
    const moves: Record<string, number> = {};
    let unchanged = 0;
    for (const p of held) {
      const next =
        p.appointment === PublisherAppointment.STUDENT
          ? null
          : await this.statusByReports(tenantId, p);
      if (next === p.status) {
        unchanged += 1;
        continue;
      }
      const key = `${p.status ?? 'none'}→${next ?? 'none'}`;
      moves[key] = (moves[key] ?? 0) + 1;
    }
    return { held: held.length, unchanged, moves };
  }

  /**
   * Recompute one publisher's service status from the last six closed months.
   *
   * WHO HEARS ABOUT IT. Left to itself, this used to announce every change to
   * the group overseer, the secretary and every administrator. That was
   * written for the case worth telling — somebody has fallen behind — but it
   * fired just as loudly for the opposite: the secretary types in a late
   * report, the publisher goes from irregular back to active, and everyone
   * gets a push about a person who is fine, sent by the very people doing the
   * typing. An evening of entering reports became an evening of pushes.
   *
   * So the default is now: speak when the standing gets WORSE, stay quiet
   * when it improves. A decline is news — it is the thing the overseer would
   * want to act on. A recovery is the removal of a worry, and it is already
   * on the screen of whoever caused it.
   *
   * `notify` overrides that either way, and the congregation-wide sweep uses
   * it: silent every night, and on the day a report month closes it speaks
   * about everyone at once, in both directions, because that is the roll call.
   */
  /**
   * WHY this publisher's badge says what it says.
   *
   * The same inputs the recompute uses, handed to the rule's own explainer —
   * so what the screen shows can never drift from what the rule decided. On
   * 3 September a grey «неактивный» beside a man with a year of reports cost a
   * day of searching, because the badge was a conclusion with the reasoning
   * thrown away.
   */
  async explainStatus(
    tenantId: string,
    publisherId: string,
  ): Promise<
    ServiceStatusReasons & {
      manuallyOverridden: boolean;
      /**  /** The service year the sixth silent month would fall in. */
      sixthSilentServiceYear: number | null;
    }
  > {
    const publisher = await this.publishersRepo.findOne({
      where: { id: publisherId, congregationId: tenantId },
    });
    if (!publisher) throw new NotFoundException('Publisher not found');

    const now = new Date(Date.now());
    const timezone = await this.clock.timezoneOf(tenantId);
    const lastClosed = await this.effectiveLastClosedMonth(
      tenantId,
      timezone,
      now,
    );
    const reports = await this.reportsRepo.find({
      where: { publisherId, congregationId: tenantId },
      select: { reportMonth: true, servedThisMonth: true, hoursReported: true },
    });
    const firstReportMonth = reports.reduce<string | null>((earliest, r) => {
      const m = r.reportMonth.slice(0, 7);
      return earliest === null || m < earliest ? m : earliest;
    }, null);
    const startMonth = this.reportingStartMonth(publisher, firstReportMonth);

    const participated = new Set<string>();
    for (const r of reports) {
      if (reportedMinistry(r)) participated.add(r.reportMonth.slice(0, 7));
    }
    const reasons = explainServiceStatus({
      participated,
      startMonth: startMonth ? monthKeyOfDate(startMonth) : null,
      lastClosedMonth: monthKeyOfDate(lastClosed),
      collectedMonth: monthKeyOfDate(collectedReportMonth(now, timezone)),
    });

    return {
      ...reasons,
      manuallyOverridden: publisher.statusManuallyOverridden,
      sixthSilentServiceYear: reasons.sixthSilentMonth
        ? serviceYearOf(reasons.sixthSilentMonth)
        : null,
    };
  }

  async recomputeStatus(
    tenantId: string,
    publisherId: string,
    opts: {
      notify?: boolean;
      timezone?: string | null;
      lastClosedMonth?: Date;
    } = {},
  ): Promise<RecomputeResult> {
    const publisher = await this.publishersRepo.findOne({
      where: { id: publisherId, congregationId: tenantId },
    });
    if (!publisher) {
      throw new NotFoundException('Publisher not found.');
    }
    if (publisher.statusManuallyOverridden) return 'skipped_override';

    // Students don't submit service reports, so they have no service status.
    if (publisher.appointment === PublisherAppointment.STUDENT) {
      if (publisher.status === null) return 'unchanged';
      const before: { status: PublisherStatus | null } = {
        status: publisher.status,
      };
      publisher.status = null;
      await this.publishersRepo.save(publisher);
      await this.auditLogService.logUpdate({
        tenantId,
        entityType: 'publisher',
        entityId: publisher.id,
        before,
        after: { status: null },
        fields: ['status'],
        computed: true,
      });
      return 'updated';
    }

    const newStatus = await this.statusByReports(tenantId, publisher, opts);
    if (publisher.status === newStatus) return 'unchanged';

    const before = { status: publisher.status };
    publisher.status = newStatus;
    await this.publishersRepo.save(publisher);
    // WHO changed this. Not the publisher: he did nothing — the status was
    // computed. It used to be filed under his own name whenever he happened to
    // have a login, and skipped entirely when he had none, so the journal both
    // misnamed the author and went silent about everyone without an account.
    //
    // With no actor given, the audit log takes the user whose request caused
    // the change — the secretary who entered the report — and falls back to
    // "system" when nothing did, which is exactly right for the nightly sweep.
    // The journal screen already says «Система» for those.
    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: publisher.id,
      before,
      after: { status: newStatus },
      fields: ['status'],
      // His report caused it; the status is not his doing (R-03).
      computed: true,
    });
    // Notify a SCOPED set — the overseer of this publisher's service group,
    // the congregation secretary (keeps the reporting records), and all
    // admins. A status change (e.g. becoming irregular/inactive after missing
    // reports) is sensitive and must not fan out to every elder or the whole
    // congregation. Best-effort: errors are swallowed so a push failure can
    // never break the status pipeline.
    // A change for the worse, or an explicit instruction from the caller.
    const declined =
      LocalStatusRank[newStatus ?? 'none'] <
      LocalStatusRank[before.status ?? 'none'];
    const notify = opts.notify ?? declined;
    if (!notify) return 'updated';
    const recipientUserIds = await this.resolveStatusChangeRecipients(
      tenantId,
      publisher.serviceGroupId,
    );
    for (const recipientUserId of recipientUserIds) {
      this.pushNotificationsService
        .sendStatusChangeToUser(
          tenantId,
          recipientUserId,
          { id: publisher.id, displayName: publisher.displayName },
          before.status ?? '',
          newStatus,
        )
        .catch((err: any) => {
          this.logger.warn(
            `sendStatusChange failed for publisher=${publisher.id}: ${err?.message ?? err}`,
          );
        });
    }
    return 'updated';
  }

  /**
   * Resolve the set of user accounts that should be notified of a publisher's
   * status change: the overseer of the publisher's service group, the
   * congregation secretary, and every admin. Deduplicated; entries without a
   * linked user account are dropped. Returns an empty array when nobody
   * qualifies (rather than broadcasting).
   */
  private async resolveStatusChangeRecipients(
    tenantId: string,
    serviceGroupId: string | null,
  ): Promise<string[]> {
    const userIds = new Set<string>();

    // 1) Overseer of the publisher's service group.
    if (serviceGroupId) {
      const group = await this.publishersRepo.manager.findOne(ServiceGroup, {
        where: { id: serviceGroupId, congregationId: tenantId },
      });
      if (group?.overseerPublisherId) {
        const overseer = await this.publishersRepo.findOne({
          where: {
            id: group.overseerPublisherId,
            congregationId: tenantId,
          },
        });
        // Only when he is an elder: the service status is for elders and
        // admins (31 October 2026), and a group may be led by a ministerial
        // servant.
        if (
          overseer?.userId &&
          overseer.appointment === PublisherAppointment.ELDER
        )
          userIds.add(overseer.userId);
      }
    }

    // 2) Congregation secretary (holds the SECRETARY responsibility).
    const secretary = await this.publishersRepo.manager.findOne(
      Responsibility,
      {
        where: { congregationId: tenantId, type: ResponsibilityType.SECRETARY },
      },
    );
    if (secretary?.userId) userIds.add(secretary.userId);

    // 3) All admins of the congregation.
    const admins = await this.publishersRepo.manager.find(User, {
      where: { congregationId: tenantId, role: UserRole.ADMIN },
    });
    for (const a of admins) {
      if (a.id) userIds.add(a.id);
    }

    return [...userIds];
  }

  /**
   * Iterate every active publisher across all congregations and recompute
   * status. Used by both the nightly cron and the admin manual trigger.
   * Per-publisher errors are caught and counted — one bad row does not
   * fail the run.
   */
  /**
   * Recompute statuses for ONE congregation.
   *
   * It used to walk every active publisher in the database regardless of who
   * asked, so an administrator of one congregation silently rewrote statuses
   * in all the others. That was a bug wearing the clothes of a feature. The
   * fix is to scope it rather than to guard it: a road that does not exist
   * cannot be taken by mistake, and the operation stays useful to every
   * administrator within their own congregation.
   */
  /**
   * Every congregation, for the nightly job ONLY.
   *
   * It is a separate, plainly named method rather than an optional parameter
   * on the scoped one. An optional parameter is an invitation: someone wires
   * the endpoint to it, forgets the argument, and the whole platform is
   * rewritten by one congregation's administrator — which is exactly what used
   * to happen here. A name like this cannot be reached by forgetting.
   */
  async recomputeEveryCongregation(): Promise<{
    processed: number;
    updated: number;
    unchanged: number;
    skipped: number;
    errors: number;
    durationMs: number;
  }> {
    const startedAt = Date.now();
    // Taken from the publishers themselves rather than from a congregations
    // repository: a congregation with nobody in it has nothing to recompute,
    // and this avoids giving the publishers service a dependency it would
    // otherwise never use.
    const rows = await this.publishersRepo
      .createQueryBuilder('p')
      .select('DISTINCT p.congregation_id', 'congregationId')
      .where('p.removed_at IS NULL')
      .getRawMany<{ congregationId: string }>();
    const congregations = rows.map((r) => ({ id: r.congregationId }));
    const total = {
      processed: 0,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      errors: 0,
      durationMs: 0,
    };
    for (const congregation of congregations) {
      const one = await this.recomputeForCongregation(congregation.id, {
        notify: 'onClosingDay',
      });
      total.processed += one.processed;
      total.updated += one.updated;
      total.unchanged += one.unchanged;
      total.skipped += one.skipped;
      total.errors += one.errors;
    }
    total.durationMs = Date.now() - startedAt;
    return total;
  }

  async recomputeForCongregation(
    congregationId: string,
    opts: { notify?: RecomputeNotify } = {},
  ): Promise<{
    processed: number;
    updated: number;
    unchanged: number;
    skipped: number;
    errors: number;
    durationMs: number;
  }> {
    const startedAt = Date.now();
    const publishers = await this.publishersRepo.find({
      where: { congregationId, removedAt: IsNull() },
    });
    // Read once per congregation, not once per publisher.
    const now = new Date(Date.now());
    const timezone = await this.clock.timezoneOf(congregationId);
    const lastClosedMonth = await this.effectiveLastClosedMonth(
      congregationId,
      timezone,
      now,
    );
    // Who hears about it:
    //   'never'        — an administrator refreshing statuses by hand.
    //   'onClosingDay' — the nightly sweep. Silent every night but one: on the
    //                    day the deadline passes, a publisher who did not
    //                    report has genuinely fallen behind, and that is news.
    //                    Waking the overseer to say time has passed on any
    //                    other night is the wrong trade.
    //   'always'       — the secretary just closed the month. The fact became
    //                    true at that moment, not on the 20th, and he is
    //                    awake and looking at the screen.
    const notify =
      opts.notify === 'always' ||
      (opts.notify === 'onClosingDay' && isMonthClosingDay(now, timezone));

    let updated = 0;
    let unchanged = 0;
    let skipped = 0;
    let errors = 0;

    for (const p of publishers) {
      try {
        const result = await this.recomputeStatus(p.congregationId, p.id, {
          notify,
          timezone,
          lastClosedMonth,
        });
        if (result === 'updated') updated++;
        else if (result === 'unchanged') unchanged++;
        else if (result === 'skipped_override') skipped++;
      } catch (err: any) {
        errors++;
        this.logger.warn(
          `recomputeStatus failed for publisher=${p.id} cong=${p.congregationId}: ${err?.message ?? err}`,
        );
      }
    }

    return {
      processed: publishers.length,
      updated,
      unchanged,
      skipped,
      errors,
      durationMs: Date.now() - startedAt,
    };
  }

  /** Setting a status by hand — refused since 1 November 2026. */
  // eslint-disable-next-line @typescript-eslint/require-await
  async overrideStatus(
    _tenantId: string,
    _user: AuthenticatedUser,
    _publisherId: string,
    _dto: OverrideStatusDto,
  ): Promise<Publisher> {
    /**
     * No status by hand (Lionel, 1 November 2026). A hand-set status froze
     * the person: a brother once marked inactive stayed inactive after he
     * served again — and an inactive brother is given no task at all. The
     * standing comes from the reports alone; the route stays for the builds
     * already on phones, and says so.
     */
    throw new BadRequestException(
      refusal(
        'STATUS_BY_REPORTS_ONLY',
        'The status comes from the reports only and is not set by hand.',
      ),
    );
  }

  /**
   * Clear a manual override and trigger an immediate recompute from
   * current reports (admin/elder only).
   */
  async clearOverride(
    tenantId: string,
    user: AuthenticatedUser,
    publisherId: string,
  ): Promise<Publisher> {
    if (user.role !== UserRole.ADMIN && user.role !== UserRole.ELDER) {
      throw new ForbiddenException(
        refusal(
          'NEEDS_ROLE',
          'Only elders and admins may clear status overrides.',
          { roles: ['admin', 'elder'] },
        ),
      );
    }
    const publisher = await this.publishersRepo.findOne({
      where: { id: publisherId, congregationId: tenantId },
    });
    if (!publisher) {
      throw new NotFoundException('Publisher not found.');
    }

    const before = {
      statusManuallyOverridden: publisher.statusManuallyOverridden,
    };

    publisher.statusManuallyOverridden = false;
    publisher.statusOverriddenById = null;
    publisher.statusOverriddenAt = null;
    await this.publishersRepo.save(publisher);

    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: publisher.id,
      actorUserId: user.id,
      before,
      after: { statusManuallyOverridden: false },
      fields: ['statusManuallyOverridden'],
    });

    // Re-fetch to ensure recompute sees the cleared override flag.
    await this.recomputeStatus(tenantId, publisherId);

    const refreshed = await this.publishersRepo.findOne({
      where: { id: publisherId, congregationId: tenantId },
    });
    return refreshed!;
  }

  async findAll(
    tenantId: string,
    query: QueryPublishersDto,
    hide: RosterHide = {},
  ) {
    const qb = this.publishersRepo
      .createQueryBuilder('publisher')
      .where('publisher.congregation_id = :tenantId', { tenantId });

    // Left out IN THE QUERY, not after it (1 November 2026): filtering the
    // page afterwards kept `total` and the paging counting the hidden ones,
    // and a search plus the totals told a reader who had been left out.
    if (hide.students) {
      qb.andWhere('publisher.appointment <> :student', {
        student: PublisherAppointment.STUDENT,
      });
    }
    if (hide.inactive) {
      const keep = hide.keepInactiveIn ?? [];
      qb.andWhere(
        new Brackets((b) => {
          b.where('publisher.status IS DISTINCT FROM :inactive', {
            inactive: PublisherStatus.INACTIVE,
          });
          if (keep.length > 0)
            b.orWhere('publisher.service_group_id IN (:...keepInactiveIn)', {
              keepInactiveIn: keep,
            });
        }),
      );
    }

    if (query.includeRemoved) {
      qb.withDeleted();
    }

    if (query.serviceGroupId) {
      qb.andWhere('publisher.service_group_id = :sgId', {
        sgId: query.serviceGroupId,
      });
    }
    if (query.appointment) {
      qb.andWhere('publisher.appointment = :appointment', {
        appointment: query.appointment,
      });
    }
    if (query.pioneerType) {
      qb.andWhere('publisher.pioneer_type = :pioneerType', {
        pioneerType: query.pioneerType,
      });
    }
    if (query.isActive !== undefined) {
      qb.andWhere('publisher.is_active = :isActive', {
        isActive: query.isActive,
      });
    }

    if (query.search) {
      const pattern = `%${query.search}%`;
      qb.andWhere(
        new Brackets((b) => {
          b.where('publisher.first_name ILIKE :pattern', { pattern })
            .orWhere('publisher.last_name ILIKE :pattern', { pattern })
            .orWhere('publisher.middle_name ILIKE :pattern', { pattern })
            .orWhere('publisher.display_name ILIKE :pattern', { pattern });
        }),
      );
    }

    // A private date is no order for those who may not read it.
    const sortBy =
      hide.plainOrder && query.sortBy === PublisherSortField.BAPTISM_DATE
        ? PublisherSortField.LAST_NAME
        : (query.sortBy ?? PublisherSortField.LAST_NAME);
    const sortColumn = `publisher.${sortBy}`;
    const sortOrder = (query.sortOrder ?? 'asc').toUpperCase() as
      | 'ASC'
      | 'DESC';
    qb.orderBy(sortColumn, sortOrder);

    qb.take(query.limit ?? 50);
    qb.skip(query.offset ?? 0);

    const [data, total] = await qb.getManyAndCount();

    return {
      data,
      total,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    };
  }

  /**
   * Names-only roster for schedule display: every congregation member sees
   * assignment names on the posted schedules anyway, so exposing id +
   * displayName to any authenticated member leaks nothing new — while the
   * full directory stays restricted to privileged users (or, for a regular
   * publisher, to their own service group).
   */
  async roster(
    tenantId: string,
  ): Promise<{ data: { id: string; displayName: string }[] }> {
    const rows = await this.publishersRepo
      .createQueryBuilder('publisher')
      .select(['publisher.id', 'publisher.displayName'])
      .where('publisher.congregation_id = :tenantId', { tenantId })
      .orderBy('publisher.display_name', 'ASC')
      .getMany();
    return {
      data: rows.map((r) => ({ id: r.id, displayName: r.displayName })),
    };
  }

  /** Service group of the caller's own publisher record (null if unlinked). */
  async findOwnServiceGroupId(
    tenantId: string,
    userId: string,
  ): Promise<string | null> {
    const me = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
    });
    return me?.serviceGroupId ?? null;
  }

  /**
   * The service groups whose overseer or assistant the user's own card is —
   * those whose inactive members he may see (publicRosterPage).
   */
  async overseenServiceGroupIds(
    tenantId: string,
    userId: string,
  ): Promise<Set<string>> {
    const me = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
    });
    if (!me) return new Set();
    const groups = await this.publishersRepo.manager.find(ServiceGroup, {
      where: [
        { congregationId: tenantId, overseerPublisherId: me.id },
        { congregationId: tenantId, assistantPublisherId: me.id },
      ],
      select: { id: true },
    });
    return new Set(groups.map((g) => g.id));
  }

  /**
   * Whether the user holds ANY responsibility in the congregation. Planners
   * (schedule/duty/cleaning editors — possibly ministerial servants, not
   * elders) need the full name roster for their pickers. Queried through the
   * repository manager to avoid injecting yet another repository.
   */
  async holdsAnyResponsibility(
    tenantId: string,
    userId: string,
  ): Promise<boolean> {
    const held = await this.publishersRepo.manager.count(Responsibility, {
      where: { congregationId: tenantId, userId },
    });
    return held > 0;
  }

  async findOne(tenantId: string, id: string): Promise<Publisher> {
    const publisher = await this.publishersRepo.findOne({
      where: { id, congregationId: tenantId },
      withDeleted: true,
    });
    if (!publisher) {
      throw new NotFoundException('Publisher not found');
    }
    return publisher;
  }

  // ---------------------------------------------------------------------------
  // App access — link a person (Publisher) to a login (User).
  // ---------------------------------------------------------------------------

  /**
   * Whether the caller may see publishers' private data: admins and
   * elders always may; any other role only if granted via
   * canViewPrivateData.
   */
  async resolvePrivateAccess(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<boolean> {
    if (user.role === UserRole.ADMIN || user.role === UserRole.ELDER) {
      return true;
    }
    const account = await this.usersService.findByIdInCongregation(
      user.id,
      tenantId,
    );
    return account.canViewPrivateData === true;
  }

  async getAccess(tenantId: string, id: string): Promise<AccessSummary> {
    const publisher = await this.findOne(tenantId, id);
    if (!publisher.userId) {
      return {
        hasAccess: false,
        email: null,
        loginName: null,
        suggestedLoginName: this.usersService.suggestLoginName({
          firstName: publisher.firstName,
          lastName: publisher.lastName,
        }),
        role: null,
        isActive: null,
        lastLoginAt: null,
        canViewPrivateData: null,
      };
    }
    const user = await this.usersService.findByIdInCongregation(
      publisher.userId,
      tenantId,
    );
    const failed = await this.usersService.lastFailedLogin(user.id);
    const pending =
      user.inviteCodeExpiresAt &&
      user.inviteCodeExpiresAt.getTime() > Date.now()
        ? user.inviteCodeExpiresAt
        : null;
    return {
      hasAccess: true,
      email: user.email,
      loginName: user.loginName ?? null,
      invitePendingUntil: pending,
      hasPassword: !!user.passwordHash,
      suggestedLoginName: this.usersService.suggestLoginName({
        firstName: publisher.firstName,
        lastName: publisher.lastName,
        email: user.email,
      }),
      role: user.role,
      isActive: user.isActive,
      // An account that is plainly in use but carries no stamped entry (it
      // came in by a door that did not stamp one, before August) must not
      // read «ещё не входил» to the elder helping. Its activity stands in.
      lastLoginAt: user.lastLoginAt ?? user.lastSeenAt ?? null,
      canViewPrivateData: user.canViewPrivateData,
      lastFailedLoginAt: failed?.at ?? null,
      lastFailedLoginReason: failed?.reason ?? null,
      signedIn: await this.usersService.signedInPlaces(user.id),
    };
  }

  async grantAccess(
    tenantId: string,
    id: string,
    dto: GrantAccessDto,
    actor: AuthenticatedUser,
  ): Promise<AccessSummary> {
    const publisher = await this.findOne(tenantId, id);
    if (publisher.userId) {
      throw new ConflictException(
        refusal('HAS_APP_ACCESS', 'This person already has app access'),
      );
    }
    // An address is no longer required. Most of this congregation has none
    // written down, and demanding one left the choice between refusing them a
    // login and inventing an address that reaches nobody. What replaces it is
    // the code below, handed over in person.
    const email = (dto.email ?? publisher.email ?? '').trim() || null;
    const role = dto.isAdmin
      ? UserRole.ADMIN
      : deriveRoleFromAppointment(publisher.appointment);

    if (!dto.sendInvite && !dto.password) {
      throw new BadRequestException(
        refusal(
          'ACCESS_PASSWORD_OR_INVITE',
          'Provide a password or enable the invitation',
        ),
      );
    }

    // BEFORE the account is created, because creating it sends the invitation,
    // and the letter looks at the card to decide whether this address is the
    // person's own. Saved afterwards, their own address would be treated as
    // borrowed and the letter would arrive without a link for no reason.
    //
    // Only when asked, and never over an address the card already holds: a
    // borrowed mailbox must not quietly become somebody's contact address.
    // Note what is NOT touched — contactsConfirmedAt. An address typed by an
    // elder to deliver a code is not the person confirming their own details,
    // and the yearly contacts check must not count it as one.
    if (dto.saveEmailToCard && email && !publisher.email) {
      publisher.email = email;
      publisher.lastEditedById = actor.id;
      await this.publishersRepo.save(publisher);
      await this.auditLogService.logRawUpdate({
        tenantId,
        entityType: 'publisher',
        entityId: id,
        actorUserId: actor.id,
        subjectId: id,
        changedFields: ['email'],
        before: { email: null },
        after: { email: '<redacted>' },
      });
    }

    const created = await this.usersService.createUserByAdmin(
      {
        email: email ?? undefined,
        // Carried through at last: the field has been on the screen since the
        // rebuild, and the server refused the whole request because of it.
        loginName: dto.loginName,
        password: dto.sendInvite ? undefined : dto.password,
        role,
      },
      tenantId,
      actor.id,
      // Only an elder becomes an administrator; his card is this one.
      { cardAppointment: publisher.appointment },
    );
    publisher.userId = created.id;
    // A card with a sign-in needs no «Вход не нужен» (R-25).
    publisher.loginNotNeededReason = null;
    publisher.loginNotNeededUntil = null;
    await this.publishersRepo.save(publisher);

    // The people who were already using this mailbox learn about it now, from
    // us — before they next try the address and are told no.
    await this.usersService.noticeMailboxNowShared(email, created.id);

    const summary = await this.getAccess(tenantId, id);

    // createUserByAdmin already invited this account — it must, or an account
    // with no password is born unenterable. Asking for another invitation here
    // would issue a SECOND code and silently kill the first: exactly the kind
    // of thing nobody notices until an elder reads out a code that is dead.
    const issued = created.invitation;
    if (!issued) return summary;
    return {
      ...summary,
      inviteCode: issued.code,
      inviteSentTo: issued.sentTo,
      inviteExpiresAt: issued.expiresAt,
    };
  }

  async updateAccess(
    tenantId: string,
    id: string,
    dto: UpdateAccessDto,
    actor: AuthenticatedUser,
  ): Promise<AccessSummary> {
    const publisher = await this.findOne(tenantId, id);
    if (!publisher.userId) {
      throw new NotFoundException('This person has no app access');
    }
    if (dto.loginName !== undefined) {
      await this.usersService.changeLoginNameByAdmin(
        publisher.userId,
        dto.loginName,
        tenantId,
        actor.id,
      );
    }
    if (dto.email !== undefined) {
      await this.usersService.changeEmailByAdmin(
        publisher.userId,
        dto.email,
        tenantId,
      );
    }
    if (dto.password !== undefined) {
      await this.usersService.resetPasswordByAdmin(
        publisher.userId,
        dto.password,
        tenantId,
        actor.id,
      );
    }
    if (dto.isActive !== undefined) {
      await this.usersService.setActiveByAdmin(
        publisher.userId,
        dto.isActive,
        tenantId,
        actor.id,
      );
    }
    if (dto.isAdmin !== undefined) {
      const role = dto.isAdmin
        ? UserRole.ADMIN
        : deriveRoleFromAppointment(publisher.appointment);
      await this.usersService.updateRoleByAdmin(
        publisher.userId,
        role,
        tenantId,
        actor.id,
      );
    }
    if (dto.canViewPrivateData !== undefined) {
      await this.usersService.setPrivateAccessByAdmin(
        publisher.userId,
        dto.canViewPrivateData,
        tenantId,
        actor.id,
      );
    }
    return this.getAccess(tenantId, id);
  }

  /**
   * Call back an invitation that has not been used.
   *
   * The code went to the wrong mailbox, or was read out to the wrong person,
   * or simply is not wanted any more. Until now the only way to kill a code
   * was to issue another one — which leaves a live code either way.
   *
   * The account stays. It has no password yet, so nobody can enter it; a new
   * invitation can be issued whenever the elder is ready.
   */
  async revokeInvite(tenantId: string, id: string): Promise<AccessSummary> {
    const publisher = await this.findOne(tenantId, id);
    if (!publisher.userId) {
      throw new NotFoundException('This person has no app access');
    }
    await this.usersService.revokeInvitation(publisher.userId, tenantId);
    await this.auditLogService.logFact({
      tenantId,
      entityType: 'user',
      entityId: publisher.userId,
      action: 'UPDATE',
      subjectId: id,
      detail: { invitation: 'revoked' },
    });
    return this.getAccess(tenantId, id);
  }

  /**
   * A fresh invitation — for someone whose code expired, or who never got the
   * letter, or who has no address and simply needs the code read out again.
   *
   * The new code replaces the old one, which stops working. That is why the
   * answer carries it: an elder who cannot see what he has just issued would
   * have to ask for another, and kill this one too.
   */
  async resendInvite(
    tenantId: string,
    id: string,
    opts: { post?: boolean } = {},
  ): Promise<AccessSummary> {
    const publisher = await this.findOne(tenantId, id);
    if (!publisher.userId) {
      throw new NotFoundException('This person has no app access');
    }
    const user = await this.usersService.findByIdInCongregation(
      publisher.userId,
      tenantId,
    );
    const issued = await this.usersService.sendInvitation(user.id, {
      post: opts.post,
    });
    await this.auditLogService.logFact({
      tenantId,
      entityType: 'user',
      entityId: user.id,
      action: 'UPDATE',
      subjectId: id,
      detail: { invitation: 'issued' },
    });
    return {
      ...(await this.getAccess(tenantId, id)),
      inviteCode: issued.code,
      inviteSentTo: issued.sentTo,
      inviteExpiresAt: issued.expiresAt,
    };
  }

  /**
   * Enforce that a publisher's appointment is consistent with pioneer service:
   * only baptized publishers (publisher / ministerial servant / elder) may be
   * pioneers. Students and unbaptized publishers may report field service (the
   * "served" checkbox) but cannot be pioneers of any kind.
   */
  private assertAppointmentConsistency(
    appointment: PublisherAppointment | undefined,
    pioneerType: PioneerType | undefined,
  ): void {
    if (appointment === undefined) return;
    const isBaptized =
      appointment === PublisherAppointment.PUBLISHER ||
      appointment === PublisherAppointment.MINISTERIAL_SERVANT ||
      appointment === PublisherAppointment.ELDER;
    if (
      !isBaptized &&
      pioneerType !== undefined &&
      pioneerType !== PioneerType.NONE
    ) {
      throw new BadRequestException(
        refusal(
          'PIONEER_NOT_BAPTIZED',
          'Only baptized publishers may be pioneers; students and unbaptized ' +
            'publishers cannot have a pioneer type.',
        ),
      );
    }
  }

  async create(tenantId: string, dto: CreatePublisherDto): Promise<Publisher> {
    this.assertAppointmentConsistency(dto.appointment, dto.pioneerType);
    const displayName = this.buildDisplayName(
      dto.firstName,
      dto.middleName ?? null,
      dto.lastName,
    );
    const capabilities = {
      ...(dto.gender === Gender.SISTER ? { hospitality: true } : {}),
      ...(dto.capabilities ?? {}),
    };
    // In our congregation since: left out (an app that does not ask yet) is
    // this month — a card made today is a brother who came now; null is
    // «here for as long as our records go» (1 November 2026).
    const memberSince =
      dto.memberSince === undefined
        ? firstOfMonth(await this.clock.todayFor(tenantId))
        : dto.memberSince && firstOfMonth(dto.memberSince);
    const publisher = this.publishersRepo.create({
      ...dto,
      memberSince,
      congregationId: tenantId,
      displayName,
      capabilities,
      // The day he became an unbaptized publisher, for the announcement
      // offered to the body coordinator (R-41) — only for one who starts
      // here now: no «in our congregation since» and a ministry begun in the
      // last two months. A transfer, or a card typed in from paper, is not
      // news (independent check).
      unbaptizedSince: startsHereNow(dto, await this.clock.todayFor(tenantId))
        ? await this.clock.todayFor(tenantId)
        : null,
    });
    publisher.pioneerMonthGoal = monthGoalFor(publisher);
    const saved = await this.publishersRepo.save(publisher);
    // Who added him, before anything the app works out about him (R-05). His
    // contacts and dates of life are his card's, not the journal's.
    await this.auditLogService.logCreate({
      tenantId,
      entityType: 'publisher',
      entityId: saved.id,
      subjectId: saved.id,
      after: {
        lastName: saved.lastName,
        firstName: saved.firstName,
        appointment: saved.appointment,
        pioneerType: saved.pioneerType,
        serviceGroupId: saved.serviceGroupId,
        memberSince: saved.memberSince,
      },
    });
    // His standing at once, not the column's default «inactive» until the
    // night (1 November 2026): an inactive card is in nobody's list but the
    // elders', and a brother just entered would vanish from the planners'.
    // Never at the price of the card: the night's sweep catches up.
    const standing = await this.recomputeStatus(tenantId, saved.id, {
      notify: false,
    }).catch((err: unknown) => {
      this.logger.warn(
        `recomputeStatus after create failed for publisher=${saved.id}: ${String(err)}`,
      );
      return null;
    });
    if (standing === 'updated') {
      const fresh = await this.publishersRepo.findOne({
        where: { id: saved.id, congregationId: tenantId },
      });
      if (fresh) saved.status = fresh.status;
    }
    /**
     * A card made as a pioneer gets its spell at once (23 October 2026).
     *
     * Only editing the card opened one, so a pioneer entered as such was an
     * ordinary publisher to everything that asks the spells: the report form
     * refused his hours, S-1 and the pioneer year counted him elsewhere —
     * until somebody happened to edit the card.
     */
    await this.pioneerSpells.syncWithCard({
      congregationId: tenantId,
      publisherId: saved.id,
      pioneerType: saved.pioneerType,
      pioneerSince: saved.pioneerSince ?? null,
      todayIso: await this.clock.todayFor(tenantId),
      actorUserId: null,
    });
    return saved;
  }

  // ---- The pioneer history on the card (30 October 2026) ---------------

  /** Every spell of permanent pioneering, newest first, and the sum. */
  async pioneerHistory(
    tenantId: string,
    id: string,
  ): Promise<PioneerHistory & { eligibility: NoQuotaEligibility }> {
    const publisher = await this.findOne(tenantId, id);
    const today = await this.clock.todayFor(tenantId);
    const history = await this.pioneerSpells.history(tenantId, id, today);
    return {
      ...history,
      // Points 1 and 2 of point 9, as far as the card and the history know.
      eligibility: noQuotaEligibility(
        publisher.birthDate ?? null,
        await this.pioneerSpells.forPublisher(tenantId, id),
        today,
      ),
    };
  }

  /**
   * Point 9: the elders allow him to serve without the hours requirement,
   * from the day they decided (the secretary writes it down).
   */
  async setPioneerNoQuota(
    tenantId: string,
    id: string,
    decidedOn: string,
    actorUserId?: string,
  ) {
    const publisher = await this.findOne(tenantId, id);
    const { before, after } = await this.pioneerSpells.setNoQuota({
      congregationId: tenantId,
      publisherId: id,
      decidedOn,
      todayIso: await this.clock.todayFor(tenantId),
    });
    await this.journalNoQuota(tenantId, publisher, actorUserId, before, after);
    return this.pioneerHistory(tenantId, id);
  }

  /** The decision taken back: this service year stays free, then the norm. */
  async endPioneerNoQuota(tenantId: string, id: string, actorUserId?: string) {
    const publisher = await this.findOne(tenantId, id);
    const changed = await this.pioneerSpells.endNoQuota({
      congregationId: tenantId,
      publisherId: id,
      todayIso: await this.clock.todayFor(tenantId),
    });
    if (changed) {
      await this.journalNoQuota(
        tenantId,
        publisher,
        actorUserId,
        changed.before,
        changed.after,
      );
    }
    return this.pioneerHistory(tenantId, id);
  }

  private async journalNoQuota(
    tenantId: string,
    publisher: Publisher,
    actorUserId: string | undefined,
    before: PioneerSpell,
    after: PioneerSpell,
  ): Promise<void> {
    const line = (s: PioneerSpell) =>
      s.noQuotaDecidedOn
        ? `${String(s.noQuotaDecidedOn).slice(0, 10)}–${
            s.noQuotaEndedOn ? String(s.noQuotaEndedOn).slice(0, 10) : ''
          }`
        : null;
    await this.auditLogService.logRawUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: publisher.id,
      actorUserId: actorUserId ?? null,
      subjectId: publisher.userId ?? null,
      changedFields: ['pioneerNoQuota'],
      before: { pioneerNoQuota: line(before) },
      after: { pioneerNoQuota: line(after) },
    });
  }

  /**
   * What ending his pioneering with this last month would meet (30 October
   * 2026): months after it that already went to the branch with him on a
   * pioneer line, and months after it whose reports came with hours. Nothing
   * of it changes — the sent sheets stay as sent — but the secretary is told
   * before he says it.
   */
  async pioneerEndImpact(
    tenantId: string,
    id: string,
    lastMonth: string,
  ): Promise<{ sentAsPioneer: string[]; reportedHours: string[] }> {
    await this.findOne(tenantId, id);
    const after = `${lastMonth.slice(0, 7)}-01`;
    const sheets = await this.reportsRepo.manager
      .getRepository(ReportSnapshot)
      .find({ where: { congregationId: tenantId, kind: 'monthly' } });
    const sentAsPioneer = sheets
      .filter((s) => s.period > lastMonth.slice(0, 7))
      .filter((s) =>
        ['reported:regular', 'reported:special', 'reported:missionary'].some(
          (line) => (s.members?.[line] ?? []).includes(id),
        ),
      )
      .map((s) => s.period)
      .sort();
    const reports = await this.reportsRepo.find({
      where: { congregationId: tenantId, publisherId: id },
    });
    const reportedHours = reports
      .filter(
        (r) =>
          String(r.reportMonth).slice(0, 10) > after &&
          (r.hoursReported ?? 0) > 0,
      )
      .map((r) => String(r.reportMonth).slice(0, 7))
      .sort();
    return { sentAsPioneer, reportedHours };
  }

  /** A past spell copied in from the paper S-21. */
  async addPastPioneerSpell(
    tenantId: string,
    id: string,
    input: PastSpellInput,
    actorUserId?: string,
  ): Promise<PioneerHistory> {
    const publisher = await this.findOne(tenantId, id);
    const today = await this.clock.todayFor(tenantId);
    const spell = await this.pioneerSpells.addPast({
      congregationId: tenantId,
      publisherId: id,
      input,
      todayIso: today,
      actorUserId: actorUserId ?? null,
    });
    await this.journalPioneerHistory(
      tenantId,
      publisher,
      actorUserId,
      null,
      spell,
    );
    return this.pioneerSpells.history(tenantId, id, today);
  }

  /** A closed spell corrected — kind, first or last month. */
  async updatePastPioneerSpell(
    tenantId: string,
    id: string,
    spellId: string,
    input: PastSpellInput,
    actorUserId?: string,
  ): Promise<PioneerHistory> {
    const publisher = await this.findOne(tenantId, id);
    const today = await this.clock.todayFor(tenantId);
    const { before, after } = await this.pioneerSpells.updatePast({
      congregationId: tenantId,
      publisherId: id,
      spellId,
      input,
      todayIso: today,
    });
    await this.journalPioneerHistory(
      tenantId,
      publisher,
      actorUserId,
      before,
      after,
    );
    return this.pioneerSpells.history(tenantId, id, today);
  }

  /** «Отменить» after removing a past spell. */
  async restorePastPioneerSpell(
    tenantId: string,
    id: string,
    spellId: string,
    actorUserId?: string,
  ): Promise<PioneerHistory> {
    const publisher = await this.findOne(tenantId, id);
    const today = await this.clock.todayFor(tenantId);
    const back = await this.pioneerSpells.restorePast({
      congregationId: tenantId,
      publisherId: id,
      spellId,
      todayIso: today,
    });
    if (back) {
      await this.journalPioneerHistory(
        tenantId,
        publisher,
        actorUserId,
        null,
        back,
      );
    }
    return this.pioneerSpells.history(tenantId, id, today);
  }

  /** A closed spell written in error, taken out. */
  async removePastPioneerSpell(
    tenantId: string,
    id: string,
    spellId: string,
    actorUserId?: string,
  ): Promise<PioneerHistory> {
    const publisher = await this.findOne(tenantId, id);
    const removed = await this.pioneerSpells.removePast({
      congregationId: tenantId,
      publisherId: id,
      spellId,
    });
    await this.journalPioneerHistory(
      tenantId,
      publisher,
      actorUserId,
      removed,
      null,
    );
    return this.pioneerSpells.history(
      tenantId,
      id,
      await this.clock.todayFor(tenantId),
    );
  }

  /**
   * One line in the card's journal: which stretch, before and after. The
   * history decides S-21 notes and the years a pioneer has served, so a
   * change to it is said like any other change to the card — but it is not
   * put back from the journal: the spell itself is corrected or removed.
   */
  private async journalPioneerHistory(
    tenantId: string,
    publisher: Publisher,
    actorUserId: string | undefined,
    before: PioneerSpell | null,
    after: PioneerSpell | null,
  ): Promise<void> {
    const line = (s: PioneerSpell | null) =>
      s
        ? `${s.pioneerType} ${String(s.startMonth).slice(0, 7)}–${
            s.endMonth ? String(s.endMonth).slice(0, 7) : ''
          }`
        : null;
    await this.auditLogService.logRawUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: publisher.id,
      actorUserId: actorUserId ?? null,
      subjectId: publisher.userId ?? null,
      changedFields: ['pioneerHistory'],
      before: { pioneerHistory: line(before) },
      after: { pioneerHistory: line(after) },
    });
  }

  /**
   * «The kind was written down wrong» (23 October 2026): the card and its open
   * spell take the right kind for all the months it covers. A change of kind
   * from a month on is an ordinary edit of the card; this is the other thing,
   * asked for on purpose and journalled as a correction.
   */
  async correctPioneerKind(
    tenantId: string,
    id: string,
    pioneerType: PioneerType,
    actorUserId?: string,
  ): Promise<Publisher> {
    const publisher = await this.findOne(tenantId, id);
    const before = publisher.pioneerType;
    if (
      before === pioneerType ||
      ![
        PioneerType.REGULAR,
        PioneerType.SPECIAL,
        PioneerType.MISSIONARY,
      ].includes(before)
    ) {
      throw new BadRequestException(
        refusal(
          'PIONEER_KIND_CORRECTION_INVALID',
          'Only the kind of a current regular, special or missionary pioneer can be corrected.',
        ),
      );
    }
    this.assertAppointmentConsistency(publisher.appointment, pioneerType);
    await this.pioneerSpells.correctOpenKind({
      congregationId: tenantId,
      publisherId: id,
      pioneerType,
    });
    publisher.pioneerType = pioneerType;
    publisher.pioneerMonthGoal = monthGoalFor(publisher);
    publisher.lastEditedById = actorUserId ?? publisher.lastEditedById;
    const saved = await this.publishersRepo.save(publisher);
    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: id,
      actorUserId: actorUserId ?? null,
      subjectId: saved.userId ?? null,
      before: { pioneerType: before },
      after: { pioneerType, correction: true },
      fields: ['pioneerType'],
    });
    return saved;
  }

  /**
   * "These contacts are still correct" for someone else — the secretary doing
   * the yearly check for a publisher who does not use the app.
   */
  async confirmContacts(
    tenantId: string,
    id: string,
    actorUserId?: string,
  ): Promise<Publisher> {
    const publisher = await this.findOne(tenantId, id);
    publisher.contactsConfirmedAt = new Date();
    publisher.contactsConfirmedByUserId = actorUserId ?? null;
    publisher.lastEditedById = actorUserId ?? publisher.lastEditedById;
    const saved = await this.publishersRepo.save(publisher);
    await this.auditLogService.logFact({
      tenantId,
      entityType: 'publisher',
      entityId: id,
      action: 'UPDATE',
      actorUserId,
      subjectId: id,
      detail: { contactsConfirmed: true },
    });
    return saved;
  }

  /**
   * A student starts to report (R-41). One card, no second one: his parts,
   * history and group stay with him. The month is his first report's — not
   * after this month, and not more than a year back.
   */
  async becomePublisher(
    tenantId: string,
    id: string,
    firstReportMonth: string,
    actorUserId?: string,
  ): Promise<Publisher> {
    const card = await this.findOne(tenantId, id);
    if (card.appointment !== PublisherAppointment.STUDENT) {
      throw new ConflictException(
        refusal('NOT_A_STUDENT', 'Only a student becomes a publisher here.'),
      );
    }
    const thisMonth = (await this.clock.todayFor(tenantId)).slice(0, 7);
    const [y, m] = thisMonth.split('-').map(Number);
    const yearBack = `${y - 1}-${String(m).padStart(2, '0')}`;
    if (firstReportMonth > thisMonth || firstReportMonth < yearBack) {
      throw new BadRequestException(
        refusal(
          'INVALID_FIELD',
          'firstReportMonth must be this month or within the year before.',
          { fields: [{ field: 'firstReportMonth', rules: ['range'] }] },
        ),
      );
    }
    return this.update(
      tenantId,
      id,
      {
        appointment: PublisherAppointment.UNBAPTIZED_PUBLISHER,
        ministryStartDate: `${firstReportMonth}-01`,
        memberSince: null,
      } as UpdatePublisherDto,
      actorUserId,
    );
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdatePublisherDto,
    actorUserId?: string,
  ): Promise<Publisher> {
    const publisher = await this.findOne(tenantId, id);
    const prevPioneerType = publisher.pioneerType;
    const prevPioneerSince = publisher.pioneerSince ?? null;
    // The three fields the service status is counted from. When one of them
    // moves, the standing on the card is stale from that moment — and it used
    // to stay stale until the next nightly sweep, so a corrected baptism date
    // showed no effect at all and looked like it had not saved.
    const statusInputsBefore = {
      appointment: publisher.appointment,
      baptismDate: publisher.baptismDate ?? null,
      ministryStartDate: publisher.ministryStartDate ?? null,
      memberSince: publisher.memberSince ?? null,
    };
    const recordBefore = recordFieldsOf(publisher);
    // Contacts count as checked whenever somebody touches them — the publisher
    // themselves or the secretary on their behalf. One rule, so the card always
    // shows a date somebody can trust.
    const contactsBefore = {
      mobilePhone: publisher.mobilePhone ?? null,
      email: publisher.email ?? null,
      address: publisher.address ?? null,
    };
    // The last month of pioneering is not a field of the card: it goes to
    // the spell that ends, below.
    const { pioneerEndMonth, ...cardFields } = dto;
    if (cardFields.memberSince)
      cardFields.memberSince = firstOfMonth(cardFields.memberSince);
    Object.assign(publisher, cardFields);
    // «In our congregation since» moved: the secretary's «this is right»
    // was about the old month, so it is asked again (R-41).
    if ((publisher.memberSince ?? null) !== statusInputsBefore.memberSince)
      publisher.memberSinceCheckedAt = null;
    // A student became an unbaptized publisher now (R-41): the day is kept
    // for the announcement offered to the body coordinator. A correction of
    // the appointment back and forth is not news (independent check).
    if (
      publisher.appointment === PublisherAppointment.UNBAPTIZED_PUBLISHER &&
      statusInputsBefore.appointment === PublisherAppointment.STUDENT
    )
      publisher.unbaptizedSince = await this.clock.todayFor(tenantId);
    publisher.pioneerMonthGoal = monthGoalFor(publisher);
    const contactsChanged =
      (publisher.mobilePhone ?? null) !== contactsBefore.mobilePhone ||
      (publisher.email ?? null) !== contactsBefore.email ||
      (publisher.address ?? null) !== contactsBefore.address;
    if (contactsChanged) {
      publisher.contactsConfirmedAt = new Date();
      publisher.contactsConfirmedByUserId = actorUserId ?? null;
    }
    this.assertAppointmentConsistency(
      publisher.appointment,
      publisher.pioneerType,
    );

    if (
      dto.firstName !== undefined ||
      dto.middleName !== undefined ||
      dto.lastName !== undefined
    ) {
      publisher.displayName = this.buildDisplayName(
        publisher.firstName,
        publisher.middleName,
        publisher.lastName,
      );
    }

    // Keep a linked login's role in sync with the person's appointment.
    if (dto.appointment !== undefined && publisher.userId) {
      await this.usersService.syncRoleFromAppointment(
        publisher.userId,
        deriveRoleFromAppointment(publisher.appointment),
        tenantId,
        actorUserId,
      );
    }

    // A change of kind must start after the current kind began — asked
    // BEFORE the card saves (23 October 2026). The spell sync below only
    // logs, so a refusal there would leave the card changed and the
    // history rewritten.
    const PERMANENT_KINDS: PioneerType[] = [
      PioneerType.REGULAR,
      PioneerType.SPECIAL,
      PioneerType.MISSIONARY,
    ];
    // He stops pioneering: the secretary's last month, checked before the
    // card saves. One path for every screen that ends it (30 October 2026).
    const endsPioneering =
      PERMANENT_KINDS.includes(prevPioneerType) &&
      !PERMANENT_KINDS.includes(publisher.pioneerType);
    const endMonth = endsPioneering ? (pioneerEndMonth ?? null) : null;
    if (endMonth) {
      await this.pioneerSpells.assertEndMonth({
        congregationId: tenantId,
        publisherId: publisher.id,
        endMonth,
        todayIso: await this.clock.todayFor(tenantId),
      });
    }
    // A corrected «since» is checked too (30 October 2026): moved back into
    // a stretch of the history, it would put one month into two spells.
    if (
      publisher.pioneerType !== prevPioneerType ||
      (publisher.pioneerSince ?? null) !== prevPioneerSince
    ) {
      await this.pioneerSpells.assertCardChange({
        congregationId: tenantId,
        publisherId: publisher.id,
        pioneerType: publisher.pioneerType,
        pioneerSince: publisher.pioneerSince ?? null,
        todayIso: await this.clock.todayFor(tenantId),
      });
    }

    publisher.lastEditedById = actorUserId ?? publisher.lastEditedById;
    const saved = await this.publishersRepo.save(publisher);
    // What the reports of a past year rest on: the appointment, the pioneer
    // kind, the dates counting starts from, the group, and the three marks the
    // S-10 asks about. A sent report keeps its own copy, but somebody asking
    // «when did he become deaf on the card, and who said so» had no answer at
    // all. Contact details stay out — they are journaled by name only,
    // elsewhere, and the journal must not become a second copy of them.
    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: saved.id,
      actorUserId: actorUserId ?? null,
      subjectId: saved.userId ?? null,
      before: recordBefore,
      after: recordFieldsOf(saved),
      fields: [...RECORD_FIELDS],
    });

    // Becoming a regular/special/missionary pioneer ends any open auxiliary
    // period — the two must not overlap. Uses the pioneer start month if given,
    // else the current month.
    const PERMANENT: PioneerType[] = [
      PioneerType.REGULAR,
      PioneerType.SPECIAL,
      PioneerType.MISSIONARY,
    ];
    const becamePermanent =
      PERMANENT.includes(publisher.pioneerType) &&
      !PERMANENT.includes(prevPioneerType);
    // Spells follow the card, on EVERY path that changes it — appointment,
    // correction, removal, change of kind. The migration filled in the past;
    // without this nothing fills in the future, and the first pioneer
    // appointed afterwards would quietly leave the pioneer lines of the
    // monthly figures once the readers move onto spells.
    await this.pioneerSpells
      .syncWithCard({
        congregationId: tenantId,
        publisherId: saved.id,
        pioneerType: saved.pioneerType,
        pioneerSince: saved.pioneerSince ?? null,
        todayIso: await this.clock.todayFor(tenantId),
        actorUserId: actorUserId ?? null,
        endMonth,
      })
      .then(async (out) => {
        // The stretch that ended, said in the journal as the history says
        // it: «Общий пионер · март 2012 – декабрь 2026».
        if (out.closed && endsPioneering) {
          await this.journalPioneerHistory(
            tenantId,
            saved,
            actorUserId,
            { ...out.closed, endMonth: null } as PioneerSpell,
            out.closed,
          );
        }
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `pioneer spell sync failed for publisher=${saved.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });

    if (becamePermanent) {
      // The congregation's own date, not the server's: closing the auxiliary
      // period a month early would overlap the permanent one, which the note
      // above forbids — and this WRITES, so a wrong day stays in the data.
      const fromMonth =
        publisher.pioneerSince ?? (await this.clock.todayFor(tenantId));
      await this.auxiliaryPioneersService.closeActiveForPublisher(
        tenantId,
        publisher.id,
        fromMonth,
      );
    }

    const statusInputsChanged =
      saved.appointment !== statusInputsBefore.appointment ||
      (saved.baptismDate ?? null) !== statusInputsBefore.baptismDate ||
      (saved.ministryStartDate ?? null) !==
        statusInputsBefore.ministryStartDate ||
      (saved.memberSince ?? null) !== statusInputsBefore.memberSince;
    if (statusInputsChanged) {
      // Silently: correcting forty cards must not become forty pushes to the
      // group overseer and the secretary. The recompute is a consequence of
      // the edit, not news about the person.
      await this.recomputeStatus(tenantId, saved.id, { notify: false }).catch(
        (err: unknown) => {
          this.logger.warn(
            `recomputeStatus after edit failed for publisher=${saved.id}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        },
      );
    }

    return saved;
  }

  /**
   * Resolves the display name (or email) of the login that last edited a
   * publisher card. Used to sign edits on the card; null if unknown.
   */
  async resolveEditorName(
    tenantId: string,
    userId: string | null,
  ): Promise<string | null> {
    if (!userId) return null;
    const editor = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
      withDeleted: true,
    });
    if (editor) return editor.displayName;
    const user = await this.usersService
      .findByIdInCongregation(userId, tenantId)
      .catch(() => null);
    return user?.email ?? null;
  }

  /**
   * Bulk-assign publishers to a service group (membership). One group per
   * publisher, so this moves them out of any previous group. Tenant-scoped.
   */
  async setServiceGroupBulk(
    tenantId: string,
    publisherIds: string[],
    serviceGroupId: string,
  ): Promise<void> {
    if (publisherIds.length === 0) return;
    const were = await this.publishersRepo.find({
      where: { id: In(publisherIds), congregationId: tenantId },
      select: { id: true, serviceGroupId: true },
    });
    await this.publishersRepo.update(
      { id: In(publisherIds), congregationId: tenantId },
      { serviceGroupId },
    );
    // One line a person, as when his card is edited: moving ten at once from
    // the group's own screen left no trace at all (R-05).
    for (const p of were) {
      await this.logGroup(tenantId, p.id, p.serviceGroupId, serviceGroupId);
    }
  }

  /** Remove a publisher from a group, but only if currently in that group. */
  async removeFromGroup(
    tenantId: string,
    publisherId: string,
    serviceGroupId: string,
  ): Promise<void> {
    const done = await this.publishersRepo.update(
      { id: publisherId, congregationId: tenantId, serviceGroupId },
      { serviceGroupId: null },
    );
    if (done.affected) {
      await this.logGroup(tenantId, publisherId, serviceGroupId, null);
    }
  }

  private async logGroup(
    tenantId: string,
    publisherId: string,
    before: string | null,
    after: string | null,
  ): Promise<void> {
    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: publisherId,
      subjectId: publisherId,
      before: { serviceGroupId: before },
      after: { serviceGroupId: after },
      fields: ['serviceGroupId'],
    });
  }

  /**
   * What marking this card departed would take with it — asked by the window
   * before anything happens, so the secretary sees the sign-in and the
   * responsibilities by name rather than discovering them afterwards.
   */
  async removalImpact(
    tenantId: string,
    id: string,
    actorUserId?: string,
  ): Promise<{
    account: {
      active: boolean;
      role: UserRole;
      closable: boolean;
      refusal: string | null;
    } | null;
    responsibilities: ResponsibilityType[];
  }> {
    const publisher = await this.findOne(tenantId, id);
    if (!publisher.userId) return { account: null, responsibilities: [] };
    const m = this.publishersRepo.manager;
    const account = await m
      .getRepository(User)
      .findOne({ where: { id: publisher.userId, congregationId: tenantId } });
    if (!account) return { account: null, responsibilities: [] };
    const held = await m.getRepository(Responsibility).find({
      where: { congregationId: tenantId, userId: account.id },
    });
    let refusalCode: string | null = null;
    try {
      await this.assertAccountClosable(tenantId, account, actorUserId);
    } catch (err) {
      const body = (err as { getResponse?: () => unknown }).getResponse?.();
      refusalCode =
        (body as { code?: string } | undefined)?.code ?? 'ACCOUNT_NOT_CLOSABLE';
    }
    return {
      account: {
        active: account.isActive,
        role: account.role,
        closable: account.isActive && refusalCode === null,
        refusal: refusalCode,
      },
      responsibilities: held.map((r) => r.type),
    };
  }

  /**
   * The same three protections the users screen keeps: nobody closes his own
   * sign-in, the owner's, or the last administrator's.
   */
  private async assertAccountClosable(
    tenantId: string,
    account: User,
    actorUserId?: string,
  ): Promise<void> {
    if (actorUserId && account.id === actorUserId) {
      throw new ForbiddenException(
        refusal('OWN_DEACTIVATION', 'You cannot deactivate yourself'),
      );
    }
    if (account.isOwner) {
      throw new ForbiddenException(
        refusal('OWNER_PROTECTED', 'The owner account cannot be deactivated'),
      );
    }
    if (account.role === UserRole.ADMIN) {
      const admins = await this.publishersRepo.manager
        .getRepository(User)
        .count({
          where: {
            congregationId: tenantId,
            role: UserRole.ADMIN,
            isActive: true,
          },
        });
      if (admins <= 1) {
        throw new ForbiddenException(
          refusal(
            'LAST_ACTIVE_ADMIN',
            'Cannot deactivate the last active admin in this congregation',
          ),
        );
      }
    }
  }

  async remove(
    tenantId: string,
    id: string,
    dto: RemovePublisherDto,
    actorUserId?: string,
  ): Promise<Publisher> {
    const publisher = await this.findOne(tenantId, id);
    if (publisher.deletedAt) {
      throw new BadRequestException(
        refusal('PUBLISHER_ALREADY_REMOVED', 'Publisher already removed'),
      );
    }
    publisher.removalReason = dto.reason;
    publisher.removedNote = dto.note ?? null;
    publisher.removedAt = dto.date ? new Date(dto.date) : new Date();
    publisher.restoredAt = null;
    publisher.isActive = false;

    /**
     * What leaves with the person (23 October 2026).
     *
     * Marking a card departed used to touch the card and nothing else: a
     * departed elder signed in the next day with his role, his
     * responsibilities and every report he could read before. Now his
     * responsibilities are always taken off — nobody who has left can be the
     * congregation's secretary — and, when the window's box is ticked, his
     * sign-in is closed and his devices signed out. All of it in one
     * transaction: half a departure (card gone, access alive) is the very
     * state this exists to end.
     */
    const userId = publisher.userId ?? null;
    const account = userId
      ? await this.publishersRepo.manager
          .getRepository(User)
          .findOne({ where: { id: userId, congregationId: tenantId } })
      : null;
    /**
     * The sign-in closes with the departure — always, no longer a box to tick
     * (users audit, 6 December 2026). Unticked, it left a person who had left
     * signing in and reading the congregation's data, and the users screen
     * showed him as a mere «not linked to a card». The three it cannot close
     * stay open, as the impact window already says: one's own, the owner's,
     * the last administrator's. `dto.closeAccount` from an older app is not
     * read.
     */
    let closing = !!account && account.isActive;
    if (closing) {
      try {
        await this.assertAccountClosable(tenantId, account!, actorUserId);
      } catch (err) {
        // Only a refusal keeps the sign-in open. Anything else (the database)
        // must stop the departure, not let it leave the sign-in open unseen
        // (review of 6 December 2026).
        if (!(err instanceof ForbiddenException)) throw err;
        closing = false;
      }
    }

    const removedResponsibilities =
      await this.publishersRepo.manager.transaction(async (m) => {
        await m.getRepository(Publisher).save(publisher);
        await m.getRepository(Publisher).softDelete(id);
        let taken: Responsibility[] = [];
        if (account) {
          const repo = m.getRepository(Responsibility);
          taken = await repo.find({
            where: { congregationId: tenantId, userId: account.id },
          });
          if (taken.length) await repo.remove(taken.map((r) => ({ ...r })));
        }
        if (closing && account && account.role === UserRole.ADMIN) {
          // Counted again under a lock: two administrators removing each
          // other's cards at once each saw two, and both would close
          // (review of 6 December 2026). The second waits for the first and
          // then sees one.
          const admins: { id: string }[] = await m.query(
            `SELECT id FROM users
              WHERE congregation_id = $1 AND role = 'admin' AND is_active
              FOR UPDATE`,
            [tenantId],
          );
          if (admins.length <= 1) closing = false;
        }
        if (closing && account) {
          await m.getRepository(User).update(account.id, {
            isActive: false,
            closedOnDepartureAt: new Date(),
          });
          // Ended the one way every closed sign-in ends (auth R-15).
          await endSessions(m.getRepository(RefreshSession), {
            userId: account.id,
          });
        }
        return taken;
      });

    // An administrator's sign-in closed by his departure is an administrator
    // gone: said like any change of the role (users audit, 6 December 2026).
    if (closing && account?.role === UserRole.ADMIN) {
      await this.usersService.tellAdminChange(
        tenantId,
        account.id,
        false,
        actorUserId,
      );
    }

    for (const r of removedResponsibilities) {
      await this.auditLogService.logEvent({
        tenantId,
        entityType: 'responsibility',
        entityId: r.id,
        action: 'DELETE',
        actorUserId: actorUserId ?? null,
        subjectId: r.userId,
        detail: { type: r.type, userId: r.userId, reason: 'departed' },
      });
    }
    if (closing && account) {
      await this.auditLogService.logUpdate({
        tenantId,
        entityType: 'user',
        entityId: account.id,
        actorUserId: actorUserId ?? null,
        subjectId: account.id,
        before: { isActive: true },
        after: { isActive: false },
        fields: ['isActive'],
      });
    }
    // An auxiliary period does not outlive the person's place here (29
    // October 2026): «until cancelled» ran on for ever after a move, in the
    // committee's working list. It ends with the month he left.
    {
      const d = publisher.removedAt;
      const next = new Date(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
      );
      await this.auxiliaryPioneersService.closeActiveForPublisher(
        tenantId,
        id,
        next.toISOString().slice(0, 10),
        'departed',
      );
    }
    // A departure moves every report about the months after it, and the day
    // it is ENTERED is not the day he left. Both are kept: the entry's own
    // time, and the day and reason as typed. The note stays out — it is the
    // secretary's words about a person.
    await this.auditLogService.logRawUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: id,
      actorUserId: actorUserId ?? null,
      subjectId: publisher.userId ?? null,
      changedFields: ['removedAt', 'removalReason'],
      before: { removedAt: null, removalReason: null },
      after: {
        removedAt: publisher.removedAt.toISOString().slice(0, 10),
        removalReason: publisher.removalReason,
      },
    });
    return this.findOne(tenantId, id);
  }

  /**
   * Permanently delete a publisher row (hard delete). Refuses if the publisher
   * has any history (service reports, program assignments, duties or
   * field-service conductor roles) so that history is never silently broken;
   * such publishers must be marked departed via remove() instead. Intended for
   * clean-up of mistaken / duplicate records only. Admin-gated in the controller.
   */

  /**
   * Every row in the database that points at this publisher, asked of the
   * schema, not remembered.
   *
   * A hand-written list of tables is wrong the day a table is added, and this
   * one was wrong long before that: it named five relations out of nineteen,
   * and none of the five that delete rows on CASCADE. Reading
   * information_schema costs one extra query on an action taken a few times a
   * year, and it cannot fall behind the database it is asking.
   *
   * Returns [] when nothing points at the card — the only case in which
   * destroying it is what the caller thinks it is.
   */
  private async whatHoldsPublisher(
    id: string,
  ): Promise<{ table: string; count: number }[]> {
    const mgr = this.publishersRepo.manager;
    const fks: { table_name: string; column_name: string }[] = await mgr.query(
      `SELECT DISTINCT tc.table_name, kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.constraint_schema = kcu.constraint_schema
         JOIN information_schema.constraint_column_usage ccu
           ON tc.constraint_name = ccu.constraint_name
          AND tc.constraint_schema = ccu.constraint_schema
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND ccu.table_name = 'publishers'`,
    );

    const held: { table: string; count: number }[] = [];
    for (const fk of fks) {
      // Table and column names come from information_schema, never from a
      // request; quoted all the same.
      const selfRef = fk.table_name === 'publishers' ? ' AND "id" <> $1' : '';
      // A deleted period or meeting, kept 30 days only for «Отменить», does
      // not hold the card (30 November 2026): the purge takes it along
      // (CASCADE) or lets go of its conductor (SET NULL), as before, when
      // the row was erased at once.
      const live = KEPT_FOR_UNDO.has(fk.table_name)
        ? ' AND "deleted_at" IS NULL'
        : '';
      const rows: { n: string }[] = await mgr.query(
        `SELECT COUNT(*)::text AS n FROM "${fk.table_name}" WHERE "${fk.column_name}" = $1${selfRef}${live}`,
        [id],
      );
      const n = Number(rows[0]?.n ?? '0');
      if (n > 0) held.push({ table: fk.table_name, count: n });
    }
    held.sort((a, b) => b.count - a.count || a.table.localeCompare(b.table));
    return held;
  }

  async purge(tenantId: string, id: string): Promise<{ deleted: true }> {
    await this.findOne(tenantId, id);
    const holders = await this.whatHoldsPublisher(id);
    if (holders.length > 0) {
      // Named, not merely refused: an elder facing «has history» cannot tell
      // what to clear, and a wall is how a strict rule turns into people
      // marking duplicates as departed instead.
      throw new BadRequestException(
        refusal(
          'PUBLISHER_HAS_HISTORY',
          'publisher_has_history: ' +
            holders.map((h) => `${h.table}=${h.count}`).join(', '),
        ),
      );
    }
    // The one action here that truly destroys something. It is refused while
    // any history points at the person, so what goes is a card with nothing
    // hanging off it — but the card itself was leaving no trace at all, and
    // «его никогда и не было» is a bad answer to «а куда делся брат N?».
    const gone = await this.publishersRepo.findOne({
      where: { id, congregationId: tenantId },
      withDeleted: true,
    });
    await this.publishersRepo.delete({ id, congregationId: tenantId });
    await this.auditLogService.logEvent({
      tenantId,
      entityType: 'publisher',
      entityId: id,
      action: 'DELETE',
      detail: {
        firstName: gone?.firstName ?? null,
        lastName: gone?.lastName ?? null,
        serviceGroupId: gone?.serviceGroupId ?? null,
        permanent: true,
      },
    });
    return { deleted: true };
  }

  async restore(
    tenantId: string,
    id: string,
    actorUserId?: string,
  ): Promise<Publisher> {
    const publisher = await this.findOne(tenantId, id);
    if (!publisher.deletedAt) {
      throw new BadRequestException(
        refusal('PUBLISHER_NOT_REMOVED', 'Publisher is not removed'),
      );
    }
    await this.publishersRepo.restore(id);
    publisher.restoredAt = new Date();
    publisher.isActive = true;
    publisher.deletedAt = null;
    await this.publishersRepo.save(publisher);
    await this.auditLogService.logEvent({
      tenantId,
      entityType: 'publisher',
      entityId: id,
      action: 'RESTORE',
      actorUserId: actorUserId ?? null,
      subjectId: publisher.userId ?? null,
    });
    await this.reopenClosedOnDeparture(tenantId, publisher.userId, actorUserId);
    return this.findOne(tenantId, id);
  }

  /**
   * A card brought back opens the sign-in its departure closed — the
   * departure's own work undone, nothing more (users audit, 6 December 2026).
   * Only within 30 days: a person back after a year is let in by somebody
   * deciding to, through «Дать доступ», not by a side effect. A sign-in an
   * administrator closed by hand carries no mark and stays closed.
   */
  private async reopenClosedOnDeparture(
    tenantId: string,
    userId: string | null,
    actorUserId?: string,
  ): Promise<void> {
    if (!userId) return;
    const repo = this.publishersRepo.manager.getRepository(User);
    const account = await repo.findOne({
      where: { id: userId, congregationId: tenantId },
    });
    const at = account?.closedOnDepartureAt?.getTime();
    if (!account || account.isActive || !at) return;
    if (Date.now() - at > REOPEN_AFTER_DEPARTURE_DAYS * 24 * 60 * 60 * 1000) {
      return;
    }
    await repo.update(account.id, {
      isActive: true,
      closedOnDepartureAt: null,
    });
    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'user',
      entityId: account.id,
      actorUserId: actorUserId ?? null,
      subjectId: account.id,
      before: { isActive: false },
      after: { isActive: true },
      fields: ['isActive'],
    });
    if (account.role === UserRole.ADMIN) {
      await this.usersService.tellAdminChange(
        tenantId,
        account.id,
        true,
        actorUserId,
      );
    }
  }

  /**
   * Russian-style "Фамилия Имя Отчество". Override per-locale later if needed.
   */
  private buildDisplayName(
    firstName: string,
    middleName: string | null,
    lastName: string,
  ): string {
    return [lastName, firstName, middleName].filter(Boolean).join(' ');
  }
}

/** How long a card brought back still opens the sign-in its departure closed. */
export const REOPEN_AFTER_DEPARTURE_DAYS = 30;

/**
 * The card's fields that the reports of a past year rest on — journaled with
 * their values when they change. Nothing about how to reach the person.
 */
const RECORD_FIELDS = [
  'appointment',
  'pioneerType',
  'pioneerSince',
  'pioneerMonthGoal',
  // Printed on the S-21; was wiped silently by every save of the card form
  // until 30 October 2026, with no trace of what it had been.
  'spiritualStatus',
  'baptismDate',
  'ministryStartDate',
  'memberSince',
  'serviceGroupId',
  'isDeaf',
  'isBlind',
  'isImprisoned',
  // R-75: a person's wish must not be undone without a trace.
  'homeOffMap',
] as const;

function recordFieldsOf(p: Publisher): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of RECORD_FIELDS) {
    const v = (p as unknown as Record<string, unknown>)[f];
    out[f] = v instanceof Date ? v.toISOString().slice(0, 10) : (v ?? null);
  }
  return out;
}

/**
 * The card's own monthly goal, as it may be stored: 90 for a special pioneer
 * or a missionary who has it; null otherwise — 100 is the usual and is not
 * written down, and no other kind carries one (Lionel, 30 October 2026).
 */
export function monthGoalFor(p: {
  pioneerType: PioneerType;
  pioneerMonthGoal?: number | null;
}): number | null {
  const own =
    p.pioneerType === PioneerType.SPECIAL ||
    p.pioneerType === PioneerType.MISSIONARY;
  return own && p.pioneerMonthGoal === 90 ? 90 : null;
}
