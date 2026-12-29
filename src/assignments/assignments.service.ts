import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  FindOptionsWhere,
  IsNull,
  Not,
  In,
  MoreThanOrEqual,
  Between,
} from 'typeorm';
import { Assignment } from '../entities/assignment.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { mondayOf } from '../common/week';
import { memorialTakesKind } from '../common/week-rules';
import { CreateAssignmentDto } from './dto/create-assignment.dto';
import { UpdateAssignmentDto } from './dto/update-assignment.dto';
import { SwapPublicTalkDto } from './dto/swap-public-talk.dto';
import { QueryAssignmentDto } from './dto/query-assignment.dto';
import { Responsibility } from '../entities/responsibility.entity';
import { Publisher } from '../entities/publisher.entity';
import { Congregation } from '../entities/congregation.entity';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { UserRole } from '../common/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { AssignmentStatus } from '../common/enums/assignment-status.enum';
import { EventType } from '../common/enums/event-type.enum';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AssignmentRemindersService } from '../assignment-reminders/assignment-reminders.service';
import { User } from '../entities/user.entity';
import {
  formatWeekRange,
  MEETING_NAMES,
  PART_NAMES,
  PUSH_STRINGS,
} from '../common/i18n/push-strings';
import {
  partnerChangeOf,
  SOON_DAYS,
  whenWord,
  joinParts,
  studyOf,
  withPair,
} from '../assignment-reminders/digest';
import { settingOf } from '../mwb-import/student-part';
import {
  coerceLanguage,
  DEFAULT_LANGUAGE,
} from '../common/i18n/supported-languages';
import { TalkExchangeService } from '../talk-exchange/talk-exchange.service';
import { DutiesService } from '../duties/duties.service';
import { LocalNeedsService } from '../local-needs/local-needs.service';
import { CongregationClock } from '../common/congregation-clock.service';
import { CoVisitTemplateService } from '../special-events/co-visit-template.service';
import { ProgrammeFreezeService } from './programme-freeze.service';
import type { AuthenticatedUser as FreezeUser } from '../auth/decorators/current-user.decorator';
import { assertAssignable } from '../common/inactive';
import { assertGuidelines } from './meeting-guidelines';
import { canSeeProgrammeDrafts } from './programme-drafts';
import { assertPartInItsMeeting } from './part-meeting';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { refusal } from '../common/errors/refusal';
import {
  CLOSING_PRAYER_PART,
  SECOND_PRAYER_LABEL,
  TALK_AND_PRAYER_LABEL,
  closingPrayers,
  partLabelKey,
} from '../common/closing-prayer';
import { OPENING_SONG_PART_KEY, songNumber } from '../talk-exchange/week-songs';
import { logSlotFollowed, slotSnapshot } from './slot-journal';
import { followSecondPrayer } from './second-prayer';

const PUBLIC_TALK_PART_KEY = 'public_talk_speaker';

/** The fields of the weekend talk line that say who speaks and on what. */
const SPEAKER_FIELDS = [
  'visitingSpeakerId',
  'publisherId',
  'speakerName',
  'speakerCongregation',
  'publicTalkId',
  'partTitle',
  'specialTalk',
] as const;

/** Does a new line already name somebody to speak? */
function namesSpeaker(a: {
  publisherId?: string | null;
  speakerName?: string | null;
}): boolean {
  return !!a.publisherId || !!a.speakerName?.trim();
}

/**
 * Congregation-opt-in rule: whoever is chairman is also assigned the
 * concluding (midweek) / opening (weekend) prayer of the same meeting.
 * Maps the chairman part to its prayer part + the capability the prayer needs.
 */
const CHAIRMAN_PRAYER_RULES: Record<
  string,
  { prayerPartKey: string; prayerCapability: string }
> = {
  midweek_chairman: {
    prayerPartKey: 'midweek_closing_prayer',
    prayerCapability: 'midweek_opening_prayer',
  },
  weekend_chairman: {
    prayerPartKey: 'weekend_opening_prayer',
    prayerCapability: 'weekend_opening_prayer',
  },
};

export interface AssignmentRuleWarning {
  code:
    | 'prayer_capability_missing'
    | 'treasures_capability_missing'
    | 'mic_capability_off'
    | 'mic_taken';
  publisherName: string;
  partKey?: string;
  capability?: string;
}

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
}

/** dateStr + n дней, как YYYY-MM-DD. Без часового пояса: это арифметика по
 * календарю, а не момент времени. */
