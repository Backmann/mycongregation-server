import {
  Optional,
  Inject,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { RestoreOptions, stopIfDryRun } from '../common/restore-dry-run';
import { assertAssignable } from '../common/inactive';
import { InjectRepository } from '@nestjs/typeorm';
import { AuditLogService } from '../audit-log/audit-log.service';
import { Between, In, IsNull, Not, Repository } from 'typeorm';
import { SpecialEvent } from '../entities/special-event.entity';
import { SCHOOL_SYNC, type SchoolSync } from '../pioneer-school/school-sync';
import { Responsibility } from '../entities/responsibility.entity';
import { CreateSpecialEventDto } from './dto/create-special-event.dto';
import { UpdateSpecialEventDto } from './dto/update-special-event.dto';
import { QuerySpecialEventsDto } from './dto/query-special-events.dto';
import { UpdateAccommodationDto } from './dto/update-accommodation.dto';
import {
  CIRCUIT_OVERSEER_VISIT_TYPE,
  CoVisitTemplateService,
} from './co-visit-template.service';
import { CongregationClock } from '../common/congregation-clock.service';
import { mondayOf } from '../common/week';
import { UserRole } from '../common/enums/user-role.enum';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { NARROW_KEEPERS } from './narrow-keepers';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { EventNotificationsService } from './event-notifications.service';
import { MemorialService } from '../memorial/memorial.service';
import { SpecialMeetingService } from '../memorial/special-meeting.service';
import { SPECIAL_MEETING_TYPE } from '../common/week-rules';
import { TalkExchangeService } from '../talk-exchange/talk-exchange.service';
import { settleMeeting } from './meeting-mode';
import { inviteesOf } from './invitations';
import { InvitationsService } from './invitations.service';
import { SchoolAbsencesService } from './school-absences.service';
import {
  GENERAL_CLEANING_TYPE,
  assertEventDates,
  assertEventShape,
  serviceYearOf,
} from './event-shape';
import { refusal } from '../common/errors/refusal';

/** The fields the journal records for an event — the ones a reader can follow. */
const JOURNAL_FIELDS = [
  'title',
  'type',
  'date',
  'endDate',
  'time',
  'timeEnd',
  'address',
  'elsewhere',
  'note',
  'meetingMode',
  'meetingNote',
  'meetingTime',
  'meetingAddress',
  'coWifeComes',
  // Who opened a month to 15 hours for every auxiliary pioneer must be seen
  // (review of 29 November: the switch now has more hands).
  'auxReducedHours',
] as const;

function journalView(e: SpecialEvent): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of JOURNAL_FIELDS) out[f] = e[f] ?? null;
  return out;
}

/** The last day an event covers. */
function lastDay(e: { date: string; endDate?: string | null }): string {
  return e.endDate ?? e.date;
}

import { MeetingMove } from '../entities/meeting-move.entity';
import { MeetingSettings } from '../entities/meeting-settings.entity';
import {
  loadWeekRulesContext,
  rulesFromContext,
} from '../common/week-rules.service';

/** What a keeper's own save answers with: he sees all of it. */
const KEEPER_SEES = { accommodation: true, cleaningDone: true } as const;

@Injectable()
export class SpecialEventsService {
  constructor(
    @InjectRepository(SpecialEvent)
    private readonly specialEventsRepo: Repository<SpecialEvent>,
    private readonly coVisitTemplate: CoVisitTemplateService,
    private readonly auditLog: AuditLogService,
    private readonly clock: CongregationClock,
    // Last on purpose: the spec builds this service positionally.
    @InjectRepository(Responsibility)
    private readonly responsibilities: Repository<Responsibility>,
    /** Tells the congregation. Last, for the same reason. */
    private readonly eventNotifications: EventNotificationsService,
    /** The talk journal follows a circuit visit; see TalkExchangeService. */
    private readonly talkExchange: TalkExchangeService,
    /** The Memorial's places move with it (sync audit M4). */
    @Optional()
    private readonly memorial?: MemorialService,
    /** The pioneer school's absences follow the meeting days (audit M5). */
    @Optional()
    @Inject(SCHOOL_SYNC)
    private readonly schools?: SchoolSync,
    /** Who is invited to an event for the invited only (10 November 2026). */
    @Optional()
    private readonly invitations?: InvitationsService,
    /** The Kingdom Ministry School marks its brothers away (19 November). */
    @Optional()
    private readonly schoolAbsences?: SchoolAbsencesService,
    /** A visit's special meeting follows the visit (R-12). */
    @Optional()
    private readonly specialMeetings?: SpecialMeetingService,
  ) {}

  /**
   * A special meeting is kept through its own endpoints (R-12): saved here it
   * would be announced to everyone and judged by an event's rules.
   */
  private static notSpecialMeeting(event: SpecialEvent): void {
    if (event.type === SPECIAL_MEETING_TYPE) {
      throw new BadRequestException({
        code: 'SPECIAL_MEETING_OWN',
        message: 'A special meeting is changed with the visit it belongs to',
      });
    }
  }

  /**
   * The events this person may see: an event for the invited only to the
   * invited and to those who keep the events (10 November 2026). Those who
   * keep them also learn how many are invited.
   */
  private async visibleTo(
    user: AuthenticatedUser,
    rows: SpecialEvent[],
  ): Promise<SpecialEvent[]> {
    if (!rows.some((e) => inviteesOf(e.type))) return rows;
    const manages = await this.canManage(user);
    const card = this.invitations
      ? await this.invitations.cardOf(user.congregationId, user.id)
      : null;
    const out: SpecialEvent[] = [];
    for (const e of rows) {
      if (!inviteesOf(e.type)) {
        out.push(e);
        continue;
      }
      // `invited`: whether it is this person's own invitation — a keeper
      // sees every such event, but Home and the calendar are about oneself.
      const invited = !!this.invitations?.isFor(e, card);
      if (manages) {
        const count = this.invitations
          ? await this.invitations.invitedCount(e)
          : null;
        out.push(Object.assign(e, { invitedCount: count, invited }));
      } else if (invited) {
        out.push(Object.assign(e, { invited }));
      }
    }
    return out;
  }

