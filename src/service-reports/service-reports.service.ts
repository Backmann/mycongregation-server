import { readsEldersOnly } from '../publishers/publisher-privacy';
import { RestoreOptions, stopIfDryRun } from '../common/restore-dry-run';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { reportedMinistry } from '../common/reported-ministry';
import { todayIn } from '../common/congregation-clock';
import {
  cameBy,
  memberAtEndOf,
  owesReportFor,
} from '../common/members-of-period';
import {
  addMonthKey,
  computeServiceStatus,
  resolveReportingStartMonth,
} from '../common/service-status-rule';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Between,
  In,
  LessThan,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
import { ServiceReport } from '../entities/service-report.entity';
import { Publisher } from '../entities/publisher.entity';
import { ReportSnapshot } from '../entities/report-snapshot.entity';
import { addMonth, carryKey, keptSheetsOf, placeLate } from './late-carry';
import { ServiceGroup } from '../entities/service-group.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { ReportMonthClosure } from '../entities/report-month-closure.entity';
import { PioneerSpell } from '../entities/pioneer-spell.entity';
import {
  collectedReportMonth,
  lastClosedReportMonth,
  monthKey,
  REPORT_CLOSING_DAY,
  reportDeadlineDate,
} from '../common/report-month-window';
import { reportingPublisherWhere } from '../common/reporting-publishers';
import { CongregationClock } from '../common/congregation-clock.service';
import {
  reviewPioneerYear,
  PioneerYearReview,
  MID_YEAR_THROUGH_MONTH,
  pioneerReviewDefaults,
  PIONEER_YEAR_GOAL,
  PIONEER_MONTH_PACE,
} from './pioneer-year-review';
import {
  noQuotaDecisionIn,
  noQuotaEligibility,
} from '../pioneer-spells/pioneer-history';
import { AuditLogService } from '../audit-log/audit-log.service';
import {
  PublishersService,
  type RecomputeNotify,
} from '../publishers/publishers.service';
import { AuxiliaryPioneersService } from '../auxiliary-pioneers/auxiliary-pioneers.service';
import { PioneerType } from '../common/enums/pioneer-type.enum';
import {
  isActivePermanentPioneer,
  pioneerTypeInMonth,
} from '../common/pioneer-status';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { Gender } from '../common/enums/gender.enum';
import { SpiritualStatus } from '../common/enums/spiritual-status.enum';
import { PublisherStatus } from '../common/enums/publisher-status.enum';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { UserRole } from '../common/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { SubmitReportDto } from './dto/submit-report.dto';
import { UpdateReportDto } from './dto/update-report.dto';
import { refusal } from '../common/errors/refusal';

/**
 * The signed-in publisher's own standing for the month they should be
 * reporting now (the previous calendar month). `applicable` is false for
 * anyone who does not submit reports, in which case the other fields are
 * empty and the home screen shows nothing.
 */
/**
 * A regular pioneer's service year, as a card (28 October 2026).
 *
 * The SAME arithmetic as the elders' review — one rule, so the pioneer and
 * the brothers never see two different figures. For the pioneer himself only
 * the goal (600) is told; the minimum that lets him carry on (560) is the
 * elders' measure and is added only when an elder reads (Lionel, 28 October:
 * «порог 560 — только для старейшин, для пионера 600»).
 */
export interface PioneerYearCard {
  serviceYear: number;
  /**
   * The year's goal for HIS months: 50 for each month of the year he is a
   * regular pioneer (600 for the whole year, 400 from January). Null when
   * he serves without the norm (point 9), or his pioneering ended this year
   * — then the card shows his hours and no measure.
   */
  goal: number | null;
  /** Point 9: the elders' decision, when this year is free of the norm. */
  noQuota: string | null;
  /** The last month of his pioneering when it ended within this year. */
  endedIn: string | null;
  /** The first month of his pioneering when it began within this year. */
  startedIn: string | null;
  /** 50 — the monthly pace that adds up to the goal. */
  pace: number;
  hours: number;
  /** His months that are over and counted. */
  countedMonths: number;
  /** The twelve months, September first: state and hours. */
  months: { reportMonth: string; state: string; hours: number | null }[];
  /** The month whose reports are being handed in now, if any. */
  collectingMonth: string | null;
  /** Elders only. */
  elders?: {
    yearMinimum: number;
    expectedGoal: number | null;
    expectedMinimum: number | null;
    toGoal: number | null;
    toMinimum: number | null;
  };
}

/** Which form a month wants, and a hint for it (28 October 2026). */
export interface ReportFormVariant {
  reportMonth: string;
  /** Hours (a pioneer that month, or an auxiliary pioneer) or «did he share». */
  wantsHours: boolean;
  /** Hours because of an auxiliary month, not a permanent pioneer. */
  auxiliary: boolean;
  /** Studies in his latest report before this month — offered, never filled. */
  lastStudies: number | null;
  /** The month he reported them in. */
  lastStudiesMonth: string | null;
  /** A report for this month is already in. */
  submitted: boolean;
  /**
   * Filing for someone else: his «in our congregation since» (YYYY-MM) when
   * this month comes before it — the report would not count in the S-1, and
   * the screen asks how it really was (R-41). Null otherwise.
   */
  notYetMember?: string | null;
  /**
   * The same, for one who files for him but may not see his card's dates (a
   * group overseer or assistant): only that the report will not count.
   */
  notCounted?: boolean;
}

export interface MyReportStanding {
  applicable: boolean;
  reportMonth: string | null;
  submitted: boolean;
  reportId: string | null;
  /**
   * The LAST day this month can still be handed in or corrected, as
   * YYYY-MM-DD in the congregation's own timezone — the eve of its closing
   * day, because the month has settled by the time the closing day arrives.
   *
   * The screen needs it to say something useful — «осталось 12 дней», and near
   * the end the date itself. It is answered here rather than worked out in the
   * app on purpose: the deadline already has one authority on this side, and
   * a copy of it in the client is exactly how the 10th and the 20th came to
   * disagree in the first place.
   */
  closesOn: string | null;
  /** Days from today to `closesOn` inclusive; 0 on the last day itself. */
  daysLeft: number | null;
  /**
   * The secretary has closed the month (28 September). Only then is a report
   * refused — past `closesOn` a missing one is still taken (submitOwnReport
   * asks the same question), only a filed one can no longer be corrected.
   * The Reports screen used to judge «closed» by the date alone and said
   * «обратитесь к секретарю» while the Home screen, rightly, still said
   * «Сдать отчёт за август».
   */
  closed: boolean;
  /** What was handed in for `reportMonth`, when it was. */
  report?: {
    servedThisMonth: boolean | null;
    hoursReported: number | null;
    bibleStudies: number;
    submittedAt: string;
    /** He may still correct it himself. */
    canEdit: boolean;
  } | null;
  /** The form `reportMonth` wants, and the studies hint. */
  form?: ReportFormVariant | null;
  /** His service year, when he is a regular pioneer in it — goal only. */
  pioneerYear?: PioneerYearCard | null;
}

export interface GroupReportsResponse {
  reportMonth: string;
  scopeLabel: string;
  closed: boolean;
  /** The caller's own service group id (so the client can expand it). */
  myGroupId: string | null;
  publishers: GroupReportRow[];
}

export interface GroupReportRow {
  publisherId: string;
  displayName: string;
  groupId: string | null;
  groupName: string | null;
  isPioneer: boolean;
  /** Months in a row without a report, counting back from the selected month. */
  consecutiveMissing: number;
  report:
    | (ServiceReport & { canEdit: boolean; lastEditedByName: string | null })
    | null;
  /**
   * A report that was TAKEN BACK, and who took it.
   *
   * Softly removed rows drop out of an ordinary query without a word, so the
   * screen read a corrected mistake exactly like «не сдавал» — and those are
   * different facts. The mistake is shown where it was made, with a way to put
   * it back.
   */
  removedReport: {
    id: string;
    removedAt: string;
    removedByName: string | null;
  } | null;
  canManage: boolean;
}

export interface PublisherHistoryEntry {
  reportMonth: string;
  report:
    | (ServiceReport & { canEdit: boolean; lastEditedByName: string | null })
    | null;
  /** A report taken back, and who took it — see GroupReportRow. */
  removedReport: {
    id: string;
    removedAt: string;
    removedByName: string | null;
  } | null;
  /**
   * Which form THIS month wants: hours, or «did he share».
   *
   * The server already decides this when a report is filed — a permanent
   * pioneer as of that month, or an auxiliary spell covering it, means hours,
   * and anything else means the plain question. Filing the wrong shape is
   * refused. So a screen that lets a secretary walk a paper S-21 card down the
   * months has to be told, month by month, which field to draw; guessing from
   * today's card would put an hours box on February for a sister who became a
   * regular pioneer in March.
   */
  wantsHours: boolean;
}

export interface PublisherHistoryResponse {
  publisher: {
    id: string;
    displayName: string;
    /** Elders and admins only (31 October 2026); absent for anyone else. */
    status?: PublisherStatus | null;
    statusManuallyOverridden?: boolean;
    isPioneer: boolean;
    pioneerType: PioneerType;
    pioneerSince: string | null;
    /**
     * May the reader file a report FOR this person — his group's overseer, the
     * secretary, an admin.
     *
     * The history is where a gap is noticed, and until now noticing it was all
     * one could do here: closing it meant leaving for the group screen,
     * switching the month and finding the man again among eighty-eight names.
     */
    canManage: boolean;
  };
  /** The month this person's history begins at, or null when nothing says. */
  startsFrom: string | null;
  /**
   * May the reader mark a month as auxiliary-pioneer service while filling.
   *
   * Filling a card is open to a group overseer as well; appointing auxiliary
   * pioneers is not. Rather than let him meet a refusal at the end of a column
   * of typing, the mark is shown greyed with a word about who may set it.
   */
  canMarkAuxiliary: boolean;
  timeline: PublisherHistoryEntry[];
  /**
   * His service year as a regular pioneer, by the review's rule; the 560
   * figures only for an elder (or an admin, the secretary).
   */
  pioneerYear: PioneerYearCard | null;
}

/**
 * One pioneer-type line of the secretary's monthly summary.
 *
 * - `count`     — number of reports counted for this category in the month.
 *   For ordinary publishers (`PioneerType.NONE`) this counts only those who
 *   marked that they shared in the ministry (`servedThisMonth === true`).
 *   For every pioneer type it counts each submitted report.
 * - `hours`     — sum of reported hours; `null` for ordinary publishers, who
 *   no longer report hours.
 * - `bibleStudies` — sum of Bible studies across the counted reports.
 */
/**
 * The lines of the monthly summary.
 *
 * 'auxiliary' is not a PioneerType and never will be: auxiliary pioneering is
 * a PERIOD a publisher serves, not a property they carry, so it lives in the
 * auxiliary_pioneers table and has to be looked up per month. That is exactly
 * why the summary used to miss it — it built its lines by walking the
 * PioneerType enum, which cannot express "was an auxiliary pioneer in March".
 */
export type ServiceSummaryCategoryKey =
  | 'none'
  | 'auxiliary'
  | PioneerType.REGULAR
  | PioneerType.SPECIAL
  | PioneerType.MISSIONARY;

export interface ServiceReportSummaryCategory {
  /**
   * Kept under this name so an app build from before this change still renders
   * the four lines it knows; the new auxiliary line simply shows its raw key
   * until that client updates.
   */
  pioneerType: ServiceSummaryCategoryKey;
  count: number;
  hours: number | null;
  bibleStudies: number;
  /**
   * A line of the S-1 form. Special pioneers and missionaries are not: they
   * hand their reports to the branch themselves, and the congregation's
   * report leaves them out (instruction, point 14; the form as filed for
   * September 2026 has three blocks — publishers, auxiliary, regular). Their
   * lines stay on the screen, said to be not for the form: the secretary
   * still enters their reports on their S-21 cards.
   */
  onForm: boolean;
}

/** The S-1 form's own blocks, in its order. */
export const S1_FORM_LINES: readonly ServiceSummaryCategoryKey[] = [
  'none',
  'auxiliary',
  PioneerType.REGULAR,
];

/** A late report of an earlier month, counted on this month's sheet. */
export interface CarriedInReport {
  publisherId: string;
  name: string;
  /** The month the report is for, YYYY-MM-01. */
  reportMonth: string;
  category: ServiceSummaryCategoryKey;
}

/** A report of this month handed in after the month was sent. */
export interface LateOutReport {
  publisherId: string;
  name: string;
  /** When it was entered. */
  filedAt: string;
  /**
   * The month whose sheet takes it, YYYY-MM-01 — null when it went into no
   * sheet: handed in before the rule, after the next month was sent too.
   */
  carriedTo: string | null;
  /** True when that month is already kept with it. */
  carriedKept: boolean;
}

/**
 * Aggregated field-service figures for one month, for the secretary/admin.
 *
 * `categories` is always five fixed lines in reporting order (publishers,
 * auxiliary, regular, special, missionary). `totalActivePublishers` counts
 * everyone whose service status is active or irregular (i.e. not lapsed for
 * six months) — independent of whether they reported this month.
 * `totalInactivePublishers` is a separate count of those whose status is
 * inactive; it is never folded into the active total.
 */
export interface S21MonthRow {
  reportMonth: string;
  servedThisMonth: boolean | null;
  hoursReported: number | null;
  bibleStudies: number;
  notes: string | null;
  wasAuxiliaryPioneer: boolean;
}

/**
 * A line the S-21's «Примечания» should carry in a month (30 October 2026):
 * pioneering began or ended, or the elders' decision of point 9 was made or
 * taken back. Worded by the app in the reader's language.
 */
export interface S21Remark {
  /** YYYY-MM */
  month: string;
  kind: 'pioneerFrom' | 'pioneerUntil' | 'noQuota' | 'noQuotaEnded';
  pioneerType: PioneerType;
  /** The day, for the decisions. */
  date?: string;
}

export interface S21DataResponse {
  serviceYear: number;
  /** Notes the year's months carry besides the reports' own. */
  remarks: S21Remark[];
  /** Point 9: the decision that frees THIS year of the norm, if any. */
  noQuota: string | null;
  publisher: {
    id: string;
    firstName: string;
    lastName: string;
    displayName: string;
    gender: Gender;
    birthDate: string | null;
    baptismDate: string | null;
    spiritualStatus: SpiritualStatus;
    appointment: PublisherAppointment;
    pioneerType: PioneerType;
  };
  months: S21MonthRow[];
}

/** Where the collection of one month's reports stands, for the home card. */
export interface ReportCollection {
  /** The month being collected — the previous calendar month. */
  reportMonth: string;
  /** Whose reports are counted: the congregation, or the caller's groups. */
  scope: 'congregation' | 'group';
  expected: number;
  received: number;
  /** The day they are due, 'YYYY-MM-DD'. */
  deadline: string;
  pastDeadline: boolean;
  closed: boolean;
}

/**
 * The people behind an S-1, by card id: «active», «inactive», and who was
 * counted on each line («reported:none», «reported:auxiliary», …).
 */
export type SummaryMembers = Record<string, string[]>;