function addDaysISO(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class AssignmentsService {
  private readonly logger = new Logger(AssignmentsService.name);

  constructor(
    @InjectRepository(Assignment)
    private readonly repo: Repository<Assignment>,
    @InjectRepository(Responsibility)
    private readonly responsibilitiesRepo: Repository<Responsibility>,
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
    @InjectRepository(Congregation)
    private readonly congregationsRepo: Repository<Congregation>,
    @InjectRepository(SpecialEvent)
    private readonly specialEventsRepo: Repository<SpecialEvent>,
    private readonly pushNotifications: PushNotificationsService,
    private readonly notifications: NotificationsService,
    private readonly talkExchange: TalkExchangeService,
    private readonly auditLog: AuditLogService,
    private readonly dutiesService: DutiesService,
    // Last on purpose: several specs build this service positionally, and a
    // new dependency in the middle would silently shift every argument after
    // it into the wrong slot.
    private readonly localNeeds: LocalNeedsService,
    /**
     * Часы собрания — чтобы «неделя уже прошла» значило по местному времени, а
     * не по времени сервера. Тоже последним, по причине выше.
     */
    private readonly clock: CongregationClock,
    /** The circuit-visit template, offered to a week made by hand. Last, as above. */
    private readonly coVisitTemplate: CoVisitTemplateService,
    /**
     * The programme becomes the record a week after its meeting (13 October
     * 2026): every write here asks it first. Before the optional reminders,
     * which TypeScript requires to stay last.
     */
    private readonly freeze: ProgrammeFreezeService,
    /**
     * What each person has been told, and the word when a part is taken away.
     * Last and optional, for the reason above: a spec that builds this service
     * without it simply announces nothing more than before.
     */
    @Optional()
    private readonly reminders?: AssignmentRemindersService,
  ) {}

  /**
   * Schedule editors (admin, or holders of a schedule responsibility) may
   * see drafts and removed rows; everyone else only sees the published
   * programme. No user context (internal module-to-module call) is trusted.
   */
  private async canSeeDrafts(user?: AuthenticatedUser): Promise<boolean> {
    return canSeeProgrammeDrafts(this.responsibilitiesRepo, user);
  }

  async list(
    congregationId: string,
    query: QueryAssignmentDto,
    user?: AuthenticatedUser,
  ): Promise<PaginatedResult<Assignment>> {
    const editor = await this.canSeeDrafts(user);
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;

    const qb = this.repo
      .createQueryBuilder('a')
      .where('a.congregationId = :congregationId', { congregationId });

    if (query.weekStart) {
      qb.andWhere('a.weekStartDate >= :weekStart', {
        weekStart: query.weekStart,
      });
    }
    if (query.weekEnd) {
      qb.andWhere('a.weekStartDate < :weekEnd', { weekEnd: query.weekEnd });
    }
    if (query.eventType) {
      qb.andWhere('a.eventType = :eventType', { eventType: query.eventType });
    }
    if (!editor) {
      // Non-editors only ever see the published programme.
      qb.andWhere("a.status = 'published'");
    } else if (query.status) {
      qb.andWhere('a.status = :status', { status: query.status });
    }
    if (query.publisherId) {
      qb.andWhere(
        '(a.publisherId = :publisherId OR a.assistantPublisherId = :publisherId)',
        { publisherId: query.publisherId },
      );
    }
    if (query.partKey) {
      qb.andWhere('a.partKey = :partKey', { partKey: query.partKey });
    }

    if (editor && query.includeRemoved) {
      qb.withDeleted();
    }

    qb.orderBy('a.weekStartDate', 'ASC')
      .addOrderBy('a.eventType', 'ASC')
      .addOrderBy('a.partOrder', 'ASC')
      .addOrderBy('a.partKey', 'ASC')
      .skip(offset)
      .take(limit);

    const [data, total] = await qb.getManyAndCount();
    return { data, total, limit, offset };
  }

  /**
   * Weeks that have at least one published midweek or weekend meeting, for the
   * schedule week-navigator drawer. Returns one row per week with flags for
   * which meetings are published, limited to the last 12 months plus all future
   * weeks, newest first.
   */
  /**
   * The weeks the drawer offers, newest first.
   *
   * A Memorial week has NO published assignments for the meeting it took away
   * — its programme lives in its own table — so such a week was missing from
   * the list entirely and there was no way to reach it from the drawer at all.
   * It is added here under the kind it takes, carrying its own date so the
   * list can show the evening rather than the weekday of a meeting that is not
   * being held.
   */
  async listPublishedWeeks(congregationId: string): Promise<
    {
      weekStartDate: string;
      hasMidweek: boolean;
      hasWeekend: boolean;
      memorialDate: string | null;
    }[]
  > {
    const since = new Date();
    since.setMonth(since.getMonth() - 12);
    const sinceIso = since.toISOString().slice(0, 10);

    const rows = await this.repo
      .createQueryBuilder('a')
      // The date as text, from the database itself: read as a JS Date it is
      // local midnight, and on a server whose clock is east of UTC
      // toISOString() made it the day before — every week a Sunday, every
      // midweek meeting a Tuesday (found on the stand, 23 October 2026).
      .select("to_char(a.weekStartDate, 'YYYY-MM-DD')", 'week')
      .addSelect("bool_or(a.eventType = 'midweek')", 'hasMidweek')
      .addSelect("bool_or(a.eventType = 'weekend')", 'hasWeekend')
      .where('a.congregationId = :congregationId', { congregationId })
      .andWhere("a.status = 'published'")
      .andWhere('a.eventType IN (:...types)', {
        types: [EventType.MIDWEEK, EventType.WEEKEND],
      })
      .andWhere('a.weekStartDate >= :sinceIso', { sinceIso })
      .groupBy('a.weekStartDate')
      .orderBy('a.weekStartDate', 'DESC')
      .getRawMany<{
        week: string;
        hasMidweek: boolean;
        hasWeekend: boolean;
      }>();

    const weeks = rows.map((r) => ({
      weekStartDate: String(r.week),
      hasMidweek: r.hasMidweek === true,
      hasWeekend: r.hasWeekend === true,
      memorialDate: null as string | null,
    }));

    const memorials = await this.specialEventsRepo.find({
      where: {
        congregationId,
        type: 'memorial',
        memorialPublishedAt: Not(IsNull()),
        date: MoreThanOrEqual(sinceIso),
      },
    });
    for (const event of memorials) {
      const week = mondayOf(event.date);
      const kind = memorialTakesKind(event.date);
      let row = weeks.find((w) => w.weekStartDate === week);
      if (!row) {
        row = {
          weekStartDate: week,
          hasMidweek: false,
          hasWeekend: false,
          memorialDate: null,
        };
        weeks.push(row);
      }
      if (kind === 'midweek') row.hasMidweek = true;
      else row.hasWeekend = true;
      row.memorialDate = event.date;
    }
    weeks.sort((a, b) => (a.weekStartDate < b.weekStartDate ? 1 : -1));

    return weeks;
  }

  /** How a week's meetings stand — see AssignmentsController.locks. */
  async locksOfWeek(
    congregationId: string,
    weekStart: string,
    user: FreezeUser,
  ): Promise<{
    weekStartDate: string;
    meetings: Record<
      'midweek' | 'weekend' | 'memorial',
      {
        meetingDate: string;
        editableUntil: string;
        held: boolean;
        frozen: boolean;
      }
    >;
    mayFixAfterwards: boolean;
  }> {
    const week = weekStart.slice(0, 10);
    const kinds = ['midweek', 'weekend', 'memorial'] as const;
    const locks = await this.freeze.locks(
      congregationId,
      kinds.map((eventType) => ({ weekStartDate: week, eventType })),
    );
    const meetings = Object.fromEntries(
      kinds.map((k) => [k, locks.get(`${week}|${k}`)!]),
    ) as Record<(typeof kinds)[number], ReturnType<typeof locks.get> & object>;
    return {
      weekStartDate: week,
      meetings,
      mayFixAfterwards: await this.freeze.mayFixAfterwards(user),
    };
  }

  async getById(
    congregationId: string,
    id: string,
    user?: AuthenticatedUser,
  ): Promise<Assignment> {
    const assignment = await this.repo.findOne({
      where: { id, congregationId },
      withDeleted: true,
    });
    if (!assignment) {
      throw new NotFoundException(`Assignment ${id} not found`);
    }
    if (
      (String(assignment.status) !== 'published' || assignment.deletedAt) &&
      !(await this.canSeeDrafts(user))
    ) {
      // Hide non-published / removed rows from non-editors as if absent.
      throw new NotFoundException(`Assignment ${id} not found`);
    }
    return assignment;
  }

  /** Is any other live part of this meeting published? */
  private async meetingPublished(
    congregationId: string,
    row: Assignment,
  ): Promise<boolean> {
    const n = await this.repo.count({
      where: {
        congregationId,
        weekStartDate: row.weekStartDate,
        eventType: row.eventType,
        status: AssignmentStatus.PUBLISHED,
        id: Not(row.id),
      },
    });
    return n > 0;
  }

  async create(
    congregationId: string,
    dto: CreateAssignmentDto,
    user?: FreezeUser,
  ): Promise<Assignment> {
    const { retroactive: askedRetro, ...fields } = dto;
    assertPartInItsMeeting([fields]);
    const { retroactive } = await this.freeze.assertWritable(
      congregationId,
      [{ weekStartDate: fields.weekStartDate, eventType: fields.eventType }],
      { retroactive: askedRetro, user },
    );
    if (!retroactive)
      await assertAssignable(this.repo.manager, congregationId, [
        fields.publisherId,
        fields.assistantPublisherId,
      ]);
    if (!retroactive)
      await assertGuidelines(this.repo.manager, congregationId, [fields]);
    /**
     * A part added to a meeting already published takes the meeting's state
     * (programme audit, 20 November 2026). The app makes it as a draft — the
     * hospitality sister, an extra Christian-life part — and a draft in a
     * published meeting is seen by nobody: its person had no notice and no
     * reminder until somebody published the meeting again. Now it is
     * published at once, and one with a person in it is news, as a
     * replacement is — not for a meeting already held.
     */
    let changedSincePublish = false;
    const status = fields.status ?? AssignmentStatus.DRAFT;
    if (
      (status === AssignmentStatus.DRAFT ||
        status === AssignmentStatus.PUBLISHED) &&
      (await this.repo.count({
        where: {
          congregationId,
          weekStartDate: fields.weekStartDate,
          eventType: fields.eventType,
          status: AssignmentStatus.PUBLISHED,
        },
      })) > 0
    ) {
      fields.status = AssignmentStatus.PUBLISHED;
      // News for its person — also when the caller published it itself (a
      // topic placed from «Местные потребности», review 20 November) — but
      // not for a correction after the fact, nor a meeting already held.
      if (!retroactive) {
        const lock = await this.freeze.lockOf(congregationId, {
          weekStartDate: fields.weekStartDate,
          eventType: fields.eventType,
        });
        changedSincePublish =
          !lock.held && !!(fields.publisherId || fields.assistantPublisherId);
      }
    }
    const assignment = this.repo.create({
      ...fields,
      congregationId,
      ...(changedSincePublish ? { changedSincePublish: true } : {}),
    });
    const saved = await this.repo.save(assignment);
    await this.auditLog.logCreate({
      tenantId: congregationId,
      entityType: 'assignment',
      entityId: saved.id,
      subjectId: saved.publisherId ?? null,
      after: {
        weekStartDate: saved.weekStartDate,
        partKey: saved.partKey,
        publisherId: saved.publisherId ?? null,
        ...(retroactive ? { retroactive: true } : {}),
      },
    });
    // A correction after the fact is the row and nothing else.
    if (retroactive) return saved;
    // A part made with its brother already in it follows the same rules as
    // one given a brother later: the chairman's prayer, the Treasures talk's
    // prayer and microphone (sync audit L4).
    if (saved.publisherId) {
      const lock = await this.freeze.lockOf(congregationId, {
        weekStartDate: saved.weekStartDate,
        eventType: saved.eventType,
      });
      if (!lock.held) {
        await this.applyChairmanPrayerRule(congregationId, saved, null);
        await this.applyTreasuresPrayerLink(congregationId, saved, null);
        if (saved.partKey === CLOSING_PRAYER_PART)
          await followSecondPrayer(
            this.repo,
            this.auditLog,
            congregationId,
            saved.weekStartDate,
            'prayer',
          );
      }
    }
    // Keep the "К нам" journal in sync when the weekend public-talk slot is
    // created directly with a speaker (not only via update).
    if (saved.partKey === PUBLIC_TALK_PART_KEY) {
      // A week made after the talk was arranged takes it from the journal —
      // into an empty slot only — before the mirror looks at it.
      await this.talkExchange.fillEmptySlot(
        congregationId,
        saved.weekStartDate,
      );
      await this.talkExchange.syncProgramToJournal(
        congregationId,
        saved.weekStartDate,
        { speakerChanged: namesSpeaker(fields) },
      );
    }
    // The opening-song line made now: the visit's song goes into it when it
    // is empty, a song given with it goes to the visit (25 October 2026).
    if (saved.partKey === OPENING_SONG_PART_KEY) {
      if (songNumber(saved.partTitle) === null) {
        await this.talkExchange.fillOpeningSong(
          congregationId,
          saved.weekStartDate,
        );
      } else {
        await this.talkExchange.openingSongFromProgramme(
          congregationId,
          saved.weekStartDate,
        );
      }
    }
    // A part added on its own in a circuit visit's week gets the visit's
    // template too, as a whole week created at once does (24 October 2026,
    // events audit L5). Does nothing in a week without a visit.
    await this.coVisitTemplate.applyForWeek(
      congregationId,
      saved.weekStartDate,
    );
    if (saved.partKey === PUBLIC_TALK_PART_KEY) {
      await this.talkExchange.circuitVisitApplied(
        congregationId,
        saved.weekStartDate,
      );
      if (!(await this.freeze.lockOf(congregationId, saved)).held)
        await followSecondPrayer(
          this.repo,
          this.auditLog,
          congregationId,
          saved.weekStartDate,
          'talk',
        );
    }
    return saved;
  }

  async bulkCreate(
    congregationId: string,
    dtos: CreateAssignmentDto[],
    opts: { retroactive?: boolean; user?: FreezeUser } = {},
  ): Promise<Assignment[]> {
    assertPartInItsMeeting(dtos);
    // Every meeting of the batch is asked BEFORE anything is written: a
    // batch over an open week and a frozen one writes nothing, not half.
    const { retroactive } = await this.freeze.assertWritable(
      congregationId,
      dtos.map((d) => ({
        weekStartDate: d.weekStartDate,
        eventType: d.eventType,
      })),
      opts,
    );
    if (!retroactive)
      await assertAssignable(
        this.repo.manager,
        congregationId,
        dtos.flatMap((d) => [d.publisherId, d.assistantPublisherId]),
      );
    if (!retroactive)
      await assertGuidelines(this.repo.manager, congregationId, dtos);
    const entities = dtos.map(({ retroactive: _r, ...dto }) =>
      this.repo.create({ ...dto, congregationId }),
    );
    const saved = await this.repo.save(entities);
    // One entry for the whole operation. An import can create a hundred
    // assignments at once; a hundred lines would bury the journal in the very
    // noise that makes people stop reading it.
    if (saved.length > 0) {
      await this.auditLog.logEvent({
        tenantId: congregationId,
        entityType: 'assignment',
        entityId: saved[0].id,
        action: 'CREATE' as never,
        detail: {
          bulk: true,
          count: saved.length,
          weeks: [...new Set(saved.map((a) => a.weekStartDate))].sort(),
          ...(retroactive ? { retroactive: true } : {}),
        },
      });
    }
    if (retroactive) return saved;
    const talkWeeks = new Map<string, boolean>();
    for (const a of saved) {
      if (a.partKey !== PUBLIC_TALK_PART_KEY) continue;
      talkWeeks.set(
        a.weekStartDate,
        (talkWeeks.get(a.weekStartDate) ?? false) || namesSpeaker(a),
      );
    }
    for (const [week, speakerChanged] of talkWeeks) {
      await this.talkExchange.fillEmptySlot(congregationId, week);
      await this.talkExchange.syncProgramToJournal(congregationId, week, {
        speakerChanged,
      });
    }
    for (const week of new Set(
      saved
        .filter((a) => a.partKey === OPENING_SONG_PART_KEY)
        .map((a) => a.weekStartDate),
    )) {
      await this.talkExchange.fillOpeningSong(congregationId, week);
    }
    // A meeting created for a week with a circuit visit gets the visit's
    // programme now — the visit may have been saved long before the week had
    // anything in it.
    for (const week of new Set(saved.map((a) => a.weekStartDate))) {
      await this.coVisitTemplate.applyForWeek(congregationId, week);
    }
    // ...and the journal of that week follows (24 October 2026, sync audit
    // M5/H1), as after a workbook import: the guest booked before the visit
    // steps aside whole, the overseer gets his entry. Without it the journal
    // kept the guest while the programme named the overseer. Does nothing in
    // a week without a visit.
    for (const week of talkWeeks.keys()) {
      await this.talkExchange.circuitVisitApplied(congregationId, week);
      await followSecondPrayer(
        this.repo,
        this.auditLog,
        congregationId,
        week,
        'talk',
      );
    }
    // A prayer's line added on its own, its brother already in it.
    for (const a of saved) {
      if (a.partKey !== CLOSING_PRAYER_PART || talkWeeks.has(a.weekStartDate))
        continue;
      await followSecondPrayer(
        this.repo,
        this.auditLog,
        congregationId,
        a.weekStartDate,
        'prayer',
      );
    }
    return saved;
  }

  async update(
    congregationId: string,
    id: string,
    rawDto: UpdateAssignmentDto,
    user?: FreezeUser,
  ): Promise<Assignment> {
    const { retroactive: askedRetro, ...dto } = rawDto;
    const existing = await this.getById(congregationId, id);
    if (existing.deletedAt) {
      throw new NotFoundException(
        `Assignment ${id} is removed; restore it before updating`,
      );
    }
    // The meeting it belongs to — and, when the row is moved, the one it
    // goes to: neither may be the record.
    const from = {
      weekStartDate: existing.weekStartDate,
      eventType: existing.eventType,
    };
    const to = {
      weekStartDate: dto.weekStartDate ?? existing.weekStartDate,
      eventType: dto.eventType ?? existing.eventType,
    };
    if (dto.partKey !== undefined || dto.eventType !== undefined)
      assertPartInItsMeeting([
        { partKey: dto.partKey ?? existing.partKey, eventType: to.eventType },
      ]);
    // A correction after the fact puts a row right where it stands; moving
    // it to another week or meeting is a new plan, not a correction — so a
    // move touching a frozen meeting is refused even when asked as a fix.
    const moves =
      to.weekStartDate.slice(0, 10) !== from.weekStartDate.slice(0, 10) ||
      to.eventType !== from.eventType;
    const { retroactive } = await this.freeze.assertWritable(
      congregationId,
      [from, to],
      { retroactive: moves ? false : askedRetro, user },
    );
    if (!retroactive)
      await assertAssignable(
        this.repo.manager,
        congregationId,
        [dto.publisherId, dto.assistantPublisherId],
        [existing.publisherId, existing.assistantPublisherId],
      );
    // The guidelines, for whoever is NEW on the part (п. 5–17): a save that
    // keeps its people — a time, a note, a title — is never refused.
    const newPart =
      moves || (dto.partKey !== undefined && dto.partKey !== existing.partKey);
    if (!retroactive)
      await assertGuidelines(this.repo.manager, congregationId, [
        {
          partKey: dto.partKey ?? existing.partKey,
          partTitle:
            dto.partTitle !== undefined ? dto.partTitle : existing.partTitle,
          publisherId:
            dto.publisherId !== undefined
              ? dto.publisherId
              : existing.publisherId,
          assistantPublisherId:
            dto.assistantPublisherId !== undefined
              ? dto.assistantPublisherId
              : existing.assistantPublisherId,
          // A part that becomes another part, or goes to another meeting,
          // is asked about all its people (review, 20 November 2026).
          prevPublisherId: newPart ? null : existing.publisherId,
          prevAssistantPublisherId: newPart
            ? null
            : existing.assistantPublisherId,
          id: existing.id,
        },
      ]);
    const lock = await this.freeze.lockOf(congregationId, to);
    const prevPublisherId = existing.publisherId;
    // If a published assignment's assignee / partner / invited speaker changes,
    // flag it so the scheduler can notify the congregation of the change.
    // Not for a meeting already held: who stood in yesterday is put right,
    // not announced (13 October 2026).
    /**
     * A cancelled part given back takes the meeting's state, not «draft»
     * (sync audit M1): the app's toggle sends draft, and a part of a
     * published meeting then vanished from everybody's programme and from
     * its brother's reminders until somebody published again.
     */
    if (
      existing.status === AssignmentStatus.CANCELLED &&
      dto.status === AssignmentStatus.DRAFT &&
      (await this.meetingPublished(congregationId, existing))
    ) {
      dto.status = AssignmentStatus.PUBLISHED;
    }
    // Taken away by cancelling, or given back: news for its brother, like a
    // replacement (sync audit H2, Lionel 24 October 2026).
    const cancelTurn =
      dto.status !== undefined &&
      dto.status !== existing.status &&
      (dto.status === AssignmentStatus.CANCELLED ||
        existing.status === AssignmentStatus.CANCELLED) &&
      (existing.status === AssignmentStatus.PUBLISHED ||
        dto.status === AssignmentStatus.PUBLISHED);
    const changed =
      !lock.held &&
      (cancelTurn ||
        (existing.status === AssignmentStatus.PUBLISHED &&
          ((dto.publisherId !== undefined &&
            dto.publisherId !== existing.publisherId) ||
            (dto.assistantPublisherId !== undefined &&
              dto.assistantPublisherId !== existing.assistantPublisherId) ||
            (dto.speakerName !== undefined &&
              dto.speakerName !== existing.speakerName) ||
            (dto.speakerCongregation !== undefined &&
              dto.speakerCongregation !== existing.speakerCongregation))));
    const beforeSnapshot = {
      weekStartDate: existing.weekStartDate.slice(0, 10),
      eventType: existing.eventType,
      partKey: existing.partKey,
      publicTalkId: existing.publicTalkId ?? null,
      publisherId: prevPublisherId ?? null,
      assistantPublisherId: existing.assistantPublisherId ?? null,
      speakerName: existing.speakerName ?? null,
      speakerCongregation: existing.speakerCongregation ?? null,
      partTitle: existing.partTitle ?? null,
      partDurationMin: existing.partDurationMin ?? null,
      status: existing.status,
    };
    const cancelling =
      dto.status === AssignmentStatus.CANCELLED &&
      existing.status !== AssignmentStatus.CANCELLED;
    // A local-needs topic that was placed here is no longer here once the
    // part carries a different title. Releasing it puts it back in the plan
    // instead of leaving it marked as used for a week it never appeared in.
    const partTitleReplaced =
      dto.partTitle !== undefined && dto.partTitle !== existing.partTitle;
    // A guest picked by his card: the line spells him as the card does.
    if (existing.partKey === PUBLIC_TALK_PART_KEY && dto.visitingSpeakerId) {
      const named = await this.talkExchange.cardName(
        congregationId,
        dto.visitingSpeakerId,
      );
      if (!named) throw new NotFoundException('Speaker not found');
      dto.publisherId = null;
      dto.speakerName = named.name;
      dto.speakerCongregation = named.congregation ?? undefined;
    } else if (existing.partKey !== PUBLIC_TALK_PART_KEY) {
      delete dto.visitingSpeakerId;
    }
    // What of the weekend talk a person changed in THIS save: only that is
    // the journal's business (the journal owns who speaks, 23 October 2026).
    const speakerChanged = SPEAKER_FIELDS.some(
      (f) => dto[f] !== undefined && (dto[f] ?? null) !== (existing[f] ?? null),
    );
    Object.assign(existing, dto);
    // A talk from the catalogue ends a special talk: the number is the title.
    if (dto.publicTalkId) existing.specialTalk = false;
    if (changed) existing.changedSincePublish = true;
    const saved = await this.repo.save(existing);
    // A topic goes back to the plan only when the part no longer carries
    // it — the title the topic itself put there is not a replacement (the
    // app saves the title and binds the topic in two requests, sync audit
    // M2) — or when the part is cancelled (L5).
    if (cancelling && !retroactive) {
      await this.localNeeds.releaseAssignment(congregationId, id);
    } else if (partTitleReplaced && !retroactive) {
      await this.localNeeds.releaseAssignment(
        congregationId,
        id,
        saved.partTitle ?? null,
      );
    }
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'assignment',
      entityId: saved.id,
      subjectId: saved.publisherId ?? prevPublisherId ?? null,
      before: { ...beforeSnapshot, retroactive: false },
      after: {
        weekStartDate: saved.weekStartDate.slice(0, 10),
        eventType: saved.eventType,
        partKey: saved.partKey,
        publicTalkId: saved.publicTalkId ?? null,
        publisherId: saved.publisherId ?? null,
        assistantPublisherId: saved.assistantPublisherId ?? null,
        speakerName: saved.speakerName ?? null,
        speakerCongregation: saved.speakerCongregation ?? null,
        partTitle: saved.partTitle ?? null,
        partDurationMin: saved.partDurationMin ?? null,
        status: saved.status,
        // Marked in the journal: corrected after it became the record.
        retroactive,
      },
      fields: [
        'publisherId',
        'assistantPublisherId',
        'speakerName',
        'speakerCongregation',
        'publicTalkId',
        'partTitle',
        'partDurationMin',
        'status',
        // Moved to another week, meeting or part (R-05).
        'weekStartDate',
        'eventType',
        'partKey',
        'retroactive',
      ],
    });
    // A correction after the fact is the row and nothing else: the talk
    // journal, the prayer, the microphone keep their own record.
    if (retroactive) return saved;
    // Keep the "К нам" journal in sync with the weekend public-talk slot.
    if (saved.partKey === PUBLIC_TALK_PART_KEY) {
      await this.talkExchange.syncProgramToJournal(
        congregationId,
        saved.weekStartDate,
        { speakerChanged },
      );
      // The answer carries what the journal made of it: the card and the
      // entry the line now shows — the form shows that entry at once.
      const fresh = await this.repo.findOne({
        where: { id: saved.id, congregationId },
      });
      if (fresh) {
        saved.talkExchangeId = fresh.talkExchangeId;
        saved.visitingSpeakerId = fresh.visitingSpeakerId;
        saved.speakerName = fresh.speakerName;
        saved.speakerCongregation = fresh.speakerCongregation;
      }
    }
    // A song chosen in the programme reaches the week's visit.
    if (
      saved.partKey === OPENING_SONG_PART_KEY &&
      dto.partTitle !== undefined &&
      songNumber(dto.partTitle) !== songNumber(beforeSnapshot.partTitle)
    ) {
      await this.talkExchange.openingSongFromProgramme(
        congregationId,
        saved.weekStartDate,
      );
    }
    // The planning helpers are for meetings still ahead. On one already
    // held they would rewrite a neighbouring part — and the microphone in
    // the duties, which are frozen from the day after (13 October 2026).
    if (lock.held) return saved;
    // The second brother for the closing prayer goes with the guest (R-88).
    if (saved.partKey === PUBLIC_TALK_PART_KEY)
      await followSecondPrayer(
        this.repo,
        this.auditLog,
        congregationId,
        saved.weekStartDate,
        'talk',
      );
    else if (
      saved.partKey === CLOSING_PRAYER_PART &&
      (saved.publisherId ?? null) !== (prevPublisherId ?? null)
    )
      await followSecondPrayer(
        this.repo,
        this.auditLog,
        congregationId,
        saved.weekStartDate,
        'prayer',
      );
    // Congregation rule: chairman -> concluding/opening prayer auto-fill.
    const ruleWarnings = await this.applyChairmanPrayerRule(
      congregationId,
      saved,
      prevPublisherId,
    );
    // Congregation rule (Stage 2): the Treasures talk and the midweek opening
    // prayer are linked both ways, and microphone #1 follows the speaker.
    const linkWarnings = await this.applyTreasuresPrayerLink(
      congregationId,
      saved,
      prevPublisherId,
    );
    ruleWarnings.push(...linkWarnings);
    if (ruleWarnings.length) {
      (
        saved as Assignment & { ruleWarnings?: AssignmentRuleWarning[] }
      ).ruleWarnings = ruleWarnings;
    }
    return saved;
  }

  /**
   * When the congregation has automation enabled and the chairman of a meeting
   * changes, mirror that publisher into the meeting's prayer slot — but only
   * if the slot is empty or still holds the previous chairman (so manual
   * overrides are respected). If the new chairman lacks the prayer capability,
   * the prayer is left untouched and a warning is returned for the UI to show.
   */
  private async applyChairmanPrayerRule(
    congregationId: string,
    chairman: Assignment,
    prevPublisherId: string | null,
  ): Promise<AssignmentRuleWarning[]> {
    const rule = CHAIRMAN_PRAYER_RULES[chairman.partKey];
    if (!rule) return [];
    if (chairman.publisherId === prevPublisherId) return [];
    const congregation = await this.congregationsRepo.findOne({
      where: { id: congregationId },
    });
    if (!congregation?.assignmentAutomationEnabled) return [];

    const prayer = await this.repo.findOne({
      where: {
        congregationId,
        weekStartDate: chairman.weekStartDate,
        eventType: chairman.eventType,
        partKey: rule.prayerPartKey,
      },
    });
    if (!prayer) return [];

    const prayerIsAutoOrEmpty =
      prayer.publisherId == null ||
      (prevPublisherId != null && prayer.publisherId === prevPublisherId);
    if (!prayerIsAutoOrEmpty) return [];

    // Chairman cleared -> clear the auto-filled prayer too.
    if (chairman.publisherId == null) {
      if (prayer.publisherId != null) {
        const was = slotSnapshot(prayer);
        prayer.publisherId = null;
        if (prayer.status === AssignmentStatus.PUBLISHED) {
          prayer.changedSincePublish = true;
        }
        await this.repo.save(prayer);
        await logSlotFollowed(this.auditLog, was, prayer);
      }
      return [];
    }

    const pub = await this.publishersRepo.findOne({
      where: { id: chairman.publisherId, congregationId },
    });
    const hasCapability = pub?.capabilities?.[rule.prayerCapability] === true;
    if (!hasCapability) {
      return [
        {
          code: 'prayer_capability_missing',
          partKey: rule.prayerPartKey,
          capability: rule.prayerCapability,
          publisherName: pub?.displayName ?? '',
        },
      ];
    }

    if (prayer.publisherId !== chairman.publisherId) {
      const was = slotSnapshot(prayer);
      prayer.publisherId = chairman.publisherId;
      if (prayer.status === AssignmentStatus.PUBLISHED) {
        prayer.changedSincePublish = true;
      }
      await this.repo.save(prayer);
      await logSlotFollowed(this.auditLog, was, prayer);
    }
    return [];
  }

  /**
   * Congregation opt-in rule (Stage 2, extended): the Treasures-talk speaker
   * and the midweek opening prayer are linked BOTH ways — whichever part is
   * assigned first mirrors into the other, and microphone #1 always follows
   * the Treasures speaker (one-way; editing the mic changes nothing back).
   *
   * Manual overrides are respected: the mirrored slot is only touched when it
   * is empty or still holds the previous publisher of the edited part. When
   * the edited part is cleared, an auto-filled counterpart (and the mic) is
   * cleared too. Capability checks mirror the chairman rule: the target part's
   * capability must be on, otherwise the slot is left alone and a warning is
   * returned for the UI.
   */
  private async applyTreasuresPrayerLink(
    congregationId: string,
    edited: Assignment,
    prevPublisherId: string | null,
  ): Promise<AssignmentRuleWarning[]> {
    if (edited.eventType !== EventType.MIDWEEK) return [];
    const isTreasures = edited.partKey === 'treasures_talk';
    const isPrayer = edited.partKey === 'midweek_opening_prayer';
    if (!isTreasures && !isPrayer) return [];
    if (edited.publisherId === prevPublisherId) return [];
    const congregation = await this.congregationsRepo.findOne({
      where: { id: congregationId },
    });
    if (!congregation?.assignmentAutomationEnabled) return [];

    const warnings: AssignmentRuleWarning[] = [];
    const otherKey = isTreasures ? 'midweek_opening_prayer' : 'treasures_talk';
    const other = await this.repo.findOne({
      where: {
        congregationId,
        weekStartDate: edited.weekStartDate,
        eventType: edited.eventType,
        partKey: otherKey,
      },
    });

    // Track the Treasures speaker before this rule ran, so the mic reconcile
    // can tell an auto-filled slot from a manual one.
    let prevTreasuresId = isTreasures
      ? prevPublisherId
      : (other?.publisherId ?? null);
    let treasuresChanged = isTreasures;

    if (other) {
      const otherIsAutoOrEmpty =
        other.publisherId == null ||
        (prevPublisherId != null && other.publisherId === prevPublisherId);
      const was = slotSnapshot(other);
      if (otherIsAutoOrEmpty) {
        if (edited.publisherId == null) {
          // Edited part cleared -> clear the auto-filled counterpart too.
          if (other.publisherId != null) {
            other.publisherId = null;
            if (other.status === AssignmentStatus.PUBLISHED) {
              other.changedSincePublish = true;
            }
            await this.repo.save(other);
            await logSlotFollowed(this.auditLog, was, other);
            if (otherKey === 'treasures_talk') treasuresChanged = true;
          }
        } else {
          const pub = await this.publishersRepo.findOne({
            where: { id: edited.publisherId, congregationId },
          });
          const capability = otherKey; // part key doubles as capability key
          // The mark alone is not enough for the Treasures talk: it goes to
          // an elder or a ministerial servant (guidelines п. 3; review of
          // 20 November 2026 — the mirror wrote past the check).
          const hasCapability =
            pub?.capabilities?.[capability] === true &&
            (otherKey !== 'treasures_talk' ||
              pub.appointment === PublisherAppointment.ELDER ||
              pub.appointment === PublisherAppointment.MINISTERIAL_SERVANT);
          if (!hasCapability) {
            warnings.push({
              code:
                otherKey === 'treasures_talk'
                  ? 'treasures_capability_missing'
                  : 'prayer_capability_missing',
              partKey: otherKey,
              capability,
              publisherName: pub?.displayName ?? '',
            });
          } else if (other.publisherId !== edited.publisherId) {
            other.publisherId = edited.publisherId;
            if (other.status === AssignmentStatus.PUBLISHED) {
              other.changedSincePublish = true;
            }
            await this.repo.save(other);
            await logSlotFollowed(this.auditLog, was, other);
            if (otherKey === 'treasures_talk') treasuresChanged = true;
          }
        }
      }
    }

    // Microphone #1 follows the Treasures speaker whenever it (may have)
    // changed — whether the talk was edited directly or via the prayer.
    if (treasuresChanged) {
      const micWarnings = await this.dutiesService.reconcileTreasuresMic(
        congregationId,
        edited.weekStartDate,
        edited.eventType,
        prevTreasuresId,
      );
      warnings.push(...micWarnings);
    }
    return warnings;
  }

  /**
   * Swap or move the weekend public-talk slot contents (speaker, invited
   * name/congregation, talk number) between two weeks. Used when the brother
   * booked for another week arrives today. 'swap' exchanges the two weeks;
   * 'move' fills the target and clears the source. The "К нам" journal is
   * re-synced for both weeks afterwards.
   */
  async swapPublicTalk(
    congregationId: string,
    dto: SwapPublicTalkDto,
  ): Promise<{ source: Assignment; target: Assignment }> {
    if (dto.sourceWeekStartDate === dto.targetWeekStartDate) {
      throw new BadRequestException(
        refusal('SWAP_SAME_WEEK', 'Source and target weeks must differ'),
      );
    }

    /**
     * Меняться местами можно только с тем, чего ещё не было.
     *
     * Прошедший визит — факт, а не план: брат уже выступил, его назвали со
     * сцены, его речь легла ему в историю. Передвинуть это значит переписать
     * прошлое, и до сих пор ничто этого не запрещало — в списке для обмена
     * стояли и прошлые недели тоже.
     *
     * Судится по КОНЦУ недели и по часам собрания: в воскресенье утром неделя
     * ещё идёт, а на сервере в другом поясе может быть уже понедельник.
     */
    const today = await this.clock.todayFor(congregationId);
    const past = (week: string) => addDaysISO(week, 6) < today;
    if (past(dto.sourceWeekStartDate) || past(dto.targetWeekStartDate)) {
      throw new BadRequestException({
        code: 'WEEK_ALREADY_PAST',
        message: 'A week that has already happened cannot be swapped',
      });
    }
    /**
     * Not into a circuit overseer's week, nor out of it (24 October 2026,
     * events audit M3). The visit remembers whom it took the slot from; a
     * swap moved the overseer to a week without a visit and the guest into
     * the visit's, and removing the visit later left the overseer where he
     * was never coming and lost the guest. The visit is what moves; a guest
     * set aside by it waits in «К нам» and is booked for another week there.
     */
    const visitWeek = async (week: string) =>
      (await this.specialEventsRepo.count({
        where: {
          congregationId,
          type: 'circuit_overseer_visit',
          date: Between(week, addDaysISO(week, 6)),
        },
      })) > 0;
    if (
      (await visitWeek(dto.sourceWeekStartDate)) ||
      (await visitWeek(dto.targetWeekStartDate))
    ) {
      throw new BadRequestException(
        refusal(
          'TALK_SWAP_VISIT_WEEK',
          "The circuit overseer's visit week keeps its talk: move the visit itself, and book the guest for another week in the talk log.",
        ),
      );
    }
    const findSlot = (week: string) =>
      this.repo.findOne({
        where: {
          congregationId,
          weekStartDate: week,
          eventType: EventType.WEEKEND,
          partKey: PUBLIC_TALK_PART_KEY,
        },
      });
    const source = await findSlot(dto.sourceWeekStartDate);
    const target = await findSlot(dto.targetWeekStartDate);
    if (!source || !target) {
      throw new NotFoundException(
        'Both weeks must have a weekend public-talk slot',
      );
    }

    /**
     * The journal's entries go with their weeks (sync audit H2). «Move»
     * onto a week that has its own guest would leave that guest's entry
     * without a line, or rewrite it into another man: refused, nothing
     * written.
     */
    const sourceEntry = await this.talkExchange.weekEntry(
      congregationId,
      dto.sourceWeekStartDate,
    );
    const targetEntry = await this.talkExchange.weekEntry(
      congregationId,
      dto.targetWeekStartDate,
    );
    if (dto.mode === 'move' && targetEntry) {
      throw new BadRequestException(
        refusal(
          'TALK_WEEK_TAKEN',
          'The target weekend already has a speaker in the journal',
        ),
      );
    }

    type TalkFields = Pick<
      Assignment,
      | 'talkExchangeId'
      | 'publisherId'
      | 'speakerName'
      | 'speakerCongregation'
      | 'publicTalkId'
      // Связь со справочником переезжает вместе с именем: иначе после обмена
      // неделями визит достался бы другому брату или никому.
      | 'visitingSpeakerId'
      // Тема специальной речи — это и есть её название; без неё отметка
      // «специальная» переехала бы на неделю пустой.
      | 'partTitle'
      | 'specialTalk'
    >;
    const take = (a: Assignment): TalkFields => ({
      talkExchangeId: a.talkExchangeId,
      publisherId: a.publisherId,
      speakerName: a.speakerName,
      speakerCongregation: a.speakerCongregation,
      publicTalkId: a.publicTalkId,
      visitingSpeakerId: a.visitingSpeakerId,
      partTitle: a.partTitle,
      specialTalk: a.specialTalk,
    });
    const put = (a: Assignment, f: TalkFields) => {
      const changed =
        a.publisherId !== f.publisherId ||
        a.speakerName !== f.speakerName ||
        a.speakerCongregation !== f.speakerCongregation ||
        a.publicTalkId !== f.publicTalkId ||
        a.visitingSpeakerId !== f.visitingSpeakerId ||
        a.specialTalk !== f.specialTalk;
      Object.assign(a, f);
      if (changed && a.status === AssignmentStatus.PUBLISHED) {
        a.changedSincePublish = true;
      }
    };

    const fromSource = take(source);
    const fromTarget = take(target);
    put(target, fromSource);
    put(
      source,
      dto.mode === 'swap'
        ? fromTarget
        : {
            talkExchangeId: null,
            publisherId: null,
            speakerName: null,
            speakerCongregation: null,
            visitingSpeakerId: null,
            publicTalkId: null,
            partTitle: null,
            specialTalk: false,
          },
    );

    await this.repo.save([source, target]);
    // In the journal of changes: the swap is seen, and who did it (L6).
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'assignment',
      entityId: target.id,
      action: 'UPDATE' as never,
      subjectId: target.publisherId ?? null,
      detail: {
        from: dto.sourceWeekStartDate,
        to: dto.targetWeekStartDate,
      },
    });
    // The other brother went the other way: his line is his own (R-05).
    if (dto.mode === 'swap') {
      await this.auditLog.logEvent({
        tenantId: congregationId,
        entityType: 'assignment',
        entityId: source.id,
        action: 'UPDATE' as never,
        subjectId: source.publisherId ?? null,
        detail: {
          from: dto.targetWeekStartDate,
          to: dto.sourceWeekStartDate,
        },
      });
    }
    await this.talkExchange.moveWeekEntries(congregationId, [
      ...(sourceEntry
        ? [{ entry: sourceEntry, toWeek: dto.targetWeekStartDate }]
        : []),
      ...(targetEntry && dto.mode === 'swap'
        ? [{ entry: targetEntry, toWeek: dto.sourceWeekStartDate }]
        : []),
    ]);
    // Each line now shows the entry that came with it; a line from before
    // the link existed gets one.
    await this.talkExchange.syncProgramToJournal(
      congregationId,
      dto.sourceWeekStartDate,
    );
    await this.talkExchange.syncProgramToJournal(
      congregationId,
      dto.targetWeekStartDate,
    );
    for (const week of [dto.sourceWeekStartDate, dto.targetWeekStartDate])
      await followSecondPrayer(
        this.repo,
        this.auditLog,
        congregationId,
        week,
        'talk',
      );
    return { source, target };
  }

  async remove(
    congregationId: string,
    id: string,
    opts: { retroactive?: boolean; user?: FreezeUser } = {},
  ): Promise<void> {
    const existing = await this.getById(congregationId, id);
    if (existing.deletedAt) {
      return;
    }
    const { retroactive } = await this.freeze.assertWritable(
      congregationId,
      [
        {
          weekStartDate: existing.weekStartDate,
          eventType: existing.eventType,
        },
      ],
      opts,
    );
    // A published part taken away is news for its brother: marked before it
    // goes, so the notice of the changes finds it (sync audit H2).
    if (
      !retroactive &&
      existing.status === AssignmentStatus.PUBLISHED &&
      !(
        await this.freeze.lockOf(congregationId, {
          weekStartDate: existing.weekStartDate,
          eventType: existing.eventType,
        })
      ).held
    ) {
      await this.repo.update(
        { id, congregationId },
        { changedSincePublish: true },
      );
    }
    await this.repo.softDelete({
      id,
      congregationId,
    });
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'assignment',
      entityId: id,
      action: 'DELETE',
      subjectId: existing.publisherId ?? null,
      detail: {
        weekStartDate: existing.weekStartDate,
        partKey: existing.partKey,
        ...(retroactive ? { retroactive: true } : {}),
      },
    });
    if (retroactive) return;
    // Same for a local-needs topic placed in this part: the part is gone, so
    // the topic was not used, and it belongs back in the plan.
    await this.localNeeds.releaseAssignment(congregationId, id);
    // Deleting the weekend public-talk slot must also clear the "К нам"
    // journal entry — otherwise an accidental pick leaves a ghost record.
    if (existing.partKey === PUBLIC_TALK_PART_KEY) {
      await this.talkExchange.syncProgramToJournal(
        congregationId,
        existing.weekStartDate,
      );
    }
  }

  async restore(
    congregationId: string,
    id: string,
    opts: { retroactive?: boolean; user?: FreezeUser } = {},
  ): Promise<Assignment> {
    const existing = await this.repo.findOne({
      where: {
        id,
        congregationId,
        deletedAt: Not(IsNull()),
      },
      withDeleted: true,
    });
    if (!existing) {
      throw new NotFoundException(`Removed assignment ${id} not found`);
    }
    const { retroactive } = await this.freeze.assertWritable(
      congregationId,
      [
        {
          weekStartDate: existing.weekStartDate,
          eventType: existing.eventType,
        },
      ],
      opts,
    );
    // Given back is given anew: an inactive brother is not put back.
    if (!retroactive)
      await assertAssignable(this.repo.manager, congregationId, [
        existing.publisherId,
        existing.assistantPublisherId,
      ]);
    await this.repo.restore({
      id,
      congregationId,
    });
    const restored = await this.getById(congregationId, id);
    // Its removal was told; its return was not (R-05, 28 December 2026).
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'assignment',
      entityId: id,
      action: 'RESTORE',
      subjectId: restored.publisherId ?? null,
      detail: {
        weekStartDate: restored.weekStartDate,
        partKey: restored.partKey,
        ...(retroactive ? { retroactive: true } : {}),
      },
    });
    // Back in a published meeting: its brother hears he has the part again.
    if (
      !retroactive &&
      restored.status === AssignmentStatus.PUBLISHED &&
      !(
        await this.freeze.lockOf(congregationId, {
          weekStartDate: restored.weekStartDate,
          eventType: restored.eventType,
        })
      ).held
    ) {
      await this.repo.update(
        { id, congregationId },
        { changedSincePublish: true },
      );
      restored.changedSincePublish = true;
    }
    if (!retroactive && restored.partKey === PUBLIC_TALK_PART_KEY) {
      // The line comes back with its own entry, not a bare new one (M7).
      await this.talkExchange.syncProgramToJournal(
        congregationId,
        restored.weekStartDate,
        { speakerChanged: false, lineRestored: true },
      );
      await followSecondPrayer(
        this.repo,
        this.auditLog,
        congregationId,
        restored.weekStartDate,
        'talk',
      );
    }
    return restored;
  }

  /**
   * Bulk-publish one meeting: every draft assignment of the given week +
   * section becomes published. Soft-deleted rows are left untouched, as
   * are already-published and cancelled rows (idempotent by design).
   */
  async publishMeeting(
    congregationId: string,
    weekStartDate: string,
    eventType: EventType,
    notify = true,
    emptySeats?: number,
  ): Promise<{ published: number }> {
    const kind = String(eventType);
    // A meeting already held is published for the record, quietly: telling
    // people now that they «have a part» on a day gone is noise.
    if (notify) {
      const lock = await this.freeze.lockOf(congregationId, {
        weekStartDate,
        eventType: kind,
      });
      if (lock.held) notify = false;
    }
    const isMeeting = kind === 'midweek' || kind === 'weekend';
    // What this press makes known, read BEFORE anything is flipped: the drafts
    // it publishes and the edits it covers. Those people — and nobody else —
    // are the ones to tell. Until 3 October 2026 every assignee of the meeting
    // was re-announced on each publish and a per-person key swallowed the
    // repeat, so adding one part to a published week told either everybody or
    // nobody, depending on who had been told before.
    const toAnnounce =
      notify && isMeeting
        ? await this.repo.find({
            where: [
              {
                congregationId,
                weekStartDate,
                eventType,
                status: AssignmentStatus.DRAFT,
              },
              {
                congregationId,
                weekStartDate,
                eventType,
                changedSincePublish: true,
              },
            ],
            order: { partOrder: 'ASC' },
          })
        : [];

    const result = await this.repo
      .createQueryBuilder()
      .update(Assignment)
      .set({ status: 'published' as AssignmentStatus })
      .where('congregationId = :congregationId', { congregationId })
      .andWhere('weekStartDate = :weekStartDate', { weekStartDate })
      .andWhere('eventType = :eventType', { eventType })
      .andWhere("status = 'draft'")
      .andWhere('deletedAt IS NULL')
      .execute();
    const published = result.affected ?? 0;
    // EVERY PUBLISH IN THE JOURNAL (R-16, 22 November 2026): who made the
    // meeting visible to all, how many parts it made known, whether people
    // were told, and how many places were still empty (as the screen counted
    // them). A press that published nothing is not written.
    if (published > 0) {
      const one = await this.repo.findOne({
        where: { congregationId, weekStartDate, eventType },
        order: { partOrder: 'ASC' },
        select: { id: true },
      });
      if (one) {
        await this.auditLog.logEvent({
          tenantId: congregationId,
          entityType: 'assignment',
          entityId: one.id,
          action: 'PUBLISH',
          detail: {
            publishedParts: published,
            notified: notify,
            ...(typeof emptySeats === 'number' ? { emptySeats } : {}),
          },
        });
      }
    }
    // Publishing covers any pending "changed since publish" flags on this
    // meeting — they are announced below, or deliberately not («не сейчас»).
    await this.repo
      .createQueryBuilder()
      .update(Assignment)
      .set({ changedSincePublish: false })
      .where('congregationId = :congregationId', { congregationId })
      .andWhere('weekStartDate = :weekStartDate', { weekStartDate })
      .andWhere('eventType = :eventType', { eventType })
      .andWhere('changedSincePublish = true')
      .andWhere('deletedAt IS NULL')
      .execute();
    if (notify && isMeeting) {
      // Fire-and-forget: each person learns what they were given, and whoever
      // lost a part they had been told of learns that. Read before
      // publishing: what was a draft is published now.
      for (const r of toAnnounce ?? []) {
        if (r.status === AssignmentStatus.DRAFT) {
          r.status = AssignmentStatus.PUBLISHED;
        }
      }
      void this.announce(congregationId, kind, weekStartDate, toAnnounce);
    }
    return { published };
  }

  /**
   * What the window after an edit shows: who would hear of it, what they would
   * hear, and — if nothing is sent now — on which evening the ladder would say
   * it by itself.
   */
  async pendingNotice(
    congregationId: string,
    weekStartDate: string,
    eventType: EventType,
  ) {
    const kind = String(eventType);
    if (!this.reminders || (kind !== 'midweek' && kind !== 'weekend')) {
      return { meetingDate: null, rows: [], canWait: true, nextWord: null };
    }
    // Nobody is to hear about a meeting already held.
    const lock = await this.freeze.lockOf(congregationId, {
      weekStartDate,
      eventType: kind,
    });
    if (lock.held) {
      return { meetingDate: null, rows: [], canWait: true, nextWord: null };
    }
    return this.reminders.pendingNotice(congregationId, weekStartDate, kind);
  }

  /**
   * Notify the congregation that an already-published meeting was edited.
   * Sends one push naming the changed part titles (when present), then clears
   * the per-assignment "changed since publish" flags for that meeting.
   */
  async notifyChanges(
    congregationId: string,
    weekStartDate: string,
    eventType: EventType,
  ): Promise<{ notified: number }> {
    // Nothing about a meeting already held is news (13 October 2026).
    const lock = await this.freeze.lockOf(congregationId, {
      weekStartDate,
      eventType: String(eventType),
    });
    if (lock.held) {
      // The flags are put away too, so nothing about it waits to be sent.
      await this.repo
        .createQueryBuilder()
        .update(Assignment)
        .set({ changedSincePublish: false })
        .where('congregationId = :congregationId', { congregationId })
        .andWhere('weekStartDate = :weekStartDate', { weekStartDate })
        .andWhere('eventType = :eventType', { eventType })
        .andWhere('changedSincePublish = true')
        .execute();
      return { notified: 0 };
    }
    // Removed parts count too: their brother is told the part is gone.
    const changedRows = await this.repo.find({
      where: {
        congregationId,
        weekStartDate,
        eventType,
        changedSincePublish: true,
      },
      order: { partOrder: 'ASC' },
      withDeleted: true,
    });
    if (changedRows.length === 0) {
      return { notified: 0 };
    }
    const partTitles = changedRows
      .map((a) => a.partTitle?.trim())
      .filter((t): t is string => !!t);
    const parts = partTitles.join(', ');

    await this.repo
      .createQueryBuilder()
      .update(Assignment)
      .set({ changedSincePublish: false })
      .where('congregationId = :congregationId', { congregationId })
      .andWhere('weekStartDate = :weekStartDate', { weekStartDate })
      .andWhere('eventType = :eventType', { eventType })
      .andWhere('changedSincePublish = true')
      .execute();

    const kind = String(eventType);
    if (kind === 'midweek' || kind === 'weekend') {
      // Whoever was given a part hears it, and whoever was told of a part and
      // no longer has it hears that too. Until October 2026 only the NEW
      // assignee was told; the one replaced could arrive prepared for a part
      // given to somebody else.
      // Awaited: the card says «Сообщено» only for what was said. A failure
      // puts the marks back, so the next minute tries again (sync audit L1).
      const ok = await this.announce(
        congregationId,
        kind,
        weekStartDate,
        changedRows,
      );
      if (!ok) {
        await this.repo
          .createQueryBuilder()
          .update(Assignment)
          .set({ changedSincePublish: true })
          .whereInIds(changedRows.map((r) => r.id))
          .execute();
        return { notified: 0 };
      }
    }
    return { notified: changedRows.length };
  }
  /**
   * One press of «сообщить»: the assignments first, then the removals — one
   * after the other, so that what the first remembers is there for the second
   * to read.
   */
  private async announce(
    congregationId: string,
    kind: 'midweek' | 'weekend',
    weekStartDate: string,
    rows: Assignment[],
  ): Promise<boolean> {
    // «You have a part» only for a part that stands; a cancelled or removed
    // one reaches its brother through the removals.
    const ok = await this.notifyAssignees(
      congregationId,
      kind,
      weekStartDate,
      (rows ?? []).filter(
        (r) =>
          !r.deletedAt &&
          r.status !== AssignmentStatus.CANCELLED &&
          r.status !== AssignmentStatus.DRAFT,
      ),
    );
    await this.reminders?.announceRemovals(congregationId, weekStartDate, kind);
    return ok;
  }

  /**
   * Tell each person what THEY were given.
   *
   * The programme used to be announced to the whole congregation — everyone
   * with a phone learned that a schedule existed, and then had to go and look
   * whether any of it concerned them. Now the notification is the answer:
   * whoever has a part hears their own parts, and whoever has none hears
   * nothing at all. That single change is what turns a broadcast into
   * something worth keeping switched on.
   *
   * An assistant counts as an assignee — being someone's reader or partner is
   * an assignment too.
   */
  private async notifyAssignees(
    congregationId: string,
    eventType: 'midweek' | 'weekend',
    weekStartDate: string,
    rows: Assignment[],
  ): Promise<boolean> {
    try {
      const partsByPublisher = new Map<string, Assignment[]>();
      const add = (publisherId: string | null, row: Assignment) => {
        if (!publisherId) return;
        partsByPublisher.set(publisherId, [
          ...(partsByPublisher.get(publisherId) ?? []),
          row,
        ]);
      };
      for (const row of rows) {
        add(row.publisherId, row);
        add(row.assistantPublisherId, row);
      }
      if (partsByPublisher.size === 0) return true;

      const publishers = await this.publishersRepo.find({
        where: {
          congregationId,
          id: In([...partsByPublisher.keys()]),
        },
        select: { id: true, userId: true, firstName: true, lastName: true },
      });
      // Both halves of every pair are among them: each is told whom he works
      // with, as the programme writes the name.
      const nameOf = new Map(
        publishers.map((p) => [
          p.id,
          `${p.lastName ?? ''} ${p.firstName ?? ''}`.trim(),
        ]),
      );
      const userIds = publishers
        .map((p) => p.userId)
        .filter((id): id is string => !!id);
      if (userIds.length === 0) return true;

      const users = await this.repo.manager.find(User, {
        where: { id: In(userIds) },
        select: { id: true, uiLanguage: true },
      });
      const langByUserId = new Map(
        users.map((u) => [u.id, coerceLanguage(u.uiLanguage)]),
      );
      // Who has already been told of which part. A part heard of for the first
      // time is an ASSIGNMENT; one already known and touched again (a new
      // partner, say) is a CHANGE.
      const told =
        (await this.reminders?.toldParts(
          congregationId,
          userIds,
          rows.map((r) => r.id).filter(Boolean),
        )) ?? new Map();
      // A word close to the meeting says how close: the pair has little time
      // left to meet.
      const daysLeft =
        (await this.reminders?.daysUntil(
          congregationId,
          weekStartDate,
          eventType,
        )) ?? null;

      // ONE PRESS, ONE MESSAGE — and the next press is news again.
      //
      // The key used to carry the DAY («changed:2026-10-03»), so a second
      // «сообщить» on the same day for the same person and meeting was read as
      // a repeat and dropped without a trace: assign, take away, assign again —
      // the third never arrived. A press cannot repeat itself anyway: it clears
      // the flags it announced, so the next one finds nothing unless something
      // really changed. The stamp only absorbs a double tap (ten seconds).
      const stamp = Math.floor(Date.now() / 10_000).toString(36);
      const closing = await closingPrayers(this.repo, congregationId, [
        weekStartDate,
      ]);

      for (const publisher of publishers) {
        if (!publisher.userId) continue;
        const mine = partsByPublisher.get(publisher.id) ?? [];
        if (mine.length === 0) continue;
        const lang = langByUserId.get(publisher.userId) ?? DEFAULT_LANGUAGE;
        const fresh = mine.every(
          (m) => !told.has(`${publisher.userId}|${m.id}`),
        );
        const strings = fresh
          ? PUSH_STRINGS[lang].myAssignment
          : PUSH_STRINGS[lang].myAssignmentChanged;
        const meeting = MEETING_NAMES[eventType][lang];
        const range = formatWeekRange(weekStartDate, lang);
        // Each part by the name the digest gives it, with the other half of
        // its pair — and, when the pair is not the one he was told of, that
        // it changed (9 November 2026: both must know of each other to
        // prepare together).
        const names = mine
          .map((m) => {
            const assisting =
              m.assistantPublisherId === publisher.id &&
              m.publisherId !== publisher.id;
            const otherId =
              (assisting ? m.publisherId : m.assistantPublisherId) ?? null;
            const other = otherId ? nameOf.get(otherId) : undefined;
            const was = told.get(`${publisher.userId}|${m.id}`);
            const change = partnerChangeOf(was, {
              type: 'part',
              partnerId: otherId,
            });
            // The second brother for the closing prayer is told what it is,
            // not the song in its title.
            const said = partLabelKey(m, closing);
            const title =
              said === SECOND_PRAYER_LABEL ? '' : (m.partTitle?.trim() ?? '');
            // A part done by two is named by its head only — «Начинайте
            // разговор», not the imported note after it — or the pair would
            // sit at the end of 120 characters, cut off on a locked screen.
            const head =
              otherId || change || assisting
                ? title.split(': ')[0].trim()
                : title;
            // A title cut at 120 characters before 23 November may end in an
            // open bracket («(lmd ур»): it goes before anything is said after it.
            const plain = (head || PART_NAMES[lang][said] || '').replace(
              /\s*\([^)]*$/u,
              '',
            );
            if (!plain) return '';
            // What a student part is given to work on (23 November 2026). Said
            // only where the words before it do not say it already: a lesson
            // the title ends with, a setting the title opens with — read from
            // the title itself, not guessed from its shape (the reviewer's
            // point: a part without a title, or with a short one, lost it).
            const shown = head === title ? title : '';
            const lesson = m.lesson?.trim();
            const study = studyOf(
              {
                type: 'part',
                lesson: lesson && shown.includes(lesson) ? null : m.lesson,
                setting: settingOf(shown) === m.setting ? null : m.setting,
              },
              lang,
            );
            // The speaker who prays himself hears of both, the theme first.
            const also =
              said === TALK_AND_PRAYER_LABEL && title
                ? `, ${PART_NAMES[lang][CLOSING_PRAYER_PART]}`
                : '';
            return (
              withPair(
                plain + also,
                {
                  assistant: assisting,
                  with: other ? [other] : [],
                  partnerChange: change,
                },
                lang,
              ) + study
            );
          })
          .filter((n): n is string => !!n);
        const soon =
          daysLeft !== null && daysLeft >= 0 && daysLeft <= SOON_DAYS
            ? ` — ${whenWord(daysLeft, lang)}`
            : '';
        const body =
          (names.length > 0
            ? strings.body({ meeting, range, parts: joinParts(names) })
            : strings.count({ meeting, range, n: mine.length })) + soon;

        await this.notifications.notify({
          tenantId: congregationId,
          userIds: [publisher.userId],
          title: strings.title,
          body,
          kind: 'schedule',
          // Their own assignment: with no device to take it, it goes by post.
          emailFallback: true,
          key: `schedule:${weekStartDate}:${eventType}:${stamp}:${publisher.userId}`,
          data: {
            type: fresh ? 'schedule_published' : 'schedule_changed',
            eventType,
            weekStartDate,
          },
        });
      }
      // What was just said is remembered, so the evening ladder RECALLS these
      // parts instead of announcing them a second time.
      await this.reminders?.markTold(
        congregationId,
        weekStartDate,
        eventType,
        rows,
      );
      return true;
    } catch (err: any) {
      this.logger.warn(
        `notifyAssignees failed for tenant=${congregationId}: ${
          err?.message ?? err
        }`,
      );
    }
    return false;
  }
}