  /** The Kingdom Ministry School's absences follow it (19 November 2026). */
  private async absencesFollow(eventId: string): Promise<void> {
    await this.schoolAbsences?.follow(eventId);
  }

  /**
   * A visit, an assembly or the Memorial moves or takes a meeting: the
   * pioneer school's absences are brought in line now, not when the school
   * is next opened. Best effort — the event is saved whatever happens here.
   */
  private async schoolsFollow(tenantId: string): Promise<void> {
    try {
      await this.schools?.resyncUpcoming(tenantId);
    } catch {
      // The night's pass puts it right.
    }
  }

  /** Whether the journal should follow this event: a visit still ahead. */
  private async journalFollows(event: SpecialEvent): Promise<boolean> {
    return (
      event.type === CIRCUIT_OVERSEER_VISIT_TYPE &&
      !(await this.coVisitTemplate.weekIsOver(event))
    );
  }

  private async holds(
    user: AuthenticatedUser,
    types: ResponsibilityType[],
  ): Promise<boolean> {
    const n = await this.responsibilities.count({
      where: {
        congregationId: user.congregationId,
        userId: user.id,
        type: In(types),
      },
    });
    return n > 0;
  }

  /**
   * Plans who does what — the readers of everybody's absences: an
   * administrator, an elder, or anyone holding a responsibility. They pick
   * people for parts, duties and field service, and must know who is away.
   */
  private async plans(user: AuthenticatedUser): Promise<boolean> {
    if (user.role === UserRole.ADMIN || user.role === UserRole.ELDER) {
      return true;
    }
    const n = await this.responsibilities.count({
      where: { congregationId: user.congregationId, userId: user.id },
    });
    return n > 0;
  }

  /** The invited busy between two days — see InvitationsService.busy. */
  async busyFor(
    tenantId: string,
    user: AuthenticatedUser,
    from: string,
    to: string,
  ) {
    if (!this.invitations || !(await this.plans(user))) return [];
    if (to < from) return [];
    return this.invitations.busy(tenantId, from.slice(0, 10), to.slice(0, 10));
  }

  /**
   * WHO KEEPS AN EVENT OF THIS KIND (25 November 2026, R-09): the
   * administrators and the coordinator of the body of elders every kind; the
   * cleaning coordinator the general cleaning and nothing else; since 29
   * November 2026 (Memorial R-40) the service overseer and his assistant the
   * campaign and nothing else — they arrange the congregation's ministry, and
   * the Memorial's campaign task is theirs. `before` is the kind the event has
   * now (null for a new one), `after` the kind it will have: neither may be
   * another's — so nobody turns his own kind into a convention, nor a
   * convention into his own kind to delete it.
   */
  async assertKeeps(
    user: AuthenticatedUser,
    before: string | null | undefined,
    after: string | null | undefined,
  ): Promise<void> {
    if (await this.canManage(user)) return;
    for (const { holders, kind } of NARROW_KEEPERS) {
      const own = (t: string | null | undefined) => t === kind;
      if (
        own(after) &&
        (before === undefined || own(before)) &&
        (await this.holds(user, holders))
      ) {
        return;
      }
    }
    // The refusal names what THIS person keeps. Holding two narrow rights
    // (the cleaning coordinator who is also the service overseer) he keeps
    // two kinds, and either single sentence was half wrong (review of 29
    // November 2026; Lionel 30 November: «самым сильным путём»).
    const kept: string[] = [];
    for (const { holders, kind } of NARROW_KEEPERS) {
      if (await this.holds(user, holders)) kept.push(kind);
    }
    if (kept.length > 1) {
      throw new ForbiddenException(
        refusal(
          'EVENT_KINDS_ONLY',
          `Keeps these kinds of event only: ${kept.join(', ')}.`,
          { kinds: kept },
        ),
      );
    }
    if (kept[0] === 'campaign') {
      throw new ForbiddenException(
        refusal(
          'EVENT_CAMPAIGN_ONLY',
          'The service overseer keeps the campaign only.',
        ),
      );
    }
    throw new ForbiddenException(
      refusal(
        'EVENT_GENERAL_CLEANING_ONLY',
        'The cleaning coordinator keeps the general cleaning only.',
      ),
    );
  }

  /**
   * «15 ЧАСОВ ПОДСОБНЫМ» — an elder's decision (Lionel, 30 November 2026).
   *
   * The switch on a campaign opens a month to 15 hours for EVERY auxiliary
   * pioneer. The service overseer's assistant keeps campaigns (R-40), and he
   * may be a ministerial servant — who does not decide such things. He keeps
   * the campaign; turning the switch on or off is for an elder or an
   * administrator. Sending the value it already has changes nothing and
   * passes, so an old form that sends every field still saves.
   */
  assertSetsReducedHours(
    user: AuthenticatedUser,
    was: boolean,
    will: boolean,
  ): void {
    if (was === will) return;
    if (user.role === UserRole.ADMIN || user.role === UserRole.ELDER) return;
    throw new ForbiddenException(
      refusal(
        'EVENT_REDUCED_HOURS_ELDERS',
        'Only an elder or an administrator turns 15 hours on or off.',
      ),
    );
  }