export interface ServiceReportSummary {
  reportMonth: string;
  categories: ServiceReportSummaryCategory[];
  totalActivePublishers: number;
  totalInactivePublishers: number;
  /**
   * Members the records cannot answer for at the end of this month — nothing
   * entered for them, or silent in every recorded month while the six months
   * asked about reach back before the records. Not in the inactive total;
   * named so the secretary can settle them from the paper cards.
   */
  inactiveUnknown?: { id: string; name: string }[];
  /** Late reports of earlier months that this month's sheet takes in. */
  carriedIn?: CarriedInReport[];
  /**
   * This month's reports handed in after it was sent — not on its sheet,
   * and where they go instead.
   */
  lateOut?: LateOutReport[];
  averages: {
    /** Average hours among pioneers who reported hours this month. */
    pioneerHours: number;
    /** Average bible studies among everyone who reported this month. */
    bibleStudies: number;
    /** Publishers who submitted a report, as a share of active publishers. */
    submittedPct: number;
    /** Active publishers as a share of all (active + inactive). */
    activePct: number;
  };
  closed: boolean;
}

/**
 * Closure state for a single reporting month.
 *
 * A month is "closed" once the secretary (or an admin) confirms it: edits are
 * then frozen for everyone except admins and the secretary, who may always
 * re-enter any month. `canManage` tells the client whether the caller may
 * toggle the closure.
 */
export interface ClosureStatus {
  reportMonth: string;
  closed: boolean;
  closedAt: string | null;
  canManage: boolean;
}

/**
 * Caller's report permissions, resolved once per request.
 *
 * - alwaysEdit  — admin or the secretary: may edit/submit any report in any
 *   month, regardless of the self-edit window.
 * - alwaysView  — admin, elder, or the secretary: may view every report in
 *   the congregation.
 * - myPublisherId — the caller's linked publisher (own-report checks).
 * - overseenGroupIds — service groups the caller oversees; lets the overseer
 *   submit/edit reports for those groups within the self-edit window.
 */
interface ReportPermissionContext {
  userId: string;
  alwaysEdit: boolean;
  alwaysView: boolean;
  myPublisherId: string | null;
  overseenGroupIds: string[];
  /**
   * The congregation's timezone, resolved once per request.
   *
   * It lives here rather than being fetched where it is used because the rule
   * that needs it — the self-edit window — is decided by a SYNCHRONOUS
   * function called from half a dozen places. Threading a promise through all
   * of them to read one column would have turned a small correction into a
   * rewrite of the permission path.
   */
  timezone: string;
}

/**
 * The last day a report month can still be handed in or corrected.
 *
 * The month settles ON its closing day, so the last day of use is the eve of
 * it — the 19th where the closing day is the 20th. Written once, from the same
 * constant the rest of the app reads.
 */