  /** Keeps the events — the controller's own guard, asked here for reads. */
  async canManage(user: AuthenticatedUser): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    return this.holds(user, [ResponsibilityType.BODY_COORDINATOR]);
  }

  /**
   * May read where the circuit overseer stays and with whom.
   *
   * A private address, and a family's home. It was sent to every member with
   * every event list — the app only chose not to draw it. The people who need
   * it are those who read or arrange the visit schedule: elders (who can open
   * the schedule), the service overseer and his assistant (who arrange it),
   * the body coordinator (who keeps the event) and administrators.
   */
  async seesAccommodation(user: AuthenticatedUser): Promise<boolean> {
    if (user.role === UserRole.ADMIN || user.role === UserRole.ELDER) {
      return true;
    }
    return this.holds(user, [
      ResponsibilityType.BODY_COORDINATOR,
      ResponsibilityType.SERVICE_OVERSEER,
      ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
    ]);
  }

  /**
   * Sees «Убрано» of a general cleaning and what ran out: those who keep it
   * (R-09, R-12) — administrators, the coordinator of the body, the cleaning
   * coordinator.
   */
  async seesCleaningDone(user: AuthenticatedUser): Promise<boolean> {
    if (await this.canManage(user)) return true;
    return this.holds(user, [ResponsibilityType.CLEANING_COORDINATOR]);
  }

  private async seesFor(
    user: AuthenticatedUser,
  ): Promise<{ accommodation: boolean; cleaningDone: boolean }> {
    return {
      accommodation: await this.seesAccommodation(user),
      cleaningDone: await this.seesCleaningDone(user),
    };
  }

  /**
   * What leaves the server. The undo plan of the visit template is internal
   * bookkeeping for everyone; the accommodation only for those above.
   */
  private present(
    e: SpecialEvent,
    sees: { accommodation: boolean; cleaningDone: boolean },
  ): SpecialEvent {
    const out: Partial<SpecialEvent> & {
      programmeApplied?: { midweek: boolean; weekend: boolean } | null;
    } = { ...e };
    /**
     * What the visit has actually done to each meeting of its week
     * (25 October 2026) — so its page does not promise a service talk for a
     * midweek meeting that was held before the visit was entered. Read from
     * the marks the template leaves per meeting; a visit saved before the
     * marks existed says nothing (null), and the page speaks as it always did.
     */
    if (e.type === CIRCUIT_OVERSEER_VISIT_TYPE) {
      const ops =
        (e.coRevertData as Array<{ op: string; kind?: string }> | null) ?? [];
      const marks = ops.filter((o) => o.op === 'meeting');
      out.programmeApplied =
        marks.length > 0 || ops.length === 0
          ? {
              midweek: marks.some((o) => o.kind === 'midweek'),
              weekend: marks.some((o) => o.kind === 'weekend'),
            }
          : null;
    }
    delete out.coRevertData;
    // What people were told is the messages' own bookkeeping.
    delete out.told;
    delete out.tellChangedAt;
    delete out.tellAsked;
    if (!sees.accommodation) {
      out.coAccommodationAddress = null;
      out.coAccommodationPublisherId = null;
    }
    // «Убрано» and what ran out are for whoever keeps the general cleaning
    // (cleaning R-12); every reader of the event received them — and who
    // pressed it (review of the cleaning section, 6 December 2026).
    if (!sees.cleaningDone) {
      out.cleaningDoneAt = null;
      out.cleaningDoneByUserId = null;
      out.cleaningShortage = null;
    }
    return out as SpecialEvent;
  }

  /**
   * Lists events for the tenant. By default returns only events that have not
   * finished yet (COALESCE(end_date, date) >= today on the congregation's own
   * clock), so a multi-day event stays visible until its last day. Ordered by
   * start date then time. Pass `all=true` to include past events; removed
   * ones (`includeRemoved=true`) only for those who keep the events.
   */
  async findAll(
    tenantId: string,
    query: QuerySpecialEventsDto,
    user?: AuthenticatedUser,
  ): Promise<SpecialEvent[]> {
    const qb = this.specialEventsRepo
      .createQueryBuilder('e')
      .where('e.congregation_id = :tenantId', { tenantId });

    // The bin is the keeper's tool. Anyone else asking for it gets the list
    // without it, as if they had not asked.
    if (
      query.includeRemoved === 'true' &&
      (!user || (await this.canManage(user)))
    ) {
      qb.withDeleted();
    }

    if (query.since) {
      // Everything from that date on, past and future — narrower than «all»,
      // wider than «only what is still ahead».
      qb.andWhere('COALESCE(e.end_date, e.date) >= :since', {
        since: query.since,
      });
    } else if (query.all !== 'true') {
      // The congregation's own day. The timezone used to be written in here
      // as a string, which is right for Ahlen and wrong for anyone else — and
      // no guard caught it, because it is not the `toISOString().slice()`
      // spelling the guard was looking for.
      const today = await this.clock.todayFor(tenantId);
      qb.andWhere('COALESCE(e.end_date, e.date) >= :today', { today });
    }

    qb.orderBy('e.date', 'ASC').addOrderBy('e.time', 'ASC');
    const rows = await qb.getMany();
    if (!user) return rows;
    const sees = await this.seesFor(user);
    // A special meeting is seen by all from the moment it is entered — its
    // day, hour and place, as the Memorial's (special-events R-13, Lionel
    // 10 December 2026); only its programme waits for publication.
    return (await this.visibleTo(user, rows)).map((e) => this.present(e, sees));
  }

  /** How many this kind of event would invite on this day. */
  async invitedCountFor(
    tenantId: string,
    type: string,
    date: string,
  ): Promise<{ count: number }> {
    const count =
      (await this.invitations?.invitedCount({
        congregationId: tenantId,
        type,
        date,
      })) ?? 0;
    return { count };
  }

  async findOne(tenantId: string, id: string): Promise<SpecialEvent> {
    const event = await this.specialEventsRepo
      .createQueryBuilder('e')
      .withDeleted()
      .where('e.congregation_id = :tenantId', { tenantId })
      .andWhere('e.id = :id', { id })
      .getOne();

    if (!event) {
      throw new NotFoundException('Special event not found');
    }
    return event;
  }

  /**
   * «Убрано» after a general cleaning (cleaning R-12, 5 December 2026), with
   * what ran out — said by whoever keeps the general cleaning (R-09): the
   * cleaning coordinator, the coordinator of the body, an administrator.
   * From its first day until two weeks after its last.
   */
  async markCleaningDone(
    tenantId: string,
    id: string,
    dto: { done: boolean; shortage?: string | null },
    user: AuthenticatedUser,
  ): Promise<SpecialEvent> {
    const event = await this.specialEventsRepo.findOne({
      where: { congregationId: tenantId, id },
    });
    if (!event || event.type !== GENERAL_CLEANING_TYPE) {
      throw new NotFoundException(
        refusal('CLEANING_NOT_GENERAL', 'Not a general cleaning'),
      );
    }
    await this.assertKeeps(user, GENERAL_CLEANING_TYPE, GENERAL_CLEANING_TYPE);
    const today = await this.clock.todayFor(tenantId);
    const first = String(event.date).slice(0, 10);
    const last = String(event.endDate ?? event.date).slice(0, 10);
    const until = new Date(`${last}T00:00:00Z`);
    until.setUTCDate(until.getUTCDate() + 14);
    if (today < first || today > until.toISOString().slice(0, 10)) {
      throw new BadRequestException(
        refusal(
          'CLEANING_DONE_OUT_OF_TIME',
          'It can be marked from its day until two weeks after',
        ),
      );
    }
    const before = {
      done: !!event.cleaningDoneAt,
      shortage: event.cleaningShortage ?? null,
    };
    if (dto.done) {
      event.cleaningDoneAt = event.cleaningDoneAt ?? new Date();
      event.cleaningDoneByUserId = event.cleaningDoneByUserId ?? user.id;
      if (dto.shortage !== undefined) {
        const note = dto.shortage?.trim();
        event.cleaningShortage = note ? note : null;
      }
    } else {
      event.cleaningDoneAt = null;
      event.cleaningDoneByUserId = null;
      event.cleaningShortage = null;
    }
    const saved = await this.specialEventsRepo.save(event);
    await this.auditLog.logUpdate({
      tenantId,
      entityType: 'special_event',
      entityId: saved.id,
      actorUserId: user.id,
      before,
      after: {
        done: !!saved.cleaningDoneAt,
        shortage: saved.cleaningShortage ?? null,
      },
      fields: ['done', 'shortage'],
    });
    return saved;
  }

  /** One event as this person may read it; a removed one only for keepers. */
  async findOneFor(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<SpecialEvent> {
    const event = await this.findOne(tenantId, id);
    if (event.deletedAt && !(await this.canManage(user))) {
      throw new NotFoundException('Special event not found');
    }
    // Not invited: as if there were no such event.
    const [shown] = await this.visibleTo(user, [event]);
    if (!shown) throw new NotFoundException('Special event not found');
    return this.present(shown, await this.seesFor(user));
  }

  /**
   * One circuit visit to a week. A second one would lay the template on the
   * same meetings twice — two service talks, the study hidden twice — and
   * which of them «the visit» is would depend on the order of a list.
   */
  private async assertVisitWeekFree(
    tenantId: string,
    date: string,
    exceptId?: string,
  ) {
    const week = mondayOf(date);
    const visits = await this.specialEventsRepo.find({
      where: {
        congregationId: tenantId,
        type: CIRCUIT_OVERSEER_VISIT_TYPE,
        deletedAt: IsNull(),
        ...(exceptId ? { id: Not(exceptId) } : {}),
      },
    });
    if (visits.some((v) => mondayOf(v.date) === week)) {
      throw new ConflictException({
        code: 'CO_VISIT_WEEK_TAKEN',
        message: 'This week already has a circuit overseer visit',
      });
    }
  }

  /**
   * The Memorial is held once a year: a second one in the same service year
   * is a mistake, and every screen that asks «which Memorial» would pick
   * one of the two by chance. It also needs its hour — without it nobody
   * can be reminded (the reminder is sent for a time, not a day).
   */
  private async assertMemorial(
    tenantId: string,
    next: { type?: string | null; date: string; time?: string | null },
    exceptId?: string,
  ) {
    if (next.type !== 'memorial') return;
    // The hour may come later (27 November 2026): it is often not known
    // weeks ahead. Reminders go by the day; the words say «время сообщим
    // позже»; the body coordinator gets a task to fill it in
    // (tasks/memorial-details.service.ts).
    const others = await this.specialEventsRepo.find({
      where: {
        congregationId: tenantId,
        type: 'memorial',
        deletedAt: IsNull(),
        ...(exceptId ? { id: Not(exceptId) } : {}),
      },
    });
    const year = serviceYearOf(next.date);
    if (others.some((o) => serviceYearOf(o.date) === year)) {
      throw new ConflictException({
        code: 'EVENT_MEMORIAL_TAKEN',
        message: 'This service year already has a Memorial',
      });
    }
    // Its places are kept by the week, not by the year: two Memorials of
    // two service years in the week of 1 September would share one set of
    // places (independent review, 17 December 2026). One Memorial a week.
    const week = mondayOf(next.date);
    if (others.some((o) => mondayOf(String(o.date)) === week)) {
      throw new ConflictException({
        code: 'EVENT_MEMORIAL_TAKEN',
        message: 'This week already has a Memorial',
      });
    }
  }

  /**
   * An event that keeps the meeting «with changes» (another hour or place)
   * may not lie on a meeting moved for that week — its old day or its new
   * one (5 November 2026). The move already says the hour and the place;
   * two sources for one meeting would leave everyone guessing. The move
   * refuses the same the other way round (MOVE_CHANGED_EVENT_DAY).
   */
  private async assertNoMovedMeetingUnder(
    tenantId: string,
    e: {
      meetingMode?: string | null;
      meetingTime?: string | null;
      meetingAddress?: string | null;
      date: string;
      endDate?: string | null;
    },
    ignoreEventId?: string,
  ): Promise<void> {
    if (e.meetingMode !== 'changed') return;
    if (!e.meetingTime?.trim() && !e.meetingAddress?.trim()) return;
    const from = e.date;
    const to = e.endDate ?? e.date;
    const m = this.specialEventsRepo.manager;
    // A spec's hand-made repository has no manager — and no moves; the
    // database test test/db/meeting-move-guards.db-spec.ts holds the real one.
    if (typeof m?.getRepository !== 'function') return;
    const moves = await m.getRepository(MeetingMove).find({
      where: {
        congregationId: tenantId,
        weekStartDate: Between(mondayOf(from), mondayOf(to)),
      },
    });
    if (moves.length === 0) return;
    const ctx = await loadWeekRulesContext(
      m.getRepository(MeetingSettings),
      this.specialEventsRepo,
      tenantId,
    );
    for (const mv of moves) {
      const kind = mv.eventType;
      // The meeting's day without the move: what the move is «from».
      const usual = rulesFromContext(
        {
          ...ctx,
          changed: ctx.changed.filter((x) => x.id !== ignoreEventId),
          moves: (ctx.moves ?? []).filter((x) => x.id !== mv.id),
        },
        mv.weekStartDate,
      ).dateOf(kind);
      const live = rulesFromContext(ctx, mv.weekStartDate).moveOf(kind);
      if (!live) continue;
      for (const day of [mv.date, usual]) {
        if (day && day >= from && day <= to) {
          throw new ConflictException({
            code: 'EVENT_MEETING_MOVED',
            message:
              'The meeting of that day is moved for the week; change the move instead',
            params: { date: day },
          });
        }
      }
    }
  }

  async create(
    tenantId: string,
    dto: CreateSpecialEventDto,
    user?: AuthenticatedUser,
  ): Promise<SpecialEvent> {
    oneOther(dto);
    // A special meeting is made with its visit, through its own door (R-12).
    if (dto.type === SPECIAL_MEETING_TYPE) {
      throw new BadRequestException({
        code: 'SPECIAL_MEETING_OWN',
        message: 'A special meeting is changed with the visit it belongs to',
      });
    }
    if (user) {
      await this.assertKeeps(user, undefined, dto.type ?? null);
      this.assertSetsReducedHours(user, false, dto.auxReducedHours === true);
    }
    assertEventDates(dto, null);
    assertEventShape(dto, null);
    await this.assertMemorial(tenantId, dto);
    if (dto.type === CIRCUIT_OVERSEER_VISIT_TYPE) {
      await this.assertVisitWeekFree(tenantId, dto.date);
    }
    await assertAssignable(this.specialEventsRepo.manager, tenantId, [
      dto.coAccommodationPublisherId,
    ]);
    const event = this.specialEventsRepo.create({
      ...dto,
      // An older client sends only the name: a name written down means she
      // comes, as the migration read the visits already there.
      coWifeComes:
        dto.type === CIRCUIT_OVERSEER_VISIT_TYPE &&
        (dto.coWifeComes ?? !!dto.coWifeName?.trim()),
      congregationId: tenantId,
      // Only a campaign gives the auxiliary pioneers 15 hours.
      auxReducedHours: dto.type === 'campaign' && dto.auxReducedHours === true,
      // Only the Memorial is «elsewhere»: any other event says its address.
      elsewhere: dto.type === 'memorial' && dto.elsewhere === true,
      // Told once it settles (event-notifications.service.ts, tellSettled).
      tellChangedAt: new Date(),
    });
    Object.assign(
      event,
      settleMeeting(
        {
          type: event.type,
          meetingMode: 'usual',
          meetingNote: null,
          meetingTime: null,
          meetingAddress: null,
          replacesMeeting: false,
        },
        dto,
      ),
    );
    await this.assertNoMovedMeetingUnder(tenantId, event);
    const saved = await this.specialEventsRepo.save(event);
    await this.auditLog.logCreate({
      tenantId,
      entityType: 'special_event',
      entityId: saved.id,
      after: journalView(saved),
    });
    // A new Memorial starts with empty places: a removed one's leftovers in
    // the week give way (R-44, 17 December 2026). After its own journal
    // line, so the journal reads in order.
    if (saved.type === 'memorial') {
      await this.memorial?.clearLeftovers(tenantId, mondayOf(saved.date), {
        newEventId: saved.id,
      });
    }
    // A visit entered for the record — its week already held — changes
    // nothing: the template never touches a week that is over. Nor is it
    // told: that, too, is only for what is ahead.
    const applied = await this.coVisitTemplate.apply(saved);
    if (await this.journalFollows(applied)) {
      await this.talkExchange.circuitVisitApplied(
        tenantId,
        mondayOf(applied.date),
      );
    }
    await this.schoolsFollow(tenantId);
    await this.absencesFollow(applied.id);
    return this.present(applied, KEEPER_SEES);
  }

  /**
   * Changes an event.
   *
   * WHEN AN EVENT IS OVER it is history, and what defines it — its days and
   * its kind — stays as it was: a circuit visit moved out of a week that was
   * held would take the overseer's talks out of the programme that was
   * actually given. Its note, place and links can still be put right.
   *
   * A VISIT THAT MOVES takes its programme with it. The template's changes
   * were laid on the week of the old date and stayed there when the date
   * changed — the old week kept the service talk with the study hidden, the
   * new week got nothing. Now the old week is given back first, and the new
   * one gets the template (as far as its programme exists; the rest comes
   * when it is loaded). The same when an event becomes, or stops being, a
   * visit.
   */
  async update(
    tenantId: string,
    id: string,
    asked: UpdateSpecialEventDto,
    user?: AuthenticatedUser,
  ): Promise<SpecialEvent> {
    // «Сообщить всем об этой правке» is about the message, not the event.
    const { tell, ...dto } = asked;
    oneOther(dto);
    const event = await this.findOne(tenantId, id);
    if (event.deletedAt) {
      throw new NotFoundException('Special event not found');
    }
    SpecialEventsService.notSpecialMeeting(event);
    // A row stored as the word before this: read as what it means, so its
    // own form sent back unchanged is not a change of kind (a past event
    // would refuse it, EVENT_PAST_LOCKED).
    oneOther(event);
    if (user) {
      await this.assertKeeps(
        user,
        event.type ?? null,
        dto.type !== undefined ? dto.type : event.type,
      );
      if (dto.auxReducedHours !== undefined) {
        this.assertSetsReducedHours(
          user,
          !!event.auxReducedHours,
          !!dto.auxReducedHours,
        );
      }
    }
    await assertAssignable(
      this.specialEventsRepo.manager,
      tenantId,
      [dto.coAccommodationPublisherId],
      [event.coAccommodationPublisherId],
    );
    const today = await this.clock.todayFor(tenantId);

    const nextDate = dto.date ?? event.date;
    const nextEnd = dto.endDate !== undefined ? dto.endDate : event.endDate;
    const nextType = dto.type !== undefined ? dto.type : event.type;

    const datesChanged =
      nextDate !== event.date || (nextEnd ?? null) !== (event.endDate ?? null);
    const typeChanged = (nextType ?? null) !== (event.type ?? null);
    const meeting = settleMeeting({ ...event, type: nextType }, dto);
    await this.assertNoMovedMeetingUnder(
      tenantId,
      { ...meeting, date: nextDate, endDate: nextEnd },
      event.id,
    );
    // Whether the meeting was held is history too: attendance was counted by
    // it. The hour, the place and the words can still be put right.
    const modeChanged = meeting.meetingMode !== (event.meetingMode ?? 'usual');
    // The day the visit moved the midweek meeting to is history as well
    // (24 October 2026, events audit M2): changed afterwards, the attendance
    // counted on the Tuesday no longer had a meeting to belong to and fell
    // out of S-3 and S-10.
    const midweekDayChanged =
      dto.coMidweekDow !== undefined &&
      (dto.coMidweekDow ?? null) !== (event.coMidweekDow ?? null);

    if (
      lastDay(event) < today &&
      (datesChanged || typeChanged || modeChanged || midweekDayChanged)
    ) {
      throw new BadRequestException({
        code: 'EVENT_PAST_LOCKED',
        message:
          'An event that is over keeps its days, its kind and whether the meeting was held; only its note, place and links can change',
      });
    }
    if (datesChanged && lastDay({ date: nextDate, endDate: nextEnd }) < today) {
      throw new BadRequestException({
        code: 'EVENT_MOVED_INTO_PAST',
        message: 'An event cannot be moved into the past',
      });
    }
    assertEventDates(
      { type: nextType, date: nextDate, endDate: nextEnd },
      event,
    );
    assertEventShape({ ...event, ...dto }, event);
    // Its special meeting must stay inside the visit's days (R-12): moved
    // first, or removed — never left behind.
    if (datesChanged) {
      await this.specialMeetings?.assertVisitDays(
        tenantId,
        event.id,
        nextDate,
        nextEnd ?? nextDate,
      );
    }
    const nextTime = dto.time !== undefined ? dto.time : event.time;
    const memorialTouched =
      nextType === 'memorial' &&
      (typeChanged ||
        // Any new day, not only a new week: inside the week of 1 September
        // a day can cross into another service year (review, 17.12.2026).
        nextDate !== event.date ||
        (nextTime ?? null) !== (event.time ?? null));
    if (memorialTouched) {
      await this.assertMemorial(
        tenantId,
        { type: nextType, date: nextDate, time: nextTime },
        event.id,
      );
    }

    const weekChanged = mondayOf(nextDate) !== mondayOf(event.date);
    const templateMoves =
      (weekChanged || typeChanged) &&
      (event.type === CIRCUIT_OVERSEER_VISIT_TYPE ||
        nextType === CIRCUIT_OVERSEER_VISIT_TYPE);
    if (
      nextType === CIRCUIT_OVERSEER_VISIT_TYPE &&
      (weekChanged || typeChanged)
    ) {
      await this.assertVisitWeekFree(tenantId, nextDate, event.id);
    }

    // Whether there is anything to tell is seen when it settles: the event is
    // compared with what people were last told, not with the save before.
    await this.eventNotifications.touch(event.id, tell === true);

    const prevName = this.coVisitTemplate.displayName(event);
    const before = journalView(event);
    const memorialFromWeek =
      event.type === 'memorial' ? mondayOf(event.date) : null;

    // Where the visit stood, for the journal: the entry of the old week
    // moves with the visit, or goes when the event stops being one.
    const wasVisit = event.type === CIRCUIT_OVERSEER_VISIT_TYPE;
    const oldWeek = mondayOf(event.date);
    const oldWeekGivenBack =
      templateMoves && !(await this.coVisitTemplate.weekIsOver(event));
    if (oldWeekGivenBack) {
      // Gives the old week back — sets coRevertData to null on `event`.
      await this.coVisitTemplate.revert(event);
    }

    // An older client knows only the name and sends it with every save: a
    // name GIVEN means she comes, a name TAKEN AWAY that she does not; the
    // same name sent again changes nothing — or an old phone saving the
    // accommodation would bring back a wife who stays at home (review,
    // 18 November 2026). A newer client says so itself.
    const hadName = !!event.coWifeName?.trim();
    Object.assign(event, dto, meeting);
    // Only the Memorial is «elsewhere» — a type changed away drops it.
    if (event.type !== 'memorial') event.elsewhere = false;
    if (
      dto.coWifeComes === undefined &&
      dto.coWifeName !== undefined &&
      !!dto.coWifeName?.trim() !== hadName
    )
      event.coWifeComes = !!dto.coWifeName?.trim();
    if (event.type !== CIRCUIT_OVERSEER_VISIT_TYPE) event.coWifeComes = false;
    if (event.type !== 'campaign') event.auxReducedHours = false;
    // «Убрано» belongs to the cleaning that was held. Moved to a day not yet
    // come, or no longer a general cleaning, the mark would say that what has
    // not happened is done (review of the cleaning section, 6 December 2026).
    // A longer cleaning that has begun keeps it.
    const doneDropped =
      !!event.cleaningDoneAt &&
      (event.type !== GENERAL_CLEANING_TYPE ||
        (datesChanged && String(nextDate).slice(0, 10) > today));
    const doneBefore = {
      done: !!event.cleaningDoneAt,
      shortage: event.cleaningShortage ?? null,
    };
    if (doneDropped) {
      event.cleaningDoneAt = null;
      event.cleaningDoneByUserId = null;
      event.cleaningShortage = null;
    }
    const saved = await this.specialEventsRepo.save(event);
    await this.eventNotifications.touch(event.id, tell === true, true);
    await this.auditLog.logUpdate({
      tenantId,
      entityType: 'special_event',
      entityId: saved.id,
      before,
      after: journalView(saved),
      fields: [...JOURNAL_FIELDS],
    });
    if (doneDropped) {
      await this.auditLog.logUpdate({
        tenantId,
        entityType: 'special_event',
        entityId: saved.id,
        actorUserId: user?.id,
        before: doneBefore,
        after: { done: false, shortage: null },
        fields: ['done', 'shortage'],
      });
    }

    // Another event turned into the Memorial starts with empty places, as a
    // new one does (R-44).
    if (saved.type === 'memorial' && !memorialFromWeek) {
      await this.memorial?.clearLeftovers(tenantId, mondayOf(saved.date), {
        newEventId: saved.id,
      });
    }
    // The Memorial moved to another week: its places, and the brothers in
    // them, go with it (sync audit M4, Lionel 24 October 2026).
    if (
      memorialFromWeek &&
      saved.type === 'memorial' &&
      mondayOf(saved.date) !== memorialFromWeek
    ) {
      await this.memorial?.moveDuties(
        tenantId,
        memorialFromWeek,
        mondayOf(saved.date),
        { movedEventId: saved.id },
      );
    }

    if (templateMoves) {
      const applied = await this.coVisitTemplate.apply(saved);
      if (wasVisit && oldWeekGivenBack) {
        if (applied.type === CIRCUIT_OVERSEER_VISIT_TYPE) {
          await this.talkExchange.circuitVisitMoved(
            tenantId,
            oldWeek,
            mondayOf(applied.date),
            prevName,
            applied.id,
          );
        } else {
          await this.talkExchange.circuitVisitRemoved(
            tenantId,
            oldWeek,
            prevName,
            applied.id,
          );
        }
      }
      if (await this.journalFollows(applied)) {
        await this.talkExchange.circuitVisitApplied(
          tenantId,
          mondayOf(applied.date),
        );
      }
      await this.schoolsFollow(tenantId);
      await this.absencesFollow(applied.id);
      return this.present(applied, KEEPER_SEES);
    }
    if (!(await this.coVisitTemplate.weekIsOver(saved))) {
      // Saving a visit offers its week the template again. A meeting that has
      // it is not touched a second time; one loaded since gets it; and a slot
      // left from before the overseer had it to himself is put right — so
      // «open the visit and save» is how a week is mended, by hand, today.
      if (saved.type === CIRCUIT_OVERSEER_VISIT_TYPE) {
        await this.coVisitTemplate.apply(saved);
      }
      await this.coVisitTemplate.syncSpeaker(saved, prevName);
    }
    // Another overseer's name on the same visit: the slot now carries it,
    // and the journal entry and the card follow.
    if (await this.journalFollows(saved)) {
      await this.talkExchange.circuitVisitApplied(
        tenantId,
        mondayOf(saved.date),
        prevName,
      );
    }
    await this.schoolsFollow(tenantId);
    await this.absencesFollow(saved.id);
    return this.present(saved, KEEPER_SEES);
  }

  /**
   * Where the circuit overseer stays — the one part of a visit the visit
   * schedule arranges. The service overseer and his assistant plan the visit
   * but do not keep the events, so the whole-event edit refused them and the
   * schedule's «who hosts» could not be saved by the very people it is for.
   */
  async updateAccommodation(
    tenantId: string,
    id: string,
    dto: UpdateAccommodationDto,
  ): Promise<SpecialEvent> {
    const event = await this.findOne(tenantId, id);
    if (event.deletedAt || event.type !== CIRCUIT_OVERSEER_VISIT_TYPE) {
      throw new NotFoundException('Circuit overseer visit not found');
    }
    await assertAssignable(
      this.specialEventsRepo.manager,
      tenantId,
      [dto.coAccommodationPublisherId],
      [event.coAccommodationPublisherId],
    );
    const host = event.coAccommodationPublisherId;
    const address = event.coAccommodationAddress;
    if (dto.coAccommodationPublisherId !== undefined) {
      event.coAccommodationPublisherId = dto.coAccommodationPublisherId;
    }
    if (dto.coAccommodationAddress !== undefined) {
      event.coAccommodationAddress = dto.coAccommodationAddress;
    }
    const saved = await this.specialEventsRepo.save(event);
    // The address is somebody's home: that it changed, never what it is.
    const moved = (address ?? null) !== (saved.coAccommodationAddress ?? null);
    await this.auditLog.logUpdate({
      tenantId,
      entityType: 'special_event',
      entityId: saved.id,
      subjectId: saved.coAccommodationPublisherId ?? host ?? null,
      before: {
        coAccommodationPublisherId: host ?? null,
        coAccommodationAddress: null,
      },
      after: {
        coAccommodationPublisherId: saved.coAccommodationPublisherId ?? null,
        coAccommodationAddress: moved ? '<redacted>' : null,
      },
      fields: ['coAccommodationPublisherId', 'coAccommodationAddress'],
    });
    return this.present(saved, KEEPER_SEES);
  }

  /**
   * Removes an event into the bin.
   *
   * A coming visit takes its programme changes with it. One that is over is
   * history and is not removed at all — except by an administrator putting
   * right an entry made by mistake, and then only the entry goes: the
   * programme of a week that was held stays as it was given.
   */
  async remove(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    const event = await this.findOne(tenantId, id);
    SpecialEventsService.notSpecialMeeting(event);
    await this.assertKeeps(user, event.type ?? null, event.type ?? null);
    // Already removed: nothing to do. Before, a second DELETE wrote the
    // journal again and could send «cancelled» to everyone a second time.
    if (event.deletedAt) return;
    const today = await this.clock.todayFor(tenantId);
    const over = lastDay(event) < today;
    if (over && user.role !== UserRole.ADMIN) {
      throw new ForbiddenException({
        code: 'EVENT_PAST_ADMIN_ONLY',
        message:
          'An event that is over is history; only an administrator can remove it',
      });
    }
    if (!over) await this.eventNotifications.touch(event.id);
    if (!over && !(await this.coVisitTemplate.weekIsOver(event))) {
      await this.coVisitTemplate.revert(event);
      if (event.type === CIRCUIT_OVERSEER_VISIT_TYPE) {
        await this.talkExchange.circuitVisitRemoved(
          tenantId,
          mondayOf(event.date),
          this.coVisitTemplate.displayName(event),
          event.id,
        );
      }
    }
    await this.auditLog.logEvent({
      tenantId,
      entityType: 'special_event',
      entityId: id,
      action: 'DELETE',
      detail: { title: event.title, date: event.date },
    });
    await this.specialEventsRepo.softDelete({ id, congregationId: tenantId });
    if (!over) await this.eventNotifications.touch(id, false, true);
    // Its special meeting goes with it, and comes back with it (R-12).
    await this.specialMeetings?.followVisit(tenantId, id, true);
    await this.schoolsFollow(tenantId);
    await this.absencesFollow(id);
  }

  async restore(
    tenantId: string,
    id: string,
    user?: AuthenticatedUser,
    opts?: RestoreOptions,
  ): Promise<SpecialEvent> {
    const found = await this.findOne(tenantId, id);
    if (found.type === SPECIAL_MEETING_TYPE && this.specialMeetings) {
      // The journal's «Вернуть» on a special meeting (R-12): its own
      // restore, its own checks — never the event's announcement. Brought
      // back only by those who write it (review of R-12: this door also
      // lets in the keepers of narrow kinds of event).
      if (
        user &&
        user.role !== UserRole.ADMIN &&
        !(await this.holds(user, [
          ResponsibilityType.BODY_COORDINATOR,
          ResponsibilityType.BODY_COORDINATOR_ASSISTANT,
        ]))
      ) {
        throw new ForbiddenException(
          refusal(
            'NEEDS_RESPONSIBILITY',
            'Only those who write the meeting bring it back.',
          ),
        );
      }
      await this.specialMeetings.assertRestorable(tenantId, id);
      stopIfDryRun(opts);
      await this.specialMeetings.restore(tenantId, id, user?.id);
      return this.present(await this.findOne(tenantId, id), KEEPER_SEES);
    }
    if (user) {
      await this.assertKeeps(user, found.type ?? null, found.type ?? null);
    }
    if (found.type === CIRCUIT_OVERSEER_VISIT_TYPE && found.deletedAt) {
      await this.assertVisitWeekFree(tenantId, found.date, found.id);
    }
    // A removed Memorial comes back only where no other one stands: the same
    // rule as creating one (independent review, 17 December 2026 — restore
    // skipped it, and two live Memorials could share one set of places).
    if (found.type === 'memorial' && found.deletedAt) {
      await this.assertMemorial(tenantId, found, found.id);
    }
    stopIfDryRun(opts);
    if (found.deletedAt) await this.eventNotifications.touch(id);
    await this.specialEventsRepo.restore({ id, congregationId: tenantId });
    if (found.deletedAt) await this.eventNotifications.touch(id, false, true);
    if (found.deletedAt)
      await this.specialMeetings?.followVisit(
        tenantId,
        id,
        false,
        found.deletedAt,
      );
    const event = await this.findOne(tenantId, id);
    const applied = await this.coVisitTemplate.apply(event);
    if (await this.journalFollows(applied)) {
      await this.talkExchange.circuitVisitApplied(
        tenantId,
        mondayOf(applied.date),
      );
    }
    if (found.deletedAt) {
      // The journal says it came back (3 December 2026), as it said it went.
      await this.auditLog.logEvent({
        tenantId,
        entityType: 'special_event',
        entityId: id,
        action: 'RESTORE',
        detail: { title: applied.title, date: applied.date },
      });
    }
    await this.schoolsFollow(tenantId);
    await this.absencesFollow(applied.id);
    return this.present(applied, KEEPER_SEES);
  }
}

/**
 * «Другое» is ONE thing (1 December 2026, events review): the app saves it as
 * no kind at all, and the API also took the word 'other' and stored it — two
 * spellings of one answer, and every reader would have to know both. The
 * word is turned into no kind before anything reads it.
 */
function oneOther(dto: { type?: string | null }): void {
  if (dto.type === 'other') dto.type = null;
}