function lastDayToFile(reportMonth: string): string {
  const [y, m] = reportMonth.slice(0, 7).split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const day = REPORT_CLOSING_DAY - 1;
  return `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Whole days from one calendar date to another; negative once it is past. */
function daysBetween(fromISO: string, toISO: string): number {
  const a = Date.parse(`${fromISO}T00:00:00Z`);
  const b = Date.parse(`${toISO}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

@Injectable()
export class ServiceReportsService {
  private readonly logger = new Logger(ServiceReportsService.name);

  constructor(
    @InjectRepository(ServiceReport)
    private readonly reportsRepo: Repository<ServiceReport>,
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
    @InjectRepository(ServiceGroup)
    private readonly serviceGroupsRepo: Repository<ServiceGroup>,
    @InjectRepository(Responsibility)
    private readonly responsibilitiesRepo: Repository<Responsibility>,
    @InjectRepository(ReportMonthClosure)
    private readonly closuresRepo: Repository<ReportMonthClosure>,
    @InjectRepository(PioneerSpell)
    private readonly pioneerSpellsRepo: Repository<PioneerSpell>,
    private readonly clock: CongregationClock,
    private readonly auditLogService: AuditLogService,
    private readonly publishersService: PublishersService,
    private readonly auxiliaryPioneersService: AuxiliaryPioneersService,
  ) {}

  /**
   * Submit a monthly service report.
   *
   * Two modes (driven by `dto.publisherId`):
   * - Self-submission (default): the authenticated user's publisher.
   * - On-behalf submission: the report is for the publisher identified by
   *   `dto.publisherId`. Allowed for admins, the secretary, and the
   *   overseer of that publisher's service group. `submittedById` remains
   *   the caller's user id and `submittedOnBehalfOf` is set to true.
   *
   * Form variant (regular vs pioneer) is determined by the TARGET
   * publisher's pioneerType, not the caller's. One report per publisher
   * per month is still enforced by the UNIQUE constraint.
   */
  async submitOwnReport(
    tenantId: string,
    user: AuthenticatedUser,
    dto: SubmitReportDto,
  ): Promise<ServiceReport> {
    const { publisher, onBehalf } = await this.resolveSubmitTarget(
      tenantId,
      user,
      dto.publisherId,
    );
    // Students (appointment=STUDENT) are not reporting publishers — they never
    // submit a service report, not even on their behalf.
    if (publisher.appointment === PublisherAppointment.STUDENT) {
      throw new BadRequestException(
        refusal('REPORT_STUDENT', 'Students do not submit service reports'),
      );
    }
    const reportMonth = this.normalizeReportMonth(dto.reportMonth);
    await this.assertMonthIsReportable(tenantId, reportMonth);
    // A CLOSED month is closed for filing too.
    //
    // Only «has the month ended» was ever asked here, so a report could be
    // filed into a month whose figures had already gone to the branch — the
    // summary for it would quietly change afterwards and nothing would say so.
    // Closing a month means the numbers have settled; the two people who may
    // unsettle them are the two who may reopen it.
    const submitCtx = await this.buildPermissionContext(tenantId, user);
    if (
      !submitCtx.alwaysEdit &&
      (await this.isMonthClosed(tenantId, reportMonth))
    ) {
      throw new ForbiddenException(
        refusal(
          'REPORT_MONTH_CLOSED',
          'This month has been closed. Ask the secretary to reopen it.',
        ),
      );
    }
    // The hours form applies to actual pioneers AND to anyone serving as an
    // auxiliary pioneer in this report month (they report hours that month).
    let isAuxThisMonth =
      await this.auxiliaryPioneersService.isActiveAuxiliaryPioneer(
        tenantId,
        publisher.id,
        reportMonth,
      );

    // The paper card says he pioneered that April; the app has never heard of
    // it. Writing the spell here — in the same request as the hours — is what
    // keeps the two from parting company halfway.
    //
    // Already covered means nothing to do: a second row for a month a spell
    // already holds would say the same thing twice, and every reader answers
    // by membership, so it would change no figure and only litter the journal.
    let createdAuxSpellId: string | null = null;
    if (dto.auxiliaryPioneerThisMonth === true && !isAuxThisMonth) {
      // create() asks for the right to manage auxiliary pioneers and refuses
      // an unbaptized publisher — both are its rules, kept in its own house.
      const spell = await this.auxiliaryPioneersService.create(tenantId, user, {
        publisherId: publisher.id,
        startMonth: reportMonth,
        endMonth: reportMonth,
      });
      createdAuxSpellId = spell.id;
      isAuxThisMonth = true;
    }
    // Which form THIS month wants, asked of the spells.
    //
    // This is not a display: the server REFUSES the wrong shape. A sister who
    // pioneered until last year and stopped is shown an hours field by the
    // history screen — which already asks the spells — and would then be told
    // no when she saved the hours her paper card actually records. The half
    // that refuses has to ask what the half that offers asks.
    const isPioneer =
      pioneerTypeInMonth(
        await this.pioneerSpellsRepo.find({
          where: { congregationId: tenantId, publisherId: publisher.id },
        }),
        reportMonth,
      ) !== PioneerType.NONE || isAuxThisMonth;

    try {
      this.validateFormVariant(dto, isPioneer);
    } catch (err) {
      await this.undoAuxSpell(tenantId, user, createdAuxSpellId);
      throw err;
    }

    const report = this.reportsRepo.create({
      congregationId: tenantId,
      publisherId: publisher.id,
      reportMonth,
      servedThisMonth: isPioneer ? null : dto.servedThisMonth!,
      hoursReported: isPioneer ? dto.hoursReported! : null,
      bibleStudies: dto.bibleStudies,
      notes: dto.notes ?? null,
      submittedAt: new Date(),
      submittedById: user.id,
      submittedOnBehalfOf: onBehalf,
    });

    let saved: ServiceReport;
    try {
      saved = await this.reportsRepo.save(report);
    } catch (err: any) {
      // PostgreSQL unique_violation — one report per publisher per month.
      if (err?.code !== '23505') {
        await this.undoAuxSpell(tenantId, user, createdAuxSpellId);
        throw err;
      }

      // WHICH row is in the way. Answering «already submitted» and stopping
      // there is what left a publisher staring at a month his own list and the
      // group summary both showed as free: those two read the congregation's
      // rows, while the constraint knows nothing about congregations.
      const existing = await this.reportsRepo.findOne({
        where: { publisherId: publisher.id, reportMonth },
        withDeleted: true,
      });

      if (existing?.deletedAt) {
        // What the withdrawn row said, before this submission writes over it.
        // Without it the journal kept the withdrawal and nothing of what was
        // withdrawn, and the figures sent to the branch could no longer be
        // reconstructed: on 4 September a report taken back and filed again
        // left August's sheet with one row nobody could account for.
        const withdrawn = {
          servedThisMonth: existing.servedThisMonth,
          hoursReported: existing.hoursReported,
          bibleStudies: existing.bibleStudies,
          notes: existing.notes,
        };
        // A deleted report must not block the month for ever. The publisher is
        // filing it now; restore the row and let this submission stand.
        await this.reportsRepo.restore(existing.id);
        Object.assign(existing, {
          // The entity in hand still carries the deletion, and save() would
          // write it straight back over the restore — which is exactly what
          // happened the first time: the report was stored with the right
          // figures and stayed invisible to every screen, so the publisher saw
          // «принят» and then could not find it anywhere.
          deletedAt: null,
          servedThisMonth: report.servedThisMonth,
          hoursReported: report.hoursReported,
          bibleStudies: report.bibleStudies,
          notes: report.notes,
          submittedAt: report.submittedAt,
          submittedById: report.submittedById,
          submittedOnBehalfOf: report.submittedOnBehalfOf,
        });
        saved = await this.reportsRepo.save(existing);
        this.logger.warn(
          `report ${existing.id} for ${reportMonth} was deleted and has been ` +
            'restored by a new submission',
        );
        await this.auditLogService.logEvent({
          tenantId,
          entityType: 'service_report',
          entityId: saved.id,
          action: 'RESTORE',
          actorUserId: user.id,
          detail: { reportMonth },
        });
        await this.auditLogService.logUpdate({
          tenantId,
          entityType: 'service_report',
          entityId: saved.id,
          actorUserId: user.id,
          before: withdrawn,
          after: {
            servedThisMonth: saved.servedThisMonth,
            hoursReported: saved.hoursReported,
            bibleStudies: saved.bibleStudies,
            notes: saved.notes,
          },
          fields: ['servedThisMonth', 'hoursReported', 'bibleStudies', 'notes'],
        });
        await this.publishersService.recomputeStatus(tenantId, publisher.id);
        return saved;
      }

      if (existing) {
        await this.undoAuxSpell(tenantId, user, createdAuxSpellId);
        throw new ConflictException({
          code: 'REPORT_EXISTS',
          reportId: existing.id,
          reportMonth,
          message: `A report for ${reportMonth} has already been submitted.`,
        });
      }

      // The row is not in this congregation's reports at all, yet the unique
      // key rejects the insert. That is a fact worth writing down loudly: it
      // means a report row for this publisher carries another congregation's
      // id, which nothing in the app is supposed to be able to do.
      this.logger.error(
        `report month ${reportMonth} is taken for publisher ${publisher.id} ` +
          `(login card in ${tenantId}) but no such report is visible in this ` +
          'congregation — the row belongs to another congregation_id',
      );
      await this.undoAuxSpell(tenantId, user, createdAuxSpellId);
      throw new ConflictException({
        code: 'REPORT_EXISTS_ELSEWHERE',
        reportMonth,
        message:
          `A report for ${reportMonth} exists for this publisher but is not ` +
          'visible in this congregation.',
      });
    }
    // Recompute target publisher's status (no-op if manually overridden).
    await this.publishersService.recomputeStatus(tenantId, publisher.id);
    return saved;
  }

  /**
   * Take back a month of auxiliary service written a moment ago, because the
   * report it was written for did not go in.
   *
   * There is no transaction around the two writes: the spell belongs to
   * another service with its own journal, and threading a manager through both
   * would change code that has nothing to do with filling a card. What must
   * not happen is the half-state — a month of pioneer service with no report
   * in it, which the monthly figures for the branch would count as a pioneer
   * who handed nothing in. So the spell is undone by hand at each point where
   * the report is refused. The journal keeps both lines, the writing and the
   * taking back; that is the truth of what happened.
   *
   * A failure to undo must not replace the error the caller needs to see — it
   * is written to the log and swallowed.
   */
  private async undoAuxSpell(
    tenantId: string,
    user: AuthenticatedUser,
    spellId: string | null,
  ): Promise<void> {
    if (!spellId) return;
    try {
      await this.auxiliaryPioneersService.undoJustCreated(tenantId, spellId);
    } catch (err) {
      this.logger.error(
        `auxiliary-pioneer month ${spellId} was written for a report that was ` +
          `refused, and could not be taken back: ${String(err)}`,
      );
    }
  }

  /**
   * Resolve which publisher the report is for plus whether the submission
   * is on-behalf:
   * - No `dtoPublisherId`: caller's own publisher (self).
   * - `dtoPublisherId === caller's own publisher.id`: explicit self.
   * - `dtoPublisherId` of someone else: allowed only for admins, the
   *   secretary, or the overseer of the target's service group; otherwise
   *   ForbiddenException. Target must exist within the same congregation.
   */
  private async resolveSubmitTarget(
    tenantId: string,
    user: AuthenticatedUser,
    dtoPublisherId: string | undefined,
  ): Promise<{ publisher: Publisher; onBehalf: boolean }> {
    if (!dtoPublisherId) {
      const publisher = await this.resolveUserPublisher(tenantId, user.id);
      return { publisher, onBehalf: false };
    }

    const myPublisher = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId: user.id },
    });

    if (myPublisher && myPublisher.id === dtoPublisherId) {
      return { publisher: myPublisher, onBehalf: false };
    }

    const target = await this.publishersRepo.findOne({
      where: { id: dtoPublisherId, congregationId: tenantId },
    });
    if (!target) {
      throw new BadRequestException(
        refusal(
          'NO_SUCH_PUBLISHER',
          'Target publisher not found in this congregation.',
        ),
      );
    }

    // On-behalf permission: admin or secretary (any group), or the overseer
    // of the target publisher's service group.
    let allowed =
      user.role === UserRole.ADMIN ||
      (await this.holdsSecretary(tenantId, user.id));
    if (!allowed && myPublisher && target.serviceGroupId) {
      const overseen = await this.overseenGroupIds(tenantId, myPublisher.id);
      allowed = overseen.includes(target.serviceGroupId);
    }
    if (!allowed) {
      throw new ForbiddenException(
        refusal(
          'REPORT_ON_BEHALF_FORBIDDEN',
          'Only an admin, the secretary, or the publisher\u2019s service group ' +
            'overseer may submit a report on their behalf.',
        ),
      );
    }

    return { publisher: target, onBehalf: true };
  }

  /**
   * Return the authenticated user's own service report history,
   * most recent month first. Each report carries a computed `canEdit`
   * boolean indicating whether the current user may PATCH it now.
   * Optional ?year filter.
   */
  /**
   * The month (YYYY-MM) a publisher began reporting: ministry start for an
   * unbaptised publisher, baptism otherwise. Months before it are not owed.
   */
  /**
   * When this person's reporting life begins — the SHARED answer, so the
   * «missed N months» flag and the service status cannot disagree. They used
   * to: both had their own copy that chose by appointment, and both turned a
   * newly baptized brother into a stranger with no history.
   *
   * `firstReportMonth` is the earliest report we hold for him. It matters
   * because the app clears the ministry-start field when someone is marked
   * baptized, so for many cards it is the only surviving evidence that the
   * person was already reporting.
   */
  private reportingStartMonthOf(
    p: Publisher,
    firstReportMonth?: string | null,
  ): string | null {
    return resolveReportingStartMonth({
      ministryStartDate: p.ministryStartDate,
      baptismDate: p.baptismDate,
      firstReportMonth,
      memberSince: p.memberSince,
    });
  }

  /** Earliest report month per publisher, in one query. */
  private async firstReportMonths(
    tenantId: string,
    publisherIds: string[],
  ): Promise<Map<string, string>> {
    if (publisherIds.length === 0) return new Map();
    const rows = await this.reportsRepo.find({
      where: {
        congregationId: tenantId,
        publisherId: In(publisherIds),
      },
      select: { publisherId: true, reportMonth: true },
    });
    const out = new Map<string, string>();
    for (const r of rows) {
      const month = r.reportMonth.slice(0, 7);
      const seen = out.get(r.publisherId);
      if (!seen || month < seen) out.set(r.publisherId, month);
    }
    return out;
  }

  /**
   * Whether the signed-in publisher still owes a report for the previous
   * calendar month. Never the roster — the caller's own standing only.
   */
  async myReportStanding(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<MyReportStanding> {
    const none: MyReportStanding = {
      applicable: false,
      reportMonth: null,
      submitted: false,
      reportId: null,
      closesOn: null,
      daysLeft: null,
      closed: false,
    };

    const publisher = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId: user.id },
    });
    // No linked publisher — and a departed one is soft-deleted, so findOne
    // never returns it. Students do not report; an explicitly inactivated
    // publisher is not nagged.
    if (!publisher) return none;
    if (publisher.appointment === PublisherAppointment.STUDENT) return none;
    if (publisher.isActive === false) return none;

    const timezone = await this.clock.timezoneOf(tenantId);
    const today = todayIn(new Date(), timezone);
    // The month that ended, by the congregation's own calendar — the server's
    // clock put the 1st of the month a day late for anyone east of UTC.
    const reportMonth = (() => {
      const [y, m] = today.split('-').map(Number);
      const d = new Date(Date.UTC(y, m - 2, 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
    })();
    const firstMonths = await this.firstReportMonths(tenantId, [publisher.id]);
    const startMonth = this.reportingStartMonthOf(
      publisher,
      firstMonths.get(publisher.id) ?? null,
    );
    if (startMonth && reportMonth.slice(0, 7) < startMonth) return none;

    const report = await this.reportsRepo.findOne({
      where: {
        congregationId: tenantId,
        publisherId: publisher.id,
        reportMonth,
      },
    });

    const closesOn = lastDayToFile(reportMonth);
    const closed = await this.isMonthClosed(tenantId, reportMonth);
    let mine: MyReportStanding['report'] = null;
    if (report) {
      const ctx = await this.buildPermissionContext(tenantId, user);
      mine = {
        servedThisMonth: report.servedThisMonth,
        hoursReported: report.hoursReported,
        bibleStudies: report.bibleStudies,
        submittedAt: report.createdAt.toISOString(),
        canEdit: this.canEditWithCtx(
          report,
          ctx,
          publisher.serviceGroupId ?? null,
          closed,
        ),
      };
    }
    return {
      applicable: true,
      reportMonth,
      submitted: !!report,
      reportId: report?.id ?? null,
      closesOn,
      daysLeft: daysBetween(today, closesOn),
      closed,
      report: mine,
      form: await this.formVariantFor(tenantId, publisher.id, reportMonth),
      pioneerYear: await this.pioneerYearFor(tenantId, publisher, today, false),
    };
  }

  /**
   * Which form a month wants for a person — asked of his spells for THAT
   * month, exactly as `submitOwnReport` asks when it refuses the wrong shape
   * (28 October 2026: the form judged by today's card, so a sister who
   * stopped pioneering in September was offered «участвовал ли» for August
   * and then refused).
   */
  private async formVariantFor(
    tenantId: string,
    publisherId: string,
    reportMonth: string,
  ): Promise<ReportFormVariant> {
    const month = `${reportMonth.slice(0, 7)}-01`;
    const spells = await this.pioneerSpellsRepo.find({
      where: { congregationId: tenantId, publisherId },
    });
    const permanent = pioneerTypeInMonth(spells, month) !== PioneerType.NONE;
    const auxiliary =
      !permanent &&
      (await this.auxiliaryPioneersService.isActiveAuxiliaryPioneer(
        tenantId,
        publisherId,
        month,
      ));
    const [existing, previous] = await Promise.all([
      this.reportsRepo.findOne({
        where: { congregationId: tenantId, publisherId, reportMonth: month },
      }),
      this.reportsRepo.findOne({
        where: {
          congregationId: tenantId,
          publisherId,
          reportMonth: LessThan(month),
        },
        order: { reportMonth: 'DESC' },
      }),
    ]);
    return {
      reportMonth: month,
      wantsHours: permanent || auxiliary,
      auxiliary,
      lastStudies: previous ? previous.bibleStudies : null,
      lastStudiesMonth: previous ? previous.reportMonth.slice(0, 10) : null,
      submitted: !!existing,
    };
  }

  /** The form for a month, for whoever may file it (self or on behalf). */
  async reportForm(
    tenantId: string,
    user: AuthenticatedUser,
    reportMonth: string,
    publisherId?: string,
  ): Promise<ReportFormVariant> {
    const { publisher, onBehalf } = await this.resolveSubmitTarget(
      tenantId,
      user,
      publisherId,
    );
    const form = await this.formVariantFor(tenantId, publisher.id, reportMonth);
    // Only the one filing for him is told, and only he can set it right; a
    // publisher filing his own month has nothing to decide (R-41).
    const came = publisher.memberSince?.slice(0, 7) ?? null;
    const before = onBehalf && !!came && !cameBy(reportMonth)(publisher);
    // The month itself is as private as the card's dates: only for the
    // secretary and an administrator, who can also set it right.
    const mayRead =
      before &&
      (user.role === UserRole.ADMIN ||
        (await this.holdsSecretary(tenantId, user.id)));
    return {
      ...form,
      notYetMember: mayRead ? came : null,
      notCounted: before,
    };
  }

  /**
   * His service year as a regular pioneer — the review's own arithmetic for
   * one person. Null when he is not a regular pioneer in any month of it.
   */
  private async pioneerYearFor(
    tenantId: string,
    publisher: Publisher,
    today: string,
    forElders: boolean,
  ): Promise<PioneerYearCard | null> {
    const y = Number(today.slice(0, 4));
    const serviceYear = Number(today.slice(5, 7)) >= 9 ? y + 1 : y;
    const yearFrom = `${serviceYear - 1}-09-01`;
    const yearTo = `${serviceYear}-08-01`;
    const spells = (
      await this.pioneerSpellsRepo.find({
        where: {
          congregationId: tenantId,
          publisherId: publisher.id,
          pioneerType: PioneerType.REGULAR,
        },
      })
    ).filter(
      (sp) =>
        sp.startMonth.slice(0, 10) <= yearTo &&
        (!sp.endMonth || sp.endMonth.slice(0, 10) >= yearFrom),
    );
    if (spells.length === 0) return null;
    const reports = await this.reportsRepo.find({
      where: {
        congregationId: tenantId,
        publisherId: publisher.id,
        reportMonth: Between(yearFrom, yearTo),
      },
    });
    const review = reviewPioneerYear(serviceYear, today, [
      {
        publisherId: publisher.id,
        displayName: publisher.displayName,
        pioneerSince: publisher.pioneerSince,
        spans: spells.map((sp) => ({
          start: sp.startMonth.slice(0, 10),
          end: sp.endMonth ? sp.endMonth.slice(0, 10) : null,
        })),
        months: reports.map((r) => ({
          reportMonth: r.reportMonth.slice(0, 10),
          hours: r.hoursReported,
          bibleStudies: r.bibleStudies,
          note: r.notes,
        })),
      },
    ]);
    const row = review.rows[0];
    if (!row) return null;
    const free = noQuotaDecisionIn(spells, serviceYear);
    const hisMonths = row.months.filter((m) => m.state !== 'notPioneer').length;
    return {
      serviceYear,
      goal:
        free || row.endedIn
          ? null
          : hisMonths === 12
            ? PIONEER_YEAR_GOAL
            : PIONEER_MONTH_PACE * hisMonths,
      noQuota: free,
      endedIn: row.endedIn ? row.endedIn.slice(0, 7) : null,
      startedIn: row.startedMidYear
        ? (row.months
            .find((m) => m.state !== 'notPioneer')
            ?.reportMonth.slice(0, 7) ?? null)
        : null,
      pace: PIONEER_MONTH_PACE,
      hours: row.hours,
      countedMonths: row.countedMonths,
      months: row.months.map((m) => ({
        reportMonth: m.reportMonth,
        state: m.state,
        hours: m.hours,
      })),
      collectingMonth: review.collectingMonth,
      ...(forElders
        ? {
            elders: {
              yearMinimum: row.yearMinimum,
              expectedGoal: row.expectedGoal,
              expectedMinimum: row.expectedMinimum,
              toGoal: row.toGoal,
              toMinimum: row.toMinimum,
            },
          }
        : {}),
    };
  }

  /**
   * Take back a report that should not be there — softly.
   *
   * A group overseer ticks the wrong line, or enters a month for the wrong
   * brother, and until now NOBODY could undo it: the app has editing but no
   * removing, and the journal's undo covers a dozen kinds of record without
   * covering this one. So a mistaken row counted for ever — in who handed in,
   * in the service status, in the annual report.
   *
   * The row is not destroyed. It leaves the counts and keeps its place, so the
   * screen can say «запись убрана, кем и когда» where the mistake was made
   * rather than silently reading as «не сдавал» — those are different facts and
   * the person looking has to be able to tell them apart. The journal records
   * it, and it can be put back.
   *
   * Who may: exactly the circle that may edit — whoever handed it in and the
   * group's overseer while the month is still collecting, the secretary and an
   * admin until the month closes. One rule for both actions, because a person
   * who may rewrite a report to say nothing may as well take it back honestly.
   */
  async removeReport(
    tenantId: string,
    user: AuthenticatedUser,
    reportId: string,
  ): Promise<{ removed: true }> {
    const report = await this.findOne(tenantId, user, reportId);
    if (!report.canEdit) {
      throw new ForbiddenException(
        refusal(
          'REPORT_NOT_EDITABLE',
          'This report month has closed, or it is not yours to change. ' +
            'Contact the secretary.',
        ),
      );
    }

    await this.reportsRepo.softDelete(report.id);
    await this.auditLogService.logEvent({
      tenantId,
      entityType: 'service_report',
      entityId: report.id,
      action: 'DELETE',
      actorUserId: user.id,
      detail: {
        reportMonth: report.reportMonth,
        publisherId: report.publisherId,
        publisherName: (report as { publisherName?: string | null })
          .publisherName,
      },
    });
    await this.publishersService.recomputeStatus(tenantId, report.publisherId);
    return { removed: true };
  }

  /** Put back a report that was taken away by mistake. */
  async restoreReport(
    tenantId: string,
    user: AuthenticatedUser,
    reportId: string,
    opts?: RestoreOptions,
  ): Promise<{ restored: true }> {
    const report = await this.reportsRepo.findOne({
      where: { id: reportId, congregationId: tenantId },
      withDeleted: true,
    });
    if (!report) throw new NotFoundException('Service report not found.');
    if (!report.deletedAt) return { restored: true };

    const ctx = await this.buildPermissionContext(tenantId, user);
    const publisher = await this.publishersRepo.findOne({
      where: { id: report.publisherId },
    });
    this.setCanEdit(
      report,
      ctx,
      publisher?.serviceGroupId ?? null,
      await this.isMonthClosed(tenantId, report.reportMonth),
    );
    if (!(report as ServiceReport & { canEdit: boolean }).canEdit) {
      throw new ForbiddenException(
        refusal(
          'REPORT_NOT_EDITABLE',
          'This report month has closed, or it is not yours to change. ' +
            'Contact the secretary.',
        ),
      );
    }

    stopIfDryRun(opts);
    await this.reportsRepo.restore(report.id);
    await this.auditLogService.logEvent({
      tenantId,
      entityType: 'service_report',
      entityId: report.id,
      action: 'RESTORE',
      actorUserId: user.id,
      detail: { reportMonth: report.reportMonth },
    });
    await this.publishersService.recomputeStatus(tenantId, report.publisherId);
    return { restored: true };
  }

  async findMyReports(
    tenantId: string,
    user: AuthenticatedUser,
    year?: number,
  ): Promise<
    (ServiceReport & { canEdit: boolean; lastEditedByName: string | null })[]
  > {
    const publisher = await this.resolveUserPublisher(tenantId, user.id);
    const ctx = await this.buildPermissionContext(tenantId, user);

    const qb = this.reportsRepo
      .createQueryBuilder('report')
      .where('report.congregation_id = :tenantId', { tenantId })
      .andWhere('report.publisher_id = :publisherId', {
        publisherId: publisher.id,
      })
      .orderBy('report.report_month', 'DESC');

    if (year !== undefined) {
      qb.andWhere('EXTRACT(YEAR FROM report.report_month) = :year', { year });
    }

    const reports = await qb.getMany();
    const groupId = publisher.serviceGroupId ?? null;
    const closedMonths = await this.closedMonthsSet(
      tenantId,
      reports.map((r) => r.reportMonth),
    );
    reports.forEach((r) =>
      this.setCanEdit(
        r,
        ctx,
        groupId,
        closedMonths.has(r.reportMonth.slice(0, 10)),
      ),
    );
    await this.enrichEditorNames(reports);
    return reports as (ServiceReport & {
      canEdit: boolean;
      lastEditedByName: string | null;
    })[];
  }

  /**
   * Fetch a single service report by id, with a computed `canEdit`.
   * Read permission: own report, an admin/elder/secretary, or the overseer
   * of the report publisher's service group.
   */
  async findOne(
    tenantId: string,
    user: AuthenticatedUser,
    reportId: string,
  ): Promise<
    ServiceReport & { canEdit: boolean; lastEditedByName: string | null }
  > {
    const report = await this.reportsRepo.findOne({
      where: { id: reportId, congregationId: tenantId },
    });
    if (!report) {
      throw new NotFoundException('Service report not found.');
    }

    const ctx = await this.buildPermissionContext(tenantId, user);
    const publisher = await this.publishersRepo.findOne({
      where: { id: report.publisherId },
    });
    const groupId = publisher?.serviceGroupId ?? null;

    const isOwnReport = report.submittedById === user.id;
    const isOverseer =
      groupId !== null && ctx.overseenGroupIds.includes(groupId);
    if (!ctx.alwaysView && !isOwnReport && !isOverseer) {
      throw new ForbiddenException(
        refusal('REPORT_ONLY_OWN', 'You may only view your own reports.'),
      );
    }

    this.setCanEdit(
      report,
      ctx,
      groupId,
      await this.isMonthClosed(tenantId, report.reportMonth),
    );
    await this.enrichEditorNames([report]);
    // WHOSE report this is. Without it the edit form had nowhere to learn the
    // owner and showed the READER's own name and pioneer badge at the top of
    // somebody else's report — so opening Наталья's month looked exactly like
    // opening your own, and the hour rules it hinted at were hers only by
    // accident.
    return Object.assign(report, {
      publisherName: publisher?.displayName ?? null,
      publisherIsPioneer:
        !!publisher && publisher.pioneerType !== PioneerType.NONE,
    }) as ServiceReport & {
      canEdit: boolean;
      lastEditedByName: string | null;
      publisherName: string | null;
      publisherIsPioneer: boolean;
    };
  }

  /**
   * Update an existing service report.
   *
   * Permission rules:
   * - Admins and the secretary may edit any report at any time.
   * - The original submitter may correct his own report for as long as the
   *   month is still being collected — through the closing day of the month
   *   following `reportMonth`, in the congregation's own timezone.
   * - The overseer of the report publisher's service group may edit it for
   *   the same period.
   * - Everyone else (including elders) is denied — elders view only.
   *
   * `reportMonth`, `publisherId`, and submission metadata are immutable.
   * `lastEditedAt` and `lastEditedById` are stamped on success.
   * Form-variant rules (servedThisMonth vs hoursReported) are enforced.
   */
  async updateReport(
    tenantId: string,
    user: AuthenticatedUser,
    reportId: string,
    dto: UpdateReportDto,
  ): Promise<
    ServiceReport & { canEdit: boolean; lastEditedByName: string | null }
  > {
    const report = await this.reportsRepo.findOne({
      where: { id: reportId, congregationId: tenantId },
    });
    if (!report) {
      throw new NotFoundException('Service report not found.');
    }

    const ctx = await this.buildPermissionContext(tenantId, user);
    const publisher = await this.publishersRepo.findOne({
      where: { id: report.publisherId },
    });
    const groupId = publisher?.serviceGroupId ?? null;

    const isClosed = await this.isMonthClosed(tenantId, report.reportMonth);
    if (!this.canEditWithCtx(report, ctx, groupId, isClosed)) {
      if (isClosed && !ctx.alwaysEdit) {
        throw new ForbiddenException(
          refusal(
            'REPORT_MONTH_CLOSED',
            'This month has been closed by the secretary. Only the secretary ' +
              'or an admin can make further changes.',
          ),
        );
      }
      const isOwnReport = report.submittedById === user.id;
      if (isOwnReport) {
        throw new ForbiddenException(
          refusal(
            'REPORT_COLLECTION_OVER',
            'This report month has closed. A report can be corrected while its ' +
              'month is still being collected, by the congregation clock. ' +
              'Contact the secretary to request changes.',
          ),
        );
      }
      throw new ForbiddenException(
        refusal(
          'REPORT_NOT_EDITABLE',
          'You are not allowed to edit this report. Contact the secretary or ' +
            'an admin.',
        ),
      );
    }

    if (!publisher) {
      // Defensive — FK guarantees existence.
      throw new BadRequestException(
        refusal('NO_SUCH_PUBLISHER', 'Publisher record not found.'),
      );
    }
    // The hours form also applies to an auxiliary pioneer for the month this
    // report belongs to — so editing their report keeps the hours variant.
    const isAuxThisMonth =
      await this.auxiliaryPioneersService.isActiveAuxiliaryPioneer(
        tenantId,
        publisher.id,
        report.reportMonth,
      );
    // Same question as when it was filed — see the note there.
    const isPioneer =
      pioneerTypeInMonth(
        await this.pioneerSpellsRepo.find({
          where: { congregationId: tenantId, publisherId: publisher.id },
        }),
        report.reportMonth,
      ) !== PioneerType.NONE || isAuxThisMonth;

    this.validateUpdateFormVariant(dto, isPioneer);

    const before = {
      servedThisMonth: report.servedThisMonth,
      hoursReported: report.hoursReported,
      bibleStudies: report.bibleStudies,
      notes: report.notes,
    };

    if (dto.servedThisMonth !== undefined) {
      report.servedThisMonth = dto.servedThisMonth;
    }
    if (dto.hoursReported !== undefined) {
      report.hoursReported = dto.hoursReported;
    }
    // The form changed under the report (29 October 2026): a month became
    // auxiliary after it came in as «participated», and he now gives hours —
    // the hours take the place of the yes/no, not sit beside it. And the
    // other way, should a month stop being one of pioneering.
    if (isPioneer && dto.hoursReported !== undefined) {
      report.servedThisMonth = null;
    }
    if (!isPioneer && dto.servedThisMonth !== undefined) {
      report.hoursReported = null;
    }
    if (dto.bibleStudies !== undefined) {
      report.bibleStudies = dto.bibleStudies;
    }
    if (dto.notes !== undefined) {
      report.notes = dto.notes;
    }

    report.lastEditedAt = new Date();
    report.lastEditedById = user.id;

    const saved = await this.reportsRepo.save(report);
    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'service_report',
      entityId: saved.id,
      actorUserId: user.id,
      before,
      after: {
        servedThisMonth: saved.servedThisMonth,
        hoursReported: saved.hoursReported,
        bibleStudies: saved.bibleStudies,
        notes: saved.notes,
      },
      fields: ['servedThisMonth', 'hoursReported', 'bibleStudies', 'notes'],
    });
    // Recompute target publisher's status (no-op if manually overridden).
    await this.publishersService.recomputeStatus(tenantId, report.publisherId);
    this.setCanEdit(saved, ctx, groupId, isClosed);
    await this.enrichEditorNames([saved]);
    return saved as ServiceReport & {
      canEdit: boolean;
      lastEditedByName: string | null;
    };
  }

  /**
   * WHO took each of these reports back.
   *
   * The deletion column keeps only the moment, and the name lives in the
   * journal, where taking a report back is already written down. Asked from
   * there rather than stored a second time on the report: two homes for one
   * fact is the shape of every drift this project has had to unpick.
   */
  private async whoRemoved(
    tenantId: string,
    reportIds: string[],
  ): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (reportIds.length === 0) return out;
    const entries = await this.auditLogService.findActorsFor({
      tenantId,
      entityType: 'service_report',
      entityIds: reportIds,
      action: 'DELETE',
    });
    for (const e of entries) {
      // Newest first from the query, so the first one seen is the one that
      // took this row away.
      if (!out.has(e.entityId)) out.set(e.entityId, e.actorName);
    }
    return out;
  }

  /**
   * Group-level pastoral view: for one month, lists every publisher in
   * the caller's scope and their report (if submitted) or `null`.
   *
   * Scope rules:
   * - Admin, elder, or secretary → all publishers in the congregation.
   * - Publisher who oversees one or more service groups → publishers in
   *   those groups.
   * - Otherwise → ForbiddenException.
   *
   * Each report includes `canEdit` and `lastEditedByName` (same as
   * other endpoints).
   */
  async findGroupReports(
    tenantId: string,
    user: AuthenticatedUser,
    reportMonthInput: string,
  ): Promise<GroupReportsResponse> {
    const normalizedMonth = this.normalizeReportMonth(reportMonthInput);
    const ctx = await this.buildPermissionContext(tenantId, user);

    // The caller's own service group, so the client can expand it by default.
    const myPublisher = ctx.myPublisherId
      ? await this.publishersRepo.findOne({
          where: { id: ctx.myPublisherId, congregationId: tenantId },
        })
      : null;
    const myGroupId = myPublisher?.serviceGroupId ?? null;

    let publisherScope: Publisher[];
    let scopeLabel: string;

    if (ctx.alwaysView) {
      publisherScope = await this.publishersRepo.find({
        where: {
          congregationId: tenantId,
          appointment: Not(PublisherAppointment.STUDENT),
        },
        order: { lastName: 'ASC', firstName: 'ASC' },
        withDeleted: true,
      });
      scopeLabel = 'Congregation';
    } else {
      // Caller must be the overseer of at least one service group.
      if (ctx.myPublisherId === null || ctx.overseenGroupIds.length === 0) {
        throw new ForbiddenException(
          refusal(
            'REPORT_GROUP_FORBIDDEN',
            'You are not authorized to view group reports. Group reports are ' +
              'visible to elders, admins, the secretary, and service group ' +
              'overseers.',
          ),
        );
      }

      const overseerGroups = await this.serviceGroupsRepo.find({
        where: {
          congregationId: tenantId,
          id: In(ctx.overseenGroupIds),
        },
      });
      publisherScope = await this.publishersRepo.find({
        where: {
          congregationId: tenantId,
          serviceGroupId: In(ctx.overseenGroupIds),
          appointment: Not(PublisherAppointment.STUDENT),
        },
        order: { lastName: 'ASC', firstName: 'ASC' },
        withDeleted: true,
      });
      scopeLabel = overseerGroups.map((g) => g.name).join(', ');
    }

    // The group as it stood when the month ended. A brother who served all of
    // August and moved away on 1 September is still on August's list, with
    // his report; reading only today's roll took him and it off the page —
    // the same mistake the annual report made with the whole year.
    const wasMember = memberAtEndOf(normalizedMonth);
    publisherScope = publisherScope.filter(wasMember);

    const groupByPubId = new Map(
      publisherScope.map((p) => [p.id, p.serviceGroupId ?? null]),
    );

    const publisherIds = publisherScope.map((p) => p.id);
    const reports =
      publisherIds.length === 0
        ? []
        : await this.reportsRepo.find({
            where: {
              congregationId: tenantId,
              publisherId: In(publisherIds),
              reportMonth: normalizedMonth,
            },
            // Taken-back rows are wanted here — see `removedReport`. They are
            // separated out below and never counted as handed in.
            withDeleted: true,
          });

    const removedRows = reports.filter((r) => !!r.deletedAt);
    const liveReports = reports.filter((r) => !r.deletedAt);
    const removedByPubId = new Map(removedRows.map((r) => [r.publisherId, r]));
    const removedByName = await this.whoRemoved(
      tenantId,
      removedRows.map((r) => r.id),
    );

    // One query for the whole congregation, not one per row.
    const groupSpells = await this.pioneerSpellsRepo.find({
      where: { congregationId: tenantId },
    });
    const groupSpellsByPubId = new Map<string, PioneerSpell[]>();
    for (const sp of groupSpells) {
      const list = groupSpellsByPubId.get(sp.publisherId) ?? [];
      list.push(sp);
      groupSpellsByPubId.set(sp.publisherId, list);
    }

    const isClosed = await this.isMonthClosed(tenantId, normalizedMonth);
    liveReports.forEach((r) =>
      this.setCanEdit(
        r,
        ctx,
        groupByPubId.get(r.publisherId) ?? null,
        isClosed,
      ),
    );
    await this.enrichEditorNames(liveReports);

    const reportByPubId = new Map(liveReports.map((r) => [r.publisherId, r]));

    // Consecutive months without a report, counting backwards from the selected
    // month, per publisher — for the "missed N months" flag. Look back up to 12
    // months in one query.
    const lookbackStart = new Date(normalizedMonth + 'T00:00:00Z');
    lookbackStart.setUTCMonth(lookbackStart.getUTCMonth() - 12);
    const lookbackStr = `${lookbackStart.getUTCFullYear()}-${String(
      lookbackStart.getUTCMonth() + 1,
    ).padStart(2, '0')}-01`;
    const historyRows =
      publisherIds.length === 0
        ? []
        : await this.reportsRepo.find({
            where: {
              congregationId: tenantId,
              publisherId: In(publisherIds),
              reportMonth: MoreThanOrEqual(lookbackStr),
            },
            select: { publisherId: true, reportMonth: true },
          });
    const reportedMonths = new Map<string, Set<string>>();
    for (const r of historyRows) {
      let set = reportedMonths.get(r.publisherId);
      if (!set) {
        set = new Set();
        reportedMonths.set(r.publisherId, set);
      }
      set.add(r.reportMonth.slice(0, 7));
    }
    // Reporting start month per publisher (ministry start / baptism): months
    // before it are not counted as missed — a newcomer isn't penalised for
    // months before they began reporting.
    const firstMonths = await this.firstReportMonths(tenantId, publisherIds);
    const startByPubId = new Map<string, string | null>(
      publisherScope.map((p) => [
        p.id,
        this.reportingStartMonthOf(p, firstMonths.get(p.id) ?? null),
      ]),
    );

    const lastClosedKey = monthKey(
      lastClosedReportMonth(new Date(), await this.clock.timezoneOf(tenantId)),
    ).slice(0, 7);
    // Counting starts at the last CLOSED month, never at the one still being
    // collected.
    //
    // It used to start at whichever month was on screen, so on 4 September
    // thirty of eighty-eight publishers were «пропустившими месяц» — August was
    // open until the 19th and they had simply not filed yet. A flag that calls
    // a third of the congregation delinquent for being early in the month is
    // worse than no flag: the overseer learns to ignore it.
    const countFrom =
      normalizedMonth.slice(0, 7) > lastClosedKey
        ? `${lastClosedKey}-01`
        : normalizedMonth;

    const consecutiveMissingFor = (publisherId: string): number => {
      const set = reportedMonths.get(publisherId) ?? new Set();
      const start = startByPubId.get(publisherId) ?? null;
      let count = 0;
      const cursor = new Date(countFrom + 'T00:00:00Z');
      for (let i = 0; i < 12; i++) {
        const ym = `${cursor.getUTCFullYear()}-${String(
          cursor.getUTCMonth() + 1,
        ).padStart(2, '0')}`;
        if (set.has(ym)) break;
        // Stop counting once we reach a month before the publisher's start.
        if (start && ym < start) break;
        count++;
        cursor.setUTCMonth(cursor.getUTCMonth() - 1);
      }
      return count;
    };

    // Resolve group names so the client can render sections by service group.
    const allGroups = await this.serviceGroupsRepo.find({
      where: { congregationId: tenantId },
    });
    const groupNameById = new Map(allGroups.map((g) => [g.id, g.name]));

    // Publishers serving as auxiliary pioneers this month also use the hours
    // form, so they must be flagged as pioneers for this month's report.
    const auxThisMonth =
      await this.auxiliaryPioneersService.activePublisherIdsForMonth(
        tenantId,
        normalizedMonth,
      );

    return {
      reportMonth: normalizedMonth,
      scopeLabel,
      closed: isClosed,
      myGroupId,
      publishers: publisherScope.map((p) => ({
        publisherId: p.id,
        displayName: p.displayName,
        groupId: p.serviceGroupId ?? null,
        groupName: p.serviceGroupId
          ? (groupNameById.get(p.serviceGroupId) ?? null)
          : null,
        // Asked of the spells — the last reader that still asked the card.
        //
        // It decides which form the row offers, so on a month when somebody
        // had already stopped pioneering it would offer «участвовал ли» while
        // the server, which now asks the spells, expects hours.
        isPioneer:
          pioneerTypeInMonth(
            groupSpellsByPubId.get(p.id) ?? [],
            normalizedMonth,
          ) !== PioneerType.NONE || auxThisMonth.has(p.id),
        consecutiveMissing: consecutiveMissingFor(p.id),
        report:
          (reportByPubId.get(p.id) as
            | (ServiceReport & {
                canEdit: boolean;
                lastEditedByName: string | null;
              })
            | undefined) ?? null,
        removedReport: (() => {
          const r = removedByPubId.get(p.id);
          if (!r?.deletedAt) return null;
          return {
            id: r.id,
            removedAt: r.deletedAt.toISOString(),
            removedByName: removedByName.get(r.id) ?? null,
          };
        })(),
        canManage:
          (ctx.alwaysEdit ||
            ctx.overseenGroupIds.includes(groupByPubId.get(p.id) ?? '')) &&
          (!isClosed || ctx.alwaysEdit),
      })),
    };
  }

  /**
   * Per-publisher history view — returns the last N months as a dense
   * timeline (null entries for months with no report). Admin/elder/secretary
   * may view any publisher; the overseer of the publisher's group may view
   * their members; regular publishers may only view their own record.
   */
  async findHistoryForPublisher(
    tenantId: string,
    user: AuthenticatedUser,
    publisherId: string,
    months: number,
  ): Promise<PublisherHistoryResponse> {
    // Departed cards too: a brother who moved away keeps his history, and the
    // elders may need to read it — for a letter of introduction, or to answer
    // for a year he served here. Refusing it as «not found» lost it entirely.
    const publisher = await this.publishersRepo.findOne({
      where: { id: publisherId, congregationId: tenantId },
      withDeleted: true,
    });
    if (!publisher) {
      throw new NotFoundException('Publisher not found.');
    }

    const ctx = await this.buildPermissionContext(tenantId, user);
    const groupId = publisher.serviceGroupId ?? null;
    const isOwner = publisher.userId === user.id;
    const isOverseer =
      groupId !== null && ctx.overseenGroupIds.includes(groupId);
    if (!ctx.alwaysView && !isOwner && !isOverseer) {
      throw new ForbiddenException(
        refusal(
          'REPORT_ONLY_OWN',
          'You may only view your own report history.',
        ),
      );
    }

    const now = new Date();
    const windowStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1),
    );
    const windowStartStr = `${windowStart.getUTCFullYear()}-${String(
      windowStart.getUTCMonth() + 1,
    ).padStart(2, '0')}-01`;

    const allRows = await this.reportsRepo.find({
      where: {
        publisherId,
        congregationId: tenantId,
        reportMonth: MoreThanOrEqual(windowStartStr),
      },
      order: { reportMonth: 'DESC' },
      // The history is exactly where somebody goes looking for «why is this
      // month empty» — so a month whose report was taken back must not read
      // like a month never handed in.
      withDeleted: true,
    });
    const reports = allRows.filter((r) => !r.deletedAt);
    const removedRows = allRows.filter((r) => !!r.deletedAt);
    const removedByMonth = new Map(
      removedRows.map((r) => [String(r.reportMonth).slice(0, 7), r]),
    );
    const removedNames = await this.whoRemoved(
      tenantId,
      removedRows.map((r) => r.id),
    );

    await this.enrichEditorNames(reports);

    type EnrichedReport = ServiceReport & {
      canEdit: boolean;
      lastEditedByName: string | null;
    };

    const closedMonths = await this.closedMonthsSet(
      tenantId,
      reports.map((r) => r.reportMonth),
    );
    for (const r of reports) {
      this.setCanEdit(
        r,
        ctx,
        groupId,
        closedMonths.has(r.reportMonth.slice(0, 10)),
      );
    }

    // Nothing before this person began.
    //
    // The screen drew two years of months whatever the man's history, so
    // publishers who joined last autumn had a year of «отчёта нет» stretching
    // behind them — for months nobody ever asked them about. An empty month is
    // a question; a month before he was a publisher is not one.
    const firstMonthEver = reports.reduce<string | null>(
      (earliest, r) =>
        earliest === null || r.reportMonth.slice(0, 7) < earliest
          ? r.reportMonth.slice(0, 7)
          : earliest,
      null,
    );
    // Where this person's own history begins — the screen hides months before
    // it, but only when READING.
    //
    // Trimming here as well was a mistake I predicted and made anyway: the
    // months a secretary comes to fill in are exactly the ones BEFORE the
    // first report in the app, and cutting them left a closed circle — the
    // months were invisible precisely because they were empty. The floor is
    // reported instead, and the screen opens the full window while filling.
    const historyFloor = this.reportingStartMonthOf(publisher, firstMonthEver);

    // Every month this person served as an auxiliary pioneer, in one go: the
    // per-month check reads all his spells anyway, so asking it twenty-four
    // times would be twenty-four identical queries.
    const auxMonths = await this.auxiliaryPioneersService.monthsServedBy(
      tenantId,
      publisherId,
    );

    // The history starts at the last ENDED month, never at today's.
    //
    // A report may only be filed for a month that has finished — the rule is
    // one function away, in assertMonthIsReportable. The timeline nonetheless
    // opened with the current month, so on a card where everything else was
    // already entered the ONLY row offered for filling was the one the server
    // would refuse. «Ничего не могу заполнить» was the screen telling the
    // truth about an offer it should never have made.
    const spells = await this.pioneerSpellsRepo.find({
      where: { congregationId: tenantId, publisherId },
    });

    const timeline: PublisherHistoryEntry[] = [];
    for (let i = 1; i <= months; i++) {
      const m = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1),
      );
      const mStr = `${m.getUTCFullYear()}-${String(
        m.getUTCMonth() + 1,
      ).padStart(2, '0')}-01`;
      const found = reports.find(
        (r) => String(r.reportMonth).slice(0, 7) === mStr.slice(0, 7),
      );

      const removed = removedByMonth.get(mStr.slice(0, 7));
      timeline.push({
        reportMonth: mStr,
        // Asked of the SPELLS, not the card.
        //
        // The card answers «what is he now», and for a history screen that is
        // the wrong question: a sister who pioneered 2019–2023 and stopped
        // reads as an ordinary publisher for every one of those months, so the
        // row offers «участвовал ли» and there is nowhere to write the hours
        // she actually reported. Spells know which months were which.
        wantsHours:
          pioneerTypeInMonth(spells, mStr) !== PioneerType.NONE ||
          auxMonths.has(mStr.slice(0, 7)),
        report: (found as EnrichedReport) ?? null,
        removedReport:
          removed && removed.deletedAt
            ? {
                id: removed.id,
                removedAt: removed.deletedAt.toISOString(),
                removedByName: removedNames.get(removed.id) ?? null,
              }
            : null,
      });
    }

    return {
      publisher: {
        id: publisher.id,
        displayName: publisher.displayName,
        // The service status is for elders and admins (31 October 2026) —
        // not for the publisher himself, not for his group overseer.
        ...(readsEldersOnly(user.role)
          ? {
              status: publisher.status,
              statusManuallyOverridden: publisher.statusManuallyOverridden,
            }
          : {}),
        isPioneer: isActivePermanentPioneer(
          publisher.pioneerType,
          publisher.pioneerSince,
        ),
        pioneerType: publisher.pioneerType,
        pioneerSince: publisher.pioneerSince,
        canManage:
          ctx.alwaysEdit ||
          ctx.overseenGroupIds.includes(publisher.serviceGroupId ?? ''),
      },
      /** First month this person is counted from; earlier ones read as blank. */
      startsFrom: historyFloor,
      /**
       * May THIS reader mark a month as auxiliary-pioneer service while
       * filling. Filling is open to a group overseer; marking is not, and the
       * screen shows him the mark greyed rather than letting him meet a refusal.
       */
      canMarkAuxiliary: await this.auxiliaryPioneersService.canManage(
        tenantId,
        user,
      ),
      timeline,
      pioneerYear: await this.pioneerYearFor(
        tenantId,
        publisher,
        todayIn(new Date(), await this.clock.timezoneOf(tenantId)),
        ctx.alwaysView,
      ),
    };
  }

  /**
   * Data for the S-21 publisher record card, guarded strictly for elders (the
   * secretary is an elder too) and admins — the card consolidates sensitive
   * fields (spiritual status, full service history) and must not be assembled
   * by anyone else. Returns the full publisher plus the 12 reports of the
   * requested service year (Sep of year-1 .. Aug of year).
   */
  async getS21Data(
    tenantId: string,
    user: AuthenticatedUser,
    publisherId: string,
    serviceYear: number,
  ): Promise<S21DataResponse> {
    const isAdmin = user.role === UserRole.ADMIN;
    const isElder = user.role === UserRole.ELDER;
    if (!isAdmin && !isElder) {
      throw new ForbiddenException(
        refusal(
          'NEEDS_ROLE',
          'The S-21 record card is available only to elders and administrators.',
          { roles: ['admin', 'elder'] },
        ),
      );
    }

    // Departed cards too — the record card of a year he served here does not
    // stop existing because he has since moved away.
    const publisher = await this.publishersRepo.findOne({
      where: { id: publisherId, congregationId: tenantId },
      withDeleted: true,
    });
    if (!publisher) {
      throw new NotFoundException('Publisher not found.');
    }
    // What he was IN THAT YEAR, where the year's report kept it: an elder
    // appointed in October is not an elder on the card for the year before.
    const sheet = await this.reportsRepo.manager
      .getRepository(ReportSnapshot)
      .findOne({
        where: {
          congregationId: tenantId,
          kind: 'annual',
          period: String(serviceYear - 1),
        },
        select: { id: true, appointments: true },
      });
    const appointmentThen = sheet?.appointments?.[publisher.id] as
      | PublisherAppointment
      | undefined;
    // Students don't submit service reports, so an S-21 card is meaningless.
    if (publisher.appointment === PublisherAppointment.STUDENT) {
      throw new BadRequestException(
        refusal(
          'S21_STUDENT',
          'The S-21 record card does not apply to students.',
        ),
      );
    }

    // Service year: Sep (year-1) .. Aug (year).
    const first = `${serviceYear - 1}-09-01`;
    const last = `${serviceYear}-08-01`;
    const reports = await this.reportsRepo.find({
      where: {
        publisherId,
        congregationId: tenantId,
        reportMonth: Between(first, last),
      },
      order: { reportMonth: 'ASC' },
    });

    // Which months this publisher served as an auxiliary pioneer (from real
    // service periods) — so the card marks them and shows their hours, even for
    // back-dated entries.
    const auxMonths =
      await this.auxiliaryPioneersService.auxiliaryMonthsForPublisher(
        tenantId,
        publisherId,
        `${serviceYear - 1}-09`,
        `${serviceYear}-08`,
      );

    // Seeing another person's record card is a granted privilege
    // (canViewPrivateData), and a privilege that leaves no trace cannot be
    // answered for. The card itself is not recorded — only that it was opened.
    await this.auditLogService.logEvent({
      tenantId,
      entityType: 'publisher',
      entityId: publisherId,
      action: 'VIEW',
      subjectId: publisher.userId ?? null,
      detail: { document: 'S-21', serviceYear },
    });

    // What he was IN THAT YEAR as a pioneer — from the spells, not the card
    // of today (30 October 2026): the card put «Общий пионер» on the years
    // before an appointment, and took it off the years of a man who has
    // since stopped.
    const yearSpells = (
      await this.pioneerSpellsRepo.find({
        where: { congregationId: tenantId, publisherId },
        order: { startMonth: 'ASC' },
      })
    ).filter(
      (sp) =>
        sp.startMonth.slice(0, 10) <= last &&
        (!sp.endMonth || sp.endMonth.slice(0, 10) >= first),
    );
    const kindThen =
      yearSpells.length > 0
        ? yearSpells[yearSpells.length - 1].pioneerType
        : PioneerType.NONE;
    const inYear = (iso: string) =>
      iso.slice(0, 7) >= first.slice(0, 7) &&
      iso.slice(0, 7) <= last.slice(0, 7);
    const remarks: S21Remark[] = [];
    for (const sp of yearSpells) {
      const start = sp.startMonth.slice(0, 7);
      if (inYear(start)) {
        remarks.push({
          month: start,
          kind: 'pioneerFrom',
          pioneerType: sp.pioneerType,
        });
      }
      if (sp.endMonth && inYear(sp.endMonth)) {
        remarks.push({
          month: sp.endMonth.slice(0, 7),
          kind: 'pioneerUntil',
          pioneerType: sp.pioneerType,
        });
      }
      for (const [day, kind] of [
        [sp.noQuotaDecidedOn, 'noQuota'],
        [sp.noQuotaEndedOn, 'noQuotaEnded'],
      ] as const) {
        if (day && inYear(String(day))) {
          remarks.push({
            month: String(day).slice(0, 7),
            kind,
            pioneerType: sp.pioneerType,
            date: String(day).slice(0, 10),
          });
        }
      }
    }
    remarks.sort((a, b) => a.month.localeCompare(b.month));

    const months: S21MonthRow[] = reports.map((r) => ({
      reportMonth: r.reportMonth,
      servedThisMonth: r.servedThisMonth,
      hoursReported: r.hoursReported,
      bibleStudies: r.bibleStudies,
      notes: r.notes,
      wasAuxiliaryPioneer: auxMonths.has(r.reportMonth.slice(0, 7)),
    }));

    return {
      serviceYear,
      publisher: {
        id: publisher.id,
        firstName: publisher.firstName,
        lastName: publisher.lastName,
        displayName: publisher.displayName,
        gender: publisher.gender,
        birthDate: publisher.birthDate,
        baptismDate: publisher.baptismDate,
        spiritualStatus: publisher.spiritualStatus,
        appointment: appointmentThen ?? publisher.appointment,
        pioneerType: kindThen,
      },
      months,
      remarks,
      noQuota: noQuotaDecisionIn(yearSpells, serviceYear),
    };
  }

  /**
   * Monthly field-service summary for the secretary and administrators.
   *
   * Returns five fixed category lines (publishers, auxiliary, regular,
   * special, missionary) with counts/hours/studies for the given month, plus
   * the congregation's total active-or-irregular publisher count. Restricted
   * to admins and the holder of the SECRETARY responsibility.
   */
  /**
   * Cards whose reports begin before «in our congregation since» (R-41) —
   * for the secretary's «Нужно сделать». Such a report is left out of the
   * S-1: either the month is wrong (a new publisher made «with us since
   * this month») or it is right (a transfer whose earlier months stay with
   * the old congregation). The secretary says which; «right» is kept until
   * the month changes.
   */
  async beforeMemberCards(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<
    {
      publisherId: string;
      name: string;
      memberSince: string;
      firstReportMonth: string;
    }[]
  > {
    await this.assertSecretaryOrAdmin(tenantId, user);
    const rows: {
      id: string;
      display_name: string;
      member_since: string;
      first_month: string;
    }[] = await this.publishersRepo.query(
      `SELECT p.id, p.display_name,
              to_char(p.member_since, 'YYYY-MM') AS member_since,
              to_char(MIN(r.report_month), 'YYYY-MM') AS first_month
         FROM publishers p
         JOIN service_reports r
           ON r.publisher_id = p.id
          AND r.congregation_id = p.congregation_id
          AND r.deleted_at IS NULL
          AND r.report_month < p.member_since
        WHERE p.congregation_id = $1
          AND p.deleted_at IS NULL
          AND p.is_active
          AND p.member_since IS NOT NULL
          AND p.member_since_checked_at IS NULL
        GROUP BY p.id, p.display_name, p.member_since
        ORDER BY p.display_name`,
      [tenantId],
    );
    return rows.map((r) => ({
      publisherId: r.id,
      name: r.display_name,
      memberSince: r.member_since,
      firstReportMonth: r.first_month,
    }));
  }

  /** «Всё верно» on such a card, or taken back (R-41). */
  async setMemberSinceChecked(
    tenantId: string,
    user: AuthenticatedUser,
    publisherId: string,
    checked: boolean,
  ): Promise<{ publisherId: string; checked: boolean }> {
    await this.assertSecretaryOrAdmin(tenantId, user);
    const card = await this.publishersRepo.findOne({
      where: { id: publisherId, congregationId: tenantId },
      select: { id: true, memberSince: true, memberSinceCheckedAt: true },
    });
    if (!card) {
      throw new NotFoundException(
        refusal('NO_SUCH_PUBLISHER', 'Publisher not found.'),
      );
    }
    if (checked && !card.memberSince) {
      throw new BadRequestException(
        refusal(
          'NO_MEMBER_SINCE',
          'The card has no «in our congregation since» to confirm.',
        ),
      );
    }
    const before = card.memberSinceCheckedAt ?? null;
    const at = checked ? new Date() : null;
    await this.publishersRepo.update(
      { id: publisherId, congregationId: tenantId },
      { memberSinceCheckedAt: at },
    );
    // The secretary's word that a filed report stays out of the S-1: who
    // said it and when is kept (independent check).
    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: publisherId,
      actorUserId: user.id,
      before: { memberSinceCheckedAt: before },
      after: { memberSinceCheckedAt: at },
      fields: ['memberSinceCheckedAt'],
    });
    return { publisherId, checked };
  }

  private async assertSecretaryOrAdmin(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    if (
      user.role === UserRole.ADMIN ||
      (await this.holdsSecretary(tenantId, user.id))
    )
      return;
    throw new ForbiddenException(
      refusal(
        'MEMBER_SINCE_CHECK_FORBIDDEN',
        'Only the secretary and an administrator check «in our congregation since».',
      ),
    );
  }

  /**
   * Where this month's collection of reports stands.
   *
   * This is the thing the publisher STATUS used to say and should never have
   * said. A missing report for the month being collected is not a fact about
   * the publisher — it is a line still to be gathered, and it belongs on the
   * secretary's desk, not on someone's record. The card built on this answers
   * «сдали 34 из 46», and the status keeps its own, slower question.
   *
   * Scope follows the caller: the whole congregation for an administrator or
   * the secretary, the overseen groups for a group overseer — the same two
   * audiences the reminder job already writes to.
   */
  async getReportCollection(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<ReportCollection> {
    const ctx = await this.buildPermissionContext(tenantId, user);
    const isOverseer = ctx.overseenGroupIds.length > 0;
    if (!ctx.alwaysEdit && !isOverseer) {
      throw new ForbiddenException(
        refusal(
          'REPORT_COLLECTION_FORBIDDEN',
          'Only administrators, the secretary and a group overseer may view report collection.',
        ),
      );
    }

    const timezone = ctx.timezone;
    const now = new Date(Date.now());
    const reportMonth = monthKey(collectedReportMonth(now, timezone));
    const lastClosed = monthKey(lastClosedReportMonth(now, timezone));

    // Those here for that month: a card «with us since December» is not
    // expected for November — the S-1 leaves it out too (R-41).
    const owes = owesReportFor(reportMonth);
    const publishers = (
      await this.publishersRepo.find({
        where: reportingPublisherWhere(tenantId),
        select: {
          id: true,
          serviceGroupId: true,
          memberSince: true,
          ministryStartDate: true,
          baptismDate: true,
        },
      })
    ).filter(owes);
    const inScope = ctx.alwaysEdit
      ? publishers
      : publishers.filter(
          (p) =>
            p.serviceGroupId !== null &&
            ctx.overseenGroupIds.includes(p.serviceGroupId),
        );

    const reports =
      inScope.length === 0
        ? []
        : await this.reportsRepo.find({
            where: {
              congregationId: tenantId,
              reportMonth,
              publisherId: In(inScope.map((p) => p.id)),
            },
            select: { publisherId: true },
          });
    const submitted = new Set(reports.map((r) => r.publisherId));

    return {
      reportMonth,
      scope: ctx.alwaysEdit ? 'congregation' : 'group',
      expected: inScope.length,
      received: inScope.filter((p) => submitted.has(p.id)).length,
      deadline: reportDeadlineDate(reportMonth),
      // A month is past its deadline exactly when it has closed — one piece
      // of arithmetic, asked twice, rather than two that can disagree.
      pastDeadline: reportMonth <= lastClosed,
      // The card goes quiet once the secretary closes the month (28
      // September: «сдали все 86 · можно закрыть» stood on Home a month after
      // it was closed, because this read `false`).
      closed: await this.isMonthClosed(tenantId, reportMonth),
    };
  }

  /**
   * Who was inactive when `reportMonth` ended, by the status rule — and who
   * the records cannot answer for.
   *
   * A month before the congregation's first report row is not a month of
   * silence; it is a month the app did not keep. Reading it as silence put
   * three departed brothers, whose reports were never typed in, into
   * «Неактивные» for September 2025 to April 2026 — 6 and 5 where the
   * congregation had 2. So counting never starts before the first record,
   * and two kinds of person are named rather than counted:
   *  - a member with no report at all up to this month: nothing was entered,
   *    which says nothing about whether he preached;
   *  - one who is silent in every recorded month while the six months the
   *    rule looks at reach back before the records — he may well have been
   *    inactive for years, but that is on paper, not here.
   */
  private async inactiveAtEndOf(
    tenantId: string,
    reportMonth: string,
    members: Publisher[],
    /** A late report of `month` that goes into a later sheet — not counted here. */
    heldBack: (
      publisherId: string,
      month: string,
      filedAt?: Date,
    ) => boolean = () => false,
  ): Promise<{ inactive: string[]; unknown: Publisher[] }> {
    if (members.length === 0) return { inactive: [], unknown: [] };
    const month = reportMonth.slice(0, 7);
    const earliest = await this.reportsRepo.findOne({
      where: { congregationId: tenantId },
      order: { reportMonth: 'ASC' },
      select: { id: true, reportMonth: true },
    });
    if (!earliest) return { inactive: [], unknown: [] };
    const firstCovered = String(earliest.reportMonth).slice(0, 7);
    const windowFloor = addMonthKey(month, -5);
    const windowCovered = windowFloor >= firstCovered;

    const rows = await this.reportsRepo.find({
      where: {
        congregationId: tenantId,
        publisherId: In(members.map((p) => p.id)),
        reportMonth: LessThanOrEqual(reportMonth),
      },
      select: {
        publisherId: true,
        reportMonth: true,
        servedThisMonth: true,
        hoursReported: true,
        createdAt: true,
      },
    });
    const shared = new Map<string, Set<string>>();
    const first = new Map<string, string>();
    for (const r of rows) {
      const m = String(r.reportMonth).slice(0, 7);
      const was = first.get(r.publisherId);
      if (
        heldBack(
          r.publisherId,
          m,
          r.createdAt ? new Date(r.createdAt) : undefined,
        )
      ) {
        continue;
      }
      if (!was || m < was) first.set(r.publisherId, m);
      if (!reportedMinistry(r)) continue;
      const set = shared.get(r.publisherId) ?? new Set<string>();
      set.add(m);
      shared.set(r.publisherId, set);
    }

    const inactive: string[] = [];
    const unknown: Publisher[] = [];
    for (const p of members) {
      const start = resolveReportingStartMonth({
        ministryStartDate: p.ministryStartDate,
        baptismDate: p.baptismDate,
        firstReportMonth: first.get(p.id) ?? null,
        memberSince: p.memberSince,
      });
      // Not begun yet: nothing to judge.
      if (start !== null && start > month) continue;
      // Nothing entered at all — not silence, a gap.
      if (!first.has(p.id)) {
        unknown.push(p);
        continue;
      }
      const preRecords = start === null || start < firstCovered;
      const participated = shared.get(p.id) ?? new Set<string>();
      const status = computeServiceStatus({
        participated,
        startMonth: preRecords ? firstCovered : start,
        lastClosedMonth: month,
        collectedMonth: month,
      });
      if (status === PublisherStatus.INACTIVE) {
        inactive.push(p.id);
        continue;
      }
      // Silent in every month we hold, and the six the rule asks about reach
      // back before we held any: the answer is on paper.
      if (preRecords && !windowCovered && participated.size === 0) {
        unknown.push(p);
      }
    }
    return { inactive, unknown };
  }

  async getSummary(
    tenantId: string,
    user: AuthenticatedUser,
    reportMonthInput: string,
  ): Promise<ServiceReportSummary> {
    const reportMonth = this.normalizeReportMonth(reportMonthInput);
    const ctx = await this.buildPermissionContext(tenantId, user);

    // Every elder READS the summary (Lionel, 30 September 2026: the inactive
    // «должны быть видны всем старейшинам»). alwaysView is exactly that
    // audience — admin, elder, secretary. Compiling it — closing the month,
    // keeping what was sent — stays with the secretary and has its own gates.
    if (!ctx.alwaysView) {
      throw new ForbiddenException(
        refusal(
          'REPORT_SUMMARY_FORBIDDEN',
          'Only elders, the secretary and administrators may view the service summary.',
        ),
      );
    }

    return (await this.computeSummary(tenantId, reportMonth)).summary;
  }

  /**
   * The S-1 figures for a month, worked out from the reports — and the people
   * behind each line, by card id, so that what was sent can be kept with them.
   * No permission check: the callers make it.
   */
  async computeSummary(
    tenantId: string,
    reportMonthInput: string,
    opts: {
      /**
       * Confirming a sheet the app froze: everything in by now belongs to the
       * month itself (see the late reports below).
       */
      absorbLate?: boolean;
    } = {},
  ): Promise<{ summary: ServiceReportSummary; members: SummaryMembers }> {
    const reportMonth = this.normalizeReportMonth(reportMonthInput);
    // Everyone who has ever held a card here, the departed included, so that a
    // month in the past is counted as it stood then — and then only those who
    // were still in the congregation when that month ended (see isMember).
    const everyone = await this.publishersRepo.find({
      where: { congregationId: tenantId },
      withDeleted: true,
    });
    const isMember = memberAtEndOf(reportMonth);
    const publishers = everyone.filter(isMember);
    const memberIds = new Set(publishers.map((p) => p.id));

    // Which publishers actually served as auxiliary pioneers in THIS month.
    // Their line was missing entirely before, so their studies were being
    // added to the publishers' line and their hours dropped on the floor.
    const auxIds =
      await this.auxiliaryPioneersService.activePublisherIdsForMonth(
        tenantId,
        reportMonth,
      );

    // Every spell in the congregation, grouped by publisher — one query for
    // the whole month rather than one per person.
    const allSpells = await this.pioneerSpellsRepo.find({
      where: { congregationId: tenantId },
    });
    const spellsByPubId = new Map<string, PioneerSpell[]>();
    for (const sp of allSpells) {
      const list = spellsByPubId.get(sp.publisherId) ?? [];
      list.push(sp);
      spellsByPubId.set(sp.publisherId, list);
    }

    /**
     * The category a publisher belongs to FOR THIS MONTH.
     *
     * Asked of the SPELLS, because the card cannot answer for a past month. It
     * says what somebody is TODAY, so a brother who stopped pioneering in March
     * was counted as an ordinary publisher in February too, and a man who
     * pioneered years ago is an ordinary publisher for every month of it. These
     * are the figures that go to the branch.
     *
     * The card was already half-right here: it deferred to
     * isActivePermanentPioneer, which at least refused to count an appointment
     * that had not started yet. Spells answer the whole question — including
     * every appointment that has ENDED, which two fields could not express.
     */
    const categoryOf = (
      pub: (typeof publishers)[number],
    ): ServiceSummaryCategoryKey => {
      const inMonth = pioneerTypeInMonth(
        spellsByPubId.get(pub.id) ?? [],
        reportMonth,
      );
      if (inMonth !== PioneerType.NONE) {
        return inMonth;
      }
      // A permanent appointment that has already started outranks an auxiliary
      // period; only below it does the period decide.
      if (auxIds.has(pub.id)) return 'auxiliary';
      return 'none';
    };

    const categoryByPubId = new Map<string, ServiceSummaryCategoryKey>(
      publishers.map((p) => [p.id, categoryOf(p)]),
    );

    const monthReports = await this.reportsRepo.find({
      where: { congregationId: tenantId, reportMonth },
    });

    // LATE REPORTS (instruction, point 14). The sheets already kept say whom
    // they counted; a report of a kept month whose person is not on it was
    // handed in after the month was sent, and goes into the next sheet
    // instead — see late-carry.ts. Confirming a sheet the app froze is the
    // secretary saying what really went: everything in by then belongs to
    // the month itself, so this month's own frozen sheet is set aside.
    const monthKey7 = reportMonth.slice(0, 7);
    const keptRows = await this.reportsRepo.manager
      .getRepository(ReportSnapshot)
      .find({
        where: { congregationId: tenantId, kind: 'monthly' },
        select: { id: true, period: true, members: true, createdAt: true },
      });
    const sheets = keptSheetsOf(keptRows ?? []);
    if (opts.absorbLate) sheets.delete(monthKey7);
    const nameOf = new Map(
      everyone.map((p) => [
        p.id,
        [p.lastName, p.firstName].filter(Boolean).join(' ').trim(),
      ]),
    );

    // Special pioneers and missionaries hand their reports to the branch
    // themselves; the congregation's sheet never carries them, so nothing of
    // theirs is ever «late» to it — a report stays in its own month.
    const direct = (category: ServiceSummaryCategoryKey) =>
      category === PioneerType.SPECIAL || category === PioneerType.MISSIONARY;

    /** Does this report count on a line of its category at all? */
    const counts = (
      report: ServiceReport,
      category: ServiceSummaryCategoryKey,
    ): boolean => category !== 'none' || reportedMinistry(report);

    const counted: {
      report: ServiceReport;
      category: ServiceSummaryCategoryKey;
    }[] = [];
    const lateOut: LateOutReport[] = [];
    for (const report of monthReports) {
      const category = categoryByPubId.get(report.publisherId);
      if (category === undefined) continue;
      const place = placeLate(
        report.publisherId,
        monthKey7,
        sheets,
        new Date(report.createdAt),
      );
      if (place.late && counts(report, category) && !direct(category)) {
        lateOut.push({
          publisherId: report.publisherId,
          name: nameOf.get(report.publisherId) ?? '',
          filedAt: new Date(report.createdAt).toISOString(),
          carriedTo: place.into ? `${place.into}-01` : null,
          carriedKept: place.kept,
        });
        continue;
      }
      counted.push({ report, category });
    }

    // Late reports of the twelve months before, that this sheet takes in.
    const carriedIn: CarriedInReport[] = [];
    // Nothing kept, nothing late: a congregation before its first sheet has
    // no late report to look for.
    const earlier =
      sheets.size === 0
        ? []
        : await this.reportsRepo.find({
            where: {
              congregationId: tenantId,
              reportMonth: Between(
                `${addMonth(monthKey7, -12)}-01`,
                `${addMonth(monthKey7, -1)}-01`,
              ),
            },
          });
    const auxByMonth = new Map<string, Set<string>>();
    for (const report of earlier) {
      const own = String(report.reportMonth).slice(0, 7);
      const place = placeLate(
        report.publisherId,
        own,
        sheets,
        new Date(report.createdAt),
      );
      if (!place.late || place.into !== monthKey7) continue;
      const card = everyone.find((p) => p.id === report.publisherId);
      if (!card || !memberAtEndOf(`${own}-01`)(card)) continue;
      if (!auxByMonth.has(own)) {
        auxByMonth.set(
          own,
          await this.auxiliaryPioneersService.activePublisherIdsForMonth(
            tenantId,
            `${own}-01`,
          ),
        );
      }
      // His category in the month the report is FOR: an auxiliary pioneer
      // of September stays one on the October sheet.
      const kind = pioneerTypeInMonth(
        spellsByPubId.get(card.id) ?? [],
        `${own}-01`,
      );
      const category: ServiceSummaryCategoryKey =
        kind !== PioneerType.NONE
          ? kind
          : auxByMonth.get(own)!.has(card.id)
            ? 'auxiliary'
            : 'none';
      if (!counts(report, category) || direct(category)) continue;
      counted.push({ report, category });
      carriedIn.push({
        publisherId: card.id,
        name: nameOf.get(card.id) ?? '',
        reportMonth: `${own}-01`,
        category,
      });
    }
    carriedIn.sort(
      (a, b) =>
        a.reportMonth.localeCompare(b.reportMonth) ||
        a.name.localeCompare(b.name, 'ru'),
    );
    // A late report belongs to a LATER sheet: on this one it moves no figure
    // at all — not a line, not «Все активные», not «Неактивные». Otherwise a
    // sent September would show «по отчётам сейчас: 4 (отправлено 3)» for a
    // report that went, as it should, into October.
    const heldBack = (
      publisherId: string,
      month: string,
      filedAt?: Date,
    ): boolean => {
      const place = placeLate(publisherId, month.slice(0, 7), sheets, filedAt);
      // Into a later sheet, or into none: either way not this one's.
      return place.late && (place.into === null || place.into > monthKey7);
    };

    const order: ServiceSummaryCategoryKey[] = [
      'none',
      'auxiliary',
      PioneerType.REGULAR,
      PioneerType.SPECIAL,
      PioneerType.MISSIONARY,
    ];
    const acc = new Map<
      ServiceSummaryCategoryKey,
      { count: number; hours: number; bibleStudies: number }
    >(order.map((t) => [t, { count: 0, hours: 0, bibleStudies: 0 }]));

    const reportersOf = new Map<ServiceSummaryCategoryKey, string[]>(
      order.map((t) => [t, []]),
    );
    const carriedKeys = new Set(
      carriedIn.map((c) => carryKey(c.publisherId, c.reportMonth)),
    );
    for (const { report, category } of counted) {
      const bucket = acc.get(category);
      if (!bucket) continue;
      // A carried report counts on the line, but its person is not one of
      // THIS month's reporters — the sheet names him under `carried`.
      const own = !carriedKeys.has(
        carryKey(report.publisherId, String(report.reportMonth)),
      );

      if (category === 'none') {
        // Ordinary publishers: count only those who shared in the ministry.
        // The SHARED definition, not a copy of it: an older row may carry
        // hours with the flag never set, and reading only the flag dropped
        // those rows from this figure while the status and the annual report
        // counted them.
        if (reportedMinistry(report)) {
          bucket.count += 1;
          bucket.bibleStudies += report.bibleStudies ?? 0;
          if (own) reportersOf.get(category)!.push(report.publisherId);
        }
      } else {
        // Auxiliary pioneers report hours just as permanent ones do.
        bucket.count += 1;
        if (own) reportersOf.get(category)!.push(report.publisherId);
        bucket.hours += report.hoursReported ?? 0;
        bucket.bibleStudies += report.bibleStudies ?? 0;
      }
    }

    const categories: ServiceReportSummaryCategory[] = order.map((key) => {
      const bucket = acc.get(key)!;
      return {
        pioneerType: key,
        // Ordinary publishers do not report hours; every other line does,
        // auxiliary pioneers included.
        hours: key === 'none' ? null : bucket.hours,
        count: bucket.count,
        bibleStudies: bucket.bibleStudies,
        onForm: S1_FORM_LINES.includes(key),
      };
    });

    // «Все активные возвещатели»: everyone IN THE CONGREGATION at the end of
    // this month who SHARED IN THE MINISTRY at least once in it or the five
    // months before.
    //
    // It once counted service status (active plus irregular), which is not the
    // form's rule; then, from 4 September, any report row at all. That second
    // reading counted two things it should not, and on 23 September a brother
    // caught it on August's sheet: 89 where the congregation had 86.
    //  - Reports saying «did not share». A brother and a sister who do not
    //    preach have «нет» entered for them each month so the collection
    //    closes; the page counted them among «Все активные» AND among
    //    «Неактивные» at once. Sharing is `reportedMinistry` — the one rule the
    //    status and the annual S-10 already count by.
    //  - Departed publishers. A card removed for moving, death or
    //    disfellowshipping is soft-deleted and its reports stay for the
    //    record; this count read the reports without asking whose they were.
    //    Membership is taken at the end of the month, so a July sheet still
    //    has someone who left in August.
    const sixMonthFloor = addMonthKey(reportMonth.slice(0, 7), -5);
    const recentRows = await this.reportsRepo.find({
      where: {
        congregationId: tenantId,
        reportMonth: Between(`${sixMonthFloor}-01`, reportMonth),
      },
      select: {
        publisherId: true,
        reportMonth: true,
        servedThisMonth: true,
        hoursReported: true,
        createdAt: true,
      },
    });
    const activeIds = [
      ...new Set(
        recentRows
          .filter(
            (r) =>
              memberIds.has(r.publisherId) &&
              reportedMinistry(r) &&
              !heldBack(
                r.publisherId,
                String(r.reportMonth),
                r.createdAt ? new Date(r.createdAt) : undefined,
              ),
          )
          .map((r) => r.publisherId),
      ),
    ];
    const totalActivePublishers = activeIds.length;

    // «Неактивные» — AS THE MONTH ENDED, not as things stand today.
    //
    // It was the count of cards whose status is inactive NOW: open August in
    // October and it answered for October, and a sheet already sent changed
    // whenever anybody's status did. Now it is the status rule itself, asked
    // at the end of this month, of the people who were here then — the same
    // arithmetic that sets the badge, so the two cannot disagree about one
    // month. Counted on its own line and never added into the active total.
    const { inactive: inactiveIds, unknown: inactiveUnknownCards } =
      await this.inactiveAtEndOf(
        tenantId,
        reportMonth,
        publishers.filter(
          (p) => p.appointment !== PublisherAppointment.STUDENT,
        ),
        heldBack,
      );
    const totalInactivePublishers = inactiveIds.length;

    const closed = await this.isMonthClosed(tenantId, reportMonth);

    // Averages / rates for the summary.
    let pioneerHoursSum = 0;
    let pioneerHoursCount = 0;
    let studiesSum = 0;
    let reportedCount = 0;
    for (const { report, category } of counted) {
      const shared = reportedMinistry(report);
      if (shared) {
        reportedCount += 1;
        studiesSum += report.bibleStudies ?? 0;
      }
      // Same correction here: an auxiliary pioneer's hours belong in the
      // pioneer average, and a not-yet-started permanent pioneer's do not.
      if (category !== 'none' && report.hoursReported != null) {
        pioneerHoursSum += report.hoursReported;
        pioneerHoursCount += 1;
      }
    }
    const totalPublishers = totalActivePublishers + totalInactivePublishers;
    const round1 = (n: number) => Math.round(n * 10) / 10;
    const averages = {
      pioneerHours:
        pioneerHoursCount > 0 ? round1(pioneerHoursSum / pioneerHoursCount) : 0,
      bibleStudies: reportedCount > 0 ? round1(studiesSum / reportedCount) : 0,
      submittedPct:
        totalActivePublishers > 0
          ? Math.round((reportedCount / totalActivePublishers) * 100)
          : 0,
      activePct:
        totalPublishers > 0
          ? Math.round((totalActivePublishers / totalPublishers) * 100)
          : 0,
    };

    return {
      summary: {
        reportMonth,
        categories,
        totalActivePublishers,
        totalInactivePublishers,
        // Named, not counted: the records cannot say whether they were
        // inactive then (see inactiveAtEndOf).
        inactiveUnknown: inactiveUnknownCards
          .map((p) => ({
            id: p.id,
            name: [p.lastName, p.firstName].filter(Boolean).join(' ').trim(),
          }))
          .sort((a, b) => a.name.localeCompare(b.name, 'ru')),
        carriedIn,
        lateOut: lateOut.sort((a, b) => a.filedAt.localeCompare(b.filedAt)),
        averages,
        closed,
      },
      members: {
        active: activeIds.sort(),
        inactive: [...inactiveIds].sort(),
        ...Object.fromEntries(
          order.map((k) => [`reported:${k}`, [...reportersOf.get(k)!].sort()]),
        ),
        // Every report that was in for this month — a «did not share» one
        // too — so a later change to it reads as a correction, not as late.
        filed: [
          ...new Set(
            monthReports
              .filter(
                (r) =>
                  !placeLate(
                    r.publisherId,
                    monthKey7,
                    sheets,
                    new Date(r.createdAt),
                  ).late,
              )
              .map((r) => r.publisherId),
          ),
        ].sort(),
        carried: [...carriedKeys].sort(),
      },
    };
  }

  /**
   * Where each regular pioneer stands in the service year — the working screen
   * behind the calendar task «Обзор служения общих пионеров».
   *
   * Open to every elder, because the task is addressed to the service
   * committee and its members are elders; the brothers who do the work should
   * not have to ask somebody else to read the numbers to them.
   */
  async getPioneerYearReview(
    tenantId: string,
    user: AuthenticatedUser,
    requestedYear?: number,
    requestedWindow?: 'half' | 'year',
  ): Promise<PioneerYearReview> {
    const ctx = await this.buildPermissionContext(tenantId, user);
    if (!ctx.alwaysView) {
      throw new ForbiddenException(
        refusal(
          'PIONEER_REVIEW_FORBIDDEN',
          "Only elders may review the pioneers' service year.",
        ),
      );
    }
    const today = await this.clock.todayFor(tenantId);
    const { serviceYear, window } = pioneerReviewDefaults(
      today,
      requestedYear,
      requestedWindow,
    );
    const through =
      window === 'half'
        ? `${serviceYear}-${String(MID_YEAR_THROUGH_MONTH).padStart(2, '0')}-01`
        : undefined;

    // Whoever was a REGULAR PIONEER AT ANY POINT IN THIS SERVICE YEAR, not
    // whoever is one today.
    //
    // Asking the card meant a brother who pioneered all year and stopped in
    // August simply vanished from the review of the year he had just served —
    // and one appointed last week appeared in the review of a year he spent as
    // an ordinary publisher. Spells know which year was whose.
    const yearFrom = `${serviceYear - 1}-09-01`;
    const yearTo = `${serviceYear}-08-01`;
    const spells = await this.pioneerSpellsRepo.find({
      where: {
        congregationId: tenantId,
        pioneerType: PioneerType.REGULAR,
      },
    });
    const idsInYear = new Set(
      spells
        .filter(
          (sp) =>
            sp.startMonth.slice(0, 10) <= yearTo &&
            (!sp.endMonth || sp.endMonth.slice(0, 10) >= yearFrom),
        )
        .map((sp) => sp.publisherId),
    );
    // Those still here when the window ended — whatever happened after. A
    // pioneer who served the whole year and moved in October is reviewed for
    // that year; reading today's roll dropped him from it the day his
    // departure was entered.
    const stillHere = memberAtEndOf(through ?? yearTo);
    const pioneers = idsInYear.size
      ? (
          await this.publishersRepo.find({
            where: { congregationId: tenantId, id: In([...idsInYear]) },
            withDeleted: true,
          })
        ).filter(stillHere)
      : [];
    if (pioneers.length === 0) {
      return reviewPioneerYear(serviceYear, today, [], { through });
    }

    const reports = await this.reportsRepo.find({
      where: {
        congregationId: tenantId,
        publisherId: In(pioneers.map((p) => p.id)),
        reportMonth: Between(
          `${serviceYear - 1}-09-01`,
          `${serviceYear}-08-01`,
        ),
      },
    });

    const byPublisher = new Map<string, typeof reports>();
    for (const r of reports) {
      const list = byPublisher.get(r.publisherId) ?? [];
      list.push(r);
      byPublisher.set(r.publisherId, list);
    }
    // Point 9: the whole history of each, of every permanent kind — the
    // fifteen years count special and missionary years too.
    const allSpells = await this.pioneerSpellsRepo.find({
      where: {
        congregationId: tenantId,
        publisherId: In(pioneers.map((p) => p.id)),
      },
    });

    return reviewPioneerYear(
      serviceYear,
      today,
      pioneers.map((p) => ({
        publisherId: p.id,
        displayName: [p.lastName, p.firstName].filter(Boolean).join(' ').trim(),
        // The start of the spell that touches THIS year, not the card's date:
        // for somebody who pioneered twice, the card knows only the latest.
        pioneerSince:
          spells
            .filter(
              (sp) =>
                sp.publisherId === p.id &&
                sp.startMonth.slice(0, 10) <= yearTo &&
                (!sp.endMonth || sp.endMonth.slice(0, 10) >= yearFrom),
            )
            .map((sp) => sp.startMonth.slice(0, 10))
            .sort()[0] ?? p.pioneerSince,
        // Every regular spell of his, so a man who stopped in December is
        // not asked for the months after it.
        spans: spells
          .filter((sp) => sp.publisherId === p.id)
          .map((sp) => ({
            start: sp.startMonth.slice(0, 10),
            end: sp.endMonth ? sp.endMonth.slice(0, 10) : null,
          })),
        months: (byPublisher.get(p.id) ?? []).map((r) => ({
          reportMonth: r.reportMonth.slice(0, 10),
          hours: r.hoursReported,
          bibleStudies: r.bibleStudies,
          note: r.notes,
        })),
        noQuota: noQuotaDecisionIn(
          allSpells.filter((sp) => sp.publisherId === p.id),
          serviceYear,
        ),
        eligibility: noQuotaEligibility(
          p.birthDate ?? null,
          allSpells.filter((sp) => sp.publisherId === p.id),
          today,
        ),
      })),
      { through },
    );
  }

  /**
   * Closure status for a month. Readable by any authenticated user (so the
   * UI can show a "closed" badge); `canManage` reflects whether the caller
   * may toggle it (admins and the secretary).
   */
  async getClosureStatus(
    tenantId: string,
    user: AuthenticatedUser,
    reportMonthInput: string,
  ): Promise<ClosureStatus> {
    const reportMonth = this.normalizeReportMonth(reportMonthInput);
    const ctx = await this.buildPermissionContext(tenantId, user);
    return this.buildClosureStatus(tenantId, reportMonth, ctx.alwaysEdit);
  }

  /**
   * Confirm/close a reporting month. Idempotent — closing an already-closed
   * month is a no-op. Only admins and the secretary may close.
   */
  /**
   * Recompute the congregation's statuses after a month was closed or
   * reopened. Best-effort: closing a month is bookkeeping the secretary must
   * be able to finish, so a failure here is logged and swallowed rather than
   * turned into a failed request. The nightly sweep will put it right.
   */
  private async recomputeAfterClosureChange(
    tenantId: string,
    notify: RecomputeNotify,
  ): Promise<void> {
    try {
      await this.publishersService.recomputeForCongregation(tenantId, {
        notify,
      });
    } catch (err: any) {
      this.logger.warn(
        `status recompute after closure change failed for cong=${tenantId}: ${err?.message ?? err}`,
      );
    }
  }

  /** A month of reports closed or opened again, and by whom (R-05). */
  private async logMonth(
    tenantId: string,
    actorUserId: string,
    reportMonth: string,
    monthState: 'closed' | 'reopened',
  ): Promise<void> {
    await this.auditLogService.logFact({
      tenantId,
      entityType: 'report_month',
      entityId: tenantId,
      action: 'UPDATE',
      actorUserId,
      detail: { reportMonth, monthState },
    });
  }

  async closeMonth(
    tenantId: string,
    user: AuthenticatedUser,
    reportMonthInput: string,
  ): Promise<ClosureStatus> {
    const reportMonth = this.normalizeReportMonth(reportMonthInput);
    const ctx = await this.buildPermissionContext(tenantId, user);
    if (!ctx.alwaysEdit) {
      throw new ForbiddenException(
        refusal(
          'REPORT_CLOSE_FORBIDDEN',
          'Only administrators and the secretary may close a month.',
        ),
      );
    }
    const existing = await this.closuresRepo.findOne({
      where: { congregationId: tenantId, reportMonth },
    });
    if (!existing) {
      const row = this.closuresRepo.create({
        congregationId: tenantId,
        reportMonth,
        closedById: user.id,
      });
      await this.closuresRepo.save(row);
      await this.logMonth(tenantId, user.id, reportMonth, 'closed');
      // Closing the month settles it for the status window too, so the
      // statuses are recomputed here rather than left until the deadline the
      // secretary has just overtaken. He is at the screen and the change is
      // his doing, so this is the one recompute that speaks up.
      await this.recomputeAfterClosureChange(tenantId, 'always');
    }
    return this.buildClosureStatus(tenantId, reportMonth, ctx.alwaysEdit);
  }

  /**
   * Re-open a previously closed month. Idempotent. Only admins and the
   * secretary may reopen — letting them correct after a premature close.
   */
  async reopenMonth(
    tenantId: string,
    user: AuthenticatedUser,
    reportMonthInput: string,
  ): Promise<ClosureStatus> {
    const reportMonth = this.normalizeReportMonth(reportMonthInput);
    const ctx = await this.buildPermissionContext(tenantId, user);
    if (!ctx.alwaysEdit) {
      throw new ForbiddenException(
        refusal(
          'REPORT_CLOSE_FORBIDDEN',
          'Only administrators and the secretary may reopen a month.',
        ),
      );
    }
    const undone = await this.closuresRepo.delete({
      congregationId: tenantId,
      reportMonth,
    });
    if (undone.affected) {
      await this.logMonth(tenantId, user.id, reportMonth, 'reopened');
    }
    // Reopening takes the month back out of the window. Statuses follow, but
    // quietly: undoing one's own click is not news for anybody else.
    await this.recomputeAfterClosureChange(tenantId, 'never');
    return this.buildClosureStatus(tenantId, reportMonth, ctx.alwaysEdit);
  }

  /**
   * Resolve the caller's report permissions once per request.
   */
  private async buildPermissionContext(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<ReportPermissionContext> {
    const isAdmin = user.role === UserRole.ADMIN;
    const isElder = user.role === UserRole.ELDER;
    const secretary = isAdmin
      ? false
      : await this.holdsSecretary(tenantId, user.id);

    const myPublisher = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId: user.id },
    });
    const myPublisherId = myPublisher?.id ?? null;
    const overseenGroupIds = myPublisherId
      ? await this.overseenGroupIds(tenantId, myPublisherId)
      : [];

    return {
      userId: user.id,
      alwaysEdit: isAdmin || secretary,
      alwaysView: isAdmin || isElder || secretary,
      myPublisherId,
      overseenGroupIds,
      timezone: await this.clock.timezoneOf(tenantId),
    };
  }

  /** Whether the user holds the SECRETARY responsibility in this tenant. */
  private async holdsSecretary(
    tenantId: string,
    userId: string,
  ): Promise<boolean> {
    const count = await this.responsibilitiesRepo.count({
      where: {
        congregationId: tenantId,
        userId,
        type: ResponsibilityType.SECRETARY,
      },
    });
    return count > 0;
  }

  /** Ids of the service groups overseen by the given publisher. */
  private async overseenGroupIds(
    tenantId: string,
    publisherId: string,
  ): Promise<string[]> {
    // Both the group overseer and the group assistant oversee the group: they
    // may view their group's reports and submit/edit on behalf of its members.
    const groups = await this.serviceGroupsRepo.find({
      where: [
        { congregationId: tenantId, overseerPublisherId: publisherId },
        { congregationId: tenantId, assistantPublisherId: publisherId },
      ],
    });
    return groups.map((g) => g.id);
  }

  /**
   * Whether `user` (with a resolved permission context) may currently edit
   * `report`. `publisherGroupId` is the service group of the report's
   * publisher (null if none / unknown).
   *
   * Single source of truth for the canEdit boolean returned in API
   * responses AND the guard inside updateReport.
   */
  private canEditWithCtx(
    report: ServiceReport,
    ctx: ReportPermissionContext,
    publisherGroupId: string | null,
    isClosed: boolean,
  ): boolean {
    if (ctx.alwaysEdit) return true;
    // A closed month is frozen for everyone except admins/secretary above.
    if (isClosed) return false;
    if (!this.isMonthStillCollecting(report.reportMonth, ctx.timezone))
      return false;
    if (report.submittedById === ctx.userId) return true;
    if (
      publisherGroupId !== null &&
      ctx.overseenGroupIds.includes(publisherGroupId)
    ) {
      return true;
    }
    return false;
  }

  /** Attach a computed `canEdit` field to a report for API responses. */
  private setCanEdit(
    report: ServiceReport,
    ctx: ReportPermissionContext,
    publisherGroupId: string | null,
    isClosed: boolean,
  ): void {
    (report as ServiceReport & { canEdit: boolean }).canEdit =
      this.canEditWithCtx(report, ctx, publisherGroupId, isClosed);
  }

  /** Whether a single reporting month is closed for this congregation. */
  private async isMonthClosed(
    tenantId: string,
    reportMonth: string,
  ): Promise<boolean> {
    const count = await this.closuresRepo.count({
      where: { congregationId: tenantId, reportMonth },
    });
    return count > 0;
  }

  /**
   * Closed months among a set, as a Set of normalized `YYYY-MM-01` strings.
   * Used by the multi-month list views to avoid a per-report query.
   */
  private async closedMonthsSet(
    tenantId: string,
    reportMonths: string[],
  ): Promise<Set<string>> {
    const distinct = [...new Set(reportMonths.map((m) => m.slice(0, 10)))];
    if (distinct.length === 0) return new Set();
    const rows = await this.closuresRepo.find({
      where: { congregationId: tenantId, reportMonth: In(distinct) },
    });
    return new Set(rows.map((r) => String(r.reportMonth).slice(0, 10)));
  }

  /** Assemble a ClosureStatus for the given month. */
  private async buildClosureStatus(
    tenantId: string,
    reportMonth: string,
    canManage: boolean,
  ): Promise<ClosureStatus> {
    const row = await this.closuresRepo.findOne({
      where: { congregationId: tenantId, reportMonth },
    });
    return {
      reportMonth,
      closed: !!row,
      closedAt: row ? row.closedAt.toISOString() : null,
      canManage,
    };
  }

  /**
   * True while the report month is still being collected — which is exactly
   * how long a publisher may correct his own report.
   *
   * ONE DEADLINE, NOT TWO. This used to close on the 10th of the following
   * month while collection ran to the 20th, and the ten days in between were
   * a trap: the month was still open, the group screen still asked people for
   * their reports, and anyone who handed one in on the 13th could not fix so
   * much as a typo in it — not later, not ever, because the window had shut
   * before he had even filed. On 3 September the congregation had 46 of 87
   * reports in, so late filing is the ordinary case, not the exception.
   *
   * Now the answer comes from the same authority everything else asks: a
   * month is open until its closing day passes (or until the secretary closes
   * it early, which the caller checks separately). An April report is
   * editable through 20 May, local time, and frozen from the 21st.
   */
  private isMonthStillCollecting(
    reportMonth: string,
    timezone: string,
  ): boolean {
    const lastClosed = monthKey(
      lastClosedReportMonth(new Date(Date.now()), timezone),
    ).slice(0, 7);
    return reportMonth.slice(0, 7) > lastClosed;
  }

  /** Enforce form-variant rules on an update. */
  private validateUpdateFormVariant(
    dto: UpdateReportDto,
    isPioneer: boolean,
  ): void {
    if (isPioneer && dto.servedThisMonth !== undefined) {
      throw new BadRequestException(
        refusal(
          'REPORT_FORM_MISMATCH',
          'servedThisMonth must not be provided for pioneers.',
        ),
      );
    }
    if (!isPioneer && dto.hoursReported !== undefined) {
      throw new BadRequestException(
        refusal(
          'REPORT_FORM_MISMATCH',
          'hoursReported must not be provided for regular publishers.',
        ),
      );
    }
    if (
      dto.servedThisMonth === undefined &&
      dto.hoursReported === undefined &&
      dto.bibleStudies === undefined &&
      dto.notes === undefined
    ) {
      throw new BadRequestException(
        refusal(
          'NOTHING_TO_SAVE',
          'At least one field must be provided to update.',
        ),
      );
    }
  }

  /**
   * Populate `lastEditedByName` on each report by looking up the editor's
   * publisher record in a single batch query. Mutates the array in place.
   *
   * Reports without `lastEditedById`, or whose editor has no linked
   * publisher record in this congregation, get `lastEditedByName: null`.
   */
  private async enrichEditorNames(reports: ServiceReport[]): Promise<void> {
    const editorIds = [
      ...new Set(
        reports
          .flatMap((r) => [r.lastEditedById, r.submittedById])
          .filter((id): id is string => id !== null && id !== undefined),
      ),
    ];

    let nameByUserId: Map<string, string>;
    if (editorIds.length === 0) {
      nameByUserId = new Map();
    } else {
      const publishers = await this.publishersRepo.find({
        where: { userId: In(editorIds) },
      });
      nameByUserId = new Map(
        publishers
          .filter((p): p is Publisher & { userId: string } => p.userId !== null)
          .map((p) => [p.userId, p.displayName]),
      );
    }

    for (const r of reports) {
      (
        r as ServiceReport & {
          submittedByName: string | null;
        }
      ).submittedByName = r.submittedById
        ? (nameByUserId.get(r.submittedById) ?? null)
        : null;
      (
        r as ServiceReport & {
          lastEditedByName: string | null;
        }
      ).lastEditedByName = r.lastEditedById
        ? (nameByUserId.get(r.lastEditedById) ?? null)
        : null;
    }
  }

  /** Look up the Publisher linked to the authenticated user. */
  private async resolveUserPublisher(
    tenantId: string,
    userId: string,
  ): Promise<Publisher> {
    // findOne with no ordering used to stand here. If a login ever carried
    // TWO cards — an old one kept for history and the current one — Postgres
    // was free to return either, and it could return a different one to two
    // consecutive requests. The report list would then read one card while
    // the submission wrote to the other: a month that looks free and is not.
    // One card wins by a stated rule, and the second is reported rather than
    // shrugged at.
    const cards = await this.publishersRepo.find({
      where: { congregationId: tenantId, userId },
      order: { removedAt: 'ASC', createdAt: 'ASC' },
    });
    if (cards.length > 1) {
      this.logger.warn(
        `login ${userId} has ${cards.length} publisher cards in ${tenantId}: ` +
          cards
            .map((c) => `${c.id}${c.removedAt ? ' (removed)' : ''}`)
            .join(', '),
      );
    }
    const publisher = cards.find((c) => !c.removedAt) ?? cards[0] ?? null;

    if (!publisher) {
      throw new BadRequestException(
        refusal(
          'NO_OWN_CARD',
          'You are not registered as a publisher in this congregation.',
        ),
      );
    }

    return publisher;
  }

  /** Truncate "YYYY-MM" or "YYYY-MM-DD" to "YYYY-MM-01". */
  private normalizeReportMonth(input: string): string {
    const yearMonth = input.slice(0, 7);
    return `${yearMonth}-01`;
  }

  /**
   * A service report can only be submitted for a month that has already
   * finished. The current month is still in progress, so it (and any future
   * month) is rejected — in July you report for June, not July.
   */
  private async assertMonthIsReportable(
    tenantId: string,
    reportMonth: string,
  ): Promise<void> {
    // The congregation's month, not the server's: the server keeps UTC, so
    // from midnight to 01:00/02:00 on the 1st in Germany it still said the
    // old month and refused the very report that had just become due.
    const today = await this.clock.todayFor(tenantId);
    const currentMonthStart = `${today.slice(0, 7)}-01`;
    if (reportMonth >= currentMonthStart) {
      throw new BadRequestException(
        refusal(
          'REPORT_MONTH_NOT_OVER',
          'Reports can only be submitted for a month that has already ended.',
        ),
      );
    }
  }

  /** Enforce form-variant rules based on publisher type. */
  private validateFormVariant(dto: SubmitReportDto, isPioneer: boolean): void {
    if (isPioneer) {
      if (dto.hoursReported === undefined) {
        throw new BadRequestException(
          refusal(
            'REPORT_HOURS_REQUIRED',
            'hoursReported is required for pioneers.',
          ),
        );
      }
      if (dto.servedThisMonth !== undefined) {
        throw new BadRequestException(
          refusal(
            'REPORT_FORM_MISMATCH',
            'servedThisMonth must not be provided for pioneers; report hours instead.',
          ),
        );
      }
    } else {
      if (dto.servedThisMonth === undefined) {
        throw new BadRequestException(
          refusal(
            'REPORT_SERVED_REQUIRED',
            'servedThisMonth is required for regular publishers.',
          ),
        );
      }
      if (dto.hoursReported !== undefined) {
        throw new BadRequestException(
          refusal(
            'REPORT_FORM_MISMATCH',
            'hoursReported must not be provided for regular publishers.',
          ),
        );
      }
    }
  }
}
