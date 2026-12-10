import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import { InjectRepository } from '@nestjs/typeorm';
import {
  And,
  Between,
  IsNull,
  LessThan,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
import { CleaningAssignment } from '../entities/cleaning-assignment.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { Publisher } from '../entities/publisher.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { CleaningSlotType } from '../common/enums/cleaning-slot-type.enum';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { UserRole } from '../common/enums/user-role.enum';
import { SetCleaningSlotDto } from './dto/set-cleaning-slot.dto';
import { PlanThoroughDto } from './dto/plan-thorough.dto';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { refusal } from '../common/errors/refusal';
import { Congregation } from '../entities/congregation.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { MeetingAttendanceService } from '../meeting-attendance/meeting-attendance.service';
import {
  DEFAULT_CONGREGATION_TIMEZONE,
  todayIn,
} from '../common/congregation-clock';
import type { SupportedLanguage } from '../common/i18n/supported-languages';
import { FillCleaningDto } from './dto/fill-cleaning.dto';
import { MarkThoroughDoneDto } from './dto/mark-thorough-done.dto';
import { SpecialEvent } from '../entities/special-event.entity';
import { GeneralCover, generalWeeks } from './general-cover';
import { DoneBy, whoMarked } from './who-marked';
import { GENERAL_CLEANING_TYPE } from '../special-events/event-shape';

/** How far ahead «Заполнить квартал» reaches (cleaning R-05). */
export const FILL_WEEKS = 13;
/** An empty week this close is the coordinator's to do (cleaning R-05). */
const GAP_HORIZON_WEEKS = 3;
/** The group is asked to choose its day this long before its week (R-03). */
export const PICK_LEAD_DAYS = 7;
/** «Убрано» can be said until this long after the week began (R-06). */
const DONE_WINDOW_DAYS = 14;

const LOCALE: Record<SupportedLanguage, string> = {
  ru: 'ru-RU',
  de: 'de-DE',
  en: 'en-GB',
};

/** The words of «the day is chosen / changed / taken off» (cleaning R-03). */
const DAY_WORDS: Record<
  SupportedLanguage,
  {
    title: string;
    set: (when: string) => string;
    changed: (when: string) => string;
    cleared: string;
    windows: (list: string) => string;
  }
> = {
  ru: {
    title: 'Еженедельная уборка зала',
    set: (w) => `Ваша группа убирает зал: ${w}.`,
    changed: (w) => `День уборки изменён: ${w}.`,
    cleared: 'День уборки снят — он будет выбран заново.',
    windows: (l) => ` Окна: ${l}.`,
  },
  en: {
    title: 'Weekly cleaning of the hall',
    set: (w) => `Your group cleans the hall: ${w}.`,
    changed: (w) => `The cleaning day has changed: ${w}.`,
    cleared: 'The cleaning day was taken off — it will be chosen again.',
    windows: (l) => ` Windows: ${l}.`,
  },
  de: {
    title: 'Wöchentliche Reinigung des Saals',
    set: (w) => `Ihre Gruppe reinigt den Saal: ${w}.`,
    changed: (w) => `Der Reinigungstag wurde geändert: ${w}.`,
    cleared: 'Der Reinigungstag wurde entfernt — er wird neu gewählt.',
    windows: (l) => ` Fenster: ${l}.`,
  },
};

/** One week of the «Заполнить квартал» preview. */
export interface FillWeek {
  weekStartDate: string;
  /** Null: no meeting that week (a convention), nothing to clean after. */
  afterMeeting: { serviceGroupId: string | null; existing: boolean } | null;
  thorough: { serviceGroupId: string | null; existing: boolean };
  /** A general cleaning covers the week: no weekly cleaning (R-11). */
  general: GeneralCover | null;
}

/** What waits for this person in the cleaning (cleaning R-03, R-05). */
export interface CleaningWaiting {
  /** His group's weekly cleaning still without a day, which he may choose. */
  pickDay: { weekStartDate: string } | null;
  /** Empty weeks soon, for the coordinator: how many and the first one. */
  gaps: { count: number; first: string } | null;
  /**
   * No general cleaning before the Memorial (within eight weeks of it), or
   * none in the coming year — for the coordinator (R-13). `before` is the
   * Memorial's day, null when the year rule spoke.
   */
  generalMissing: { before: string | null } | null;
}

/** A row as the screens get it: who said «Убрано», by name (R-14). */
export type CleaningRowOut = CleaningAssignment & { doneBy: DoneBy | null };

export interface CleaningWeek {
  assignments: CleaningRowOut[];
  /** Round-robin hint for the after-meeting slot (the "next group in turn"). */
  suggestedAfterMeetingGroupId: string | null;
}

@Injectable()
export class CleaningService {
  private readonly logger = new Logger(CleaningService.name);

  constructor(
    @InjectRepository(CleaningAssignment)
    private readonly repo: Repository<CleaningAssignment>,
    @InjectRepository(ServiceGroup)
    private readonly groupRepo: Repository<ServiceGroup>,
    @InjectRepository(Publisher)
    private readonly publisherRepo: Repository<Publisher>,
    @InjectRepository(Responsibility)
    private readonly responsibilityRepo: Repository<Responsibility>,
    private readonly auditLog: AuditLogService,
    @InjectRepository(Congregation)
    private readonly congregationRepo: Repository<Congregation>,
    private readonly notifications: NotificationsService,
    private readonly meetingAttendance: MeetingAttendanceService,
    @InjectRepository(SpecialEvent)
    private readonly events: Repository<SpecialEvent>,
  ) {}

  /** The weeks a general cleaning covers, from one Monday to another. */
  coveredWeeks(
    congregationId: string,
    fromWeek: string,
    toWeek: string,
  ): Promise<Map<string, GeneralCover>> {
    return generalWeeks(this.events, congregationId, fromWeek, toWeek);
  }

  async getWeek(
    congregationId: string,
    weekStart: string,
  ): Promise<CleaningWeek> {
    const rows = await this.repo.find({
      where: { congregationId, weekStartDate: weekStart },
      order: { slotType: 'ASC' },
    });
    const suggestedAfterMeetingGroupId =
      await this.suggestNextAfterMeetingGroup(congregationId, weekStart);
    return {
      assignments: await this.withDoneBy(congregationId, rows),
      suggestedAfterMeetingGroupId,
    };
  }

  /**
   * Every cleaning row in a span of weeks, in ONE query.
   *
   * No round-robin hint here, deliberately. The hint answers «whose turn is it
   * next», which is a question for the person ASSIGNING a group on one week —
   * and it costs a query of its own per week, which is exactly what asking
   * week by week already costs the schedule screen today.
   *
   * `weekEnd` is EXCLUSIVE, as everywhere else in this API.
   */
  async getRange(
    congregationId: string,
    weekStart: string,
    weekEnd: string,
  ): Promise<CleaningRowOut[]> {
    if (weekEnd <= weekStart) {
      throw new BadRequestException(
        refusal('SPAN_INVALID', 'weekEnd must be after weekStart.'),
      );
    }
    const rows = await this.repo.find({
      where: {
        congregationId,
        weekStartDate: And(MoreThanOrEqual(weekStart), LessThan(weekEnd)),
      },
      order: { weekStartDate: 'ASC', slotType: 'ASC' },
    });
    return this.withDoneBy(congregationId, rows);
  }

  /** Each row with who said «Убрано» (R-14): the coordinator reads it. */
  private async withDoneBy(
    congregationId: string,
    rows: CleaningAssignment[],
  ): Promise<CleaningRowOut[]> {
    const by = await whoMarked(this.repo.manager, congregationId, rows);
    return rows.map((r) => Object.assign(r, { doneBy: by.get(r.id) ?? null }));
  }

  /** Groups of a congregation, soft-deleted excluded, ordered by name. */
  private orderedGroups(congregationId: string): Promise<ServiceGroup[]> {
    return this.groupRepo.find({
      where: { congregationId },
      order: { name: 'ASC' },
    });
  }

  /**
   * The group that should clean after meetings this week, following the
   * rotation: the group right after whoever did it most recently. If nothing
   * has been assigned before (or the prior group no longer exists), the first
   * group is suggested. Null when the congregation has no groups.
   */
  async suggestNextAfterMeetingGroup(
    congregationId: string,
    weekStart: string,
  ): Promise<string | null> {
    const groups = await this.orderedGroups(congregationId);
    if (groups.length === 0) return null;

    const prior = await this.repo.findOne({
      where: {
        congregationId,
        slotType: CleaningSlotType.AFTER_MEETING,
        weekStartDate: LessThan(weekStart),
      },
      order: { weekStartDate: 'DESC' },
    });

    if (!prior || !prior.serviceGroupId) return groups[0].id;
    const idx = groups.findIndex((g) => g.id === prior.serviceGroupId);
    if (idx === -1) return groups[0].id;
    return groups[(idx + 1) % groups.length].id;
  }

  /** Deduplicated, ascending window numbers; null when empty or not given. */
  private static normalizeWindows(
    windows: number[] | null | undefined,
  ): number[] | null {
    if (!windows || windows.length === 0) return null;
    return [...new Set(windows)].sort((a, b) => a - b);
  }

  async setSlot(
    congregationId: string,
    dto: SetCleaningSlotDto,
  ): Promise<CleaningAssignment> {
    // The general cleaning is an event now (25 November 2026, special-events
    // R-09): an app not yet updated is told where it went.
    if (dto.slotType === CleaningSlotType.GENERAL) {
      throw new BadRequestException(
        refusal(
          'CLEANING_GENERAL_IS_EVENT',
          'The general cleaning is kept in the events now.',
        ),
      );
    }
    const isThorough = dto.slotType === CleaningSlotType.THOROUGH;
    const serviceGroupId = dto.serviceGroupId ?? null;
    const windows = isThorough
      ? CleaningService.normalizeWindows(dto.windows)
      : null;

    const existing = await this.repo.findOne({
      where: {
        congregationId,
        weekStartDate: dto.weekStartDate,
        slotType: dto.slotType,
      },
    });

    if (existing) {
      // A different group means the previously agreed day no longer applies.
      if (isThorough && existing.serviceGroupId !== serviceGroupId) {
        existing.thoroughPlannedAt = null;
        // Nor is another group's «done» this one's (review, 5 December 2026).
        existing.doneAt = null;
        existing.doneByUserId = null;
        existing.shortage = null;
      }
      const previousGroupId = existing.serviceGroupId ?? null;
      existing.serviceGroupId = serviceGroupId;
      existing.windows = windows;
      const updated = await this.repo.save(existing);
      await this.auditLog.logUpdate({
        tenantId: congregationId,
        entityType: 'cleaning',
        entityId: updated.id,
        before: { serviceGroupId: previousGroupId },
        after: { serviceGroupId: updated.serviceGroupId ?? null },
        fields: ['serviceGroupId'],
      });
      return updated;
    }

    const row = this.repo.create({
      congregationId,
      weekStartDate: dto.weekStartDate,
      slotType: dto.slotType,
      serviceGroupId,
      windows,
    });
    const created = await this.repo.save(row);
    await this.auditLog.logCreate({
      tenantId: congregationId,
      entityType: 'cleaning',
      entityId: created.id,
      after: {
        weekStartDate: created.weekStartDate,
        slotType: created.slotType,
        serviceGroupId: created.serviceGroupId ?? null,
      },
    });
    return created;
  }

  /**
   * Set (or clear, with plannedAt = null) the day the assigned group plans to
   * do the weekly thorough cleaning. Allowed for admins, holders of the
   * cleaning_coordinator responsibility, and the overseer of the assigned
   * group — the person who actually knows when the group is available.
   */
  async planThorough(
    congregationId: string,
    dto: PlanThoroughDto,
    user: AuthenticatedUser,
  ): Promise<CleaningAssignment> {
    const slot = await this.repo.findOne({
      where: {
        congregationId,
        weekStartDate: dto.weekStartDate,
        slotType: CleaningSlotType.THOROUGH,
      },
    });
    if (!slot || !slot.serviceGroupId) {
      throw new NotFoundException(
        'No thorough cleaning assignment with a group for this week',
      );
    }

    const plannedAt = dto.plannedAt ? new Date(dto.plannedAt) : null;
    CleaningService.assertInsideWeek(plannedAt, dto.weekStartDate);
    // A week with a general cleaning has no weekly one to plan (R-11).
    if (
      plannedAt &&
      (
        await this.coveredWeeks(
          congregationId,
          dto.weekStartDate,
          dto.weekStartDate,
        )
      ).size
    ) {
      throw new BadRequestException(
        refusal(
          'CLEANING_COVERED_BY_GENERAL',
          'This week has a general cleaning; the weekly one is part of it',
        ),
      );
    }

    const allowed = await this.canPlanThorough(
      congregationId,
      slot.serviceGroupId,
      user,
    );
    if (!allowed) {
      throw new ForbiddenException(
        refusal(
          'CLEANING_PLAN_FORBIDDEN',
          'Only the cleaning coordinator or the overseer of the assigned group can plan it',
        ),
      );
    }

    const before = slot.thoroughPlannedAt
      ? new Date(slot.thoroughPlannedAt).toISOString()
      : null;
    slot.thoroughPlannedAt = plannedAt;
    const saved = await this.repo.save(slot);
    const after = plannedAt ? plannedAt.toISOString() : null;
    if (before === after) return saved;

    // Who chose the day, and when, is written down (cleaning R-04): five days
    // chosen on the live site had left no trace at all.
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'cleaning',
      entityId: saved.id,
      actorUserId: user.id,
      before: { thoroughPlannedAt: before },
      after: { thoroughPlannedAt: after },
      fields: ['thoroughPlannedAt'],
    });
    // The day is saved; a notification that fails must not turn that into
    // an error the person retries (review, 5 December 2026).
    try {
      await this.tellGroupOfDay(congregationId, saved, before, plannedAt);
    } catch (err) {
      this.logger.error(
        `cleaning day notice failed for tenant=${congregationId}`,
        err as Error,
      );
    }
    return saved;
  }

  /**
   * The whole group hears the day the moment it is chosen, changed or taken
   * off (cleaning R-03). Until 5 December 2026 nothing came until two hours
   * before — the day lived only on the screen of whoever chose it.
   * A day already past is history being written down, not news.
   */
  private async tellGroupOfDay(
    congregationId: string,
    slot: CleaningAssignment,
    before: string | null,
    plannedAt: Date | null,
  ): Promise<void> {
    if (!slot.serviceGroupId) return;
    const now = new Date();
    if (plannedAt && plannedAt.getTime() < now.getTime()) return;
    if (!plannedAt && before && new Date(before).getTime() < now.getTime())
      return;
    const cong = await this.congregationRepo.findOne({
      where: { id: congregationId },
      select: { id: true, timezone: true },
    });
    const timeZone = cong?.timezone || DEFAULT_CONGREGATION_TIMEZONE;
    const members = await this.publisherRepo.find({
      where: { congregationId, serviceGroupId: slot.serviceGroupId },
      select: { id: true, userId: true },
    });
    const userIds = members
      .map((m) => m.userId)
      .filter((id): id is string => !!id);
    if (userIds.length === 0) return;
    const windows = slot.windows ?? [];
    await this.notifications.notify({
      tenantId: congregationId,
      userIds,
      text: (l) => {
        const w = DAY_WORDS[l];
        if (!plannedAt) return { title: w.title, body: w.cleared };
        const when = CleaningService.whenWords(plannedAt, timeZone, l);
        const head = before ? w.changed(when) : w.set(when);
        return {
          title: w.title,
          body: windows.length ? head + w.windows(windows.join(', ')) : head,
        };
      },
      kind: 'cleaning_weekly_day',
      // Each change is news of its own — the same day set again after it was
      // taken off too (review, 5 December 2026), so the moment is in the key.
      key: `cleaning_day:${slot.id}:${new Date(slot.updatedAt ?? Date.now()).getTime()}:${plannedAt ? plannedAt.toISOString() : 'none'}`,
      data: { type: 'cleaning_weekly_day', weekStart: slot.weekStartDate },
      emailFallback: true,
    });
  }

  /** «вс, 13 декабря, 15:00» in the reader's language and the hall's time. */
  static whenWords(
    at: Date,
    timeZone: string,
    lang: SupportedLanguage,
  ): string {
    const day = at.toLocaleDateString(LOCALE[lang], {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'long',
    });
    const time = at.toLocaleTimeString(LOCALE[lang], {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `${day}, ${time}`;
  }

  /**
   * Set (or clear) the date and time of the GENERAL (annual) cleaning for the
   * given week. Congregation-wide, so only admins and the cleaning
   * coordinator may plan it. The datetime is stored in the same
   * thoroughPlannedAt column on the general row (per-row semantics: for
   * THOROUGH — the group-agreed day, for GENERAL — the congregation-wide
   * date/time driving the 2h-before push to everyone).
   */
  /**
   * The date and time of the general cleaning were set here until 25
   * November 2026; it is an event since (special-events R-09). The route
   * stays only to tell an app not yet updated where it went.
   */
  // eslint-disable-next-line @typescript-eslint/require-await
  async planGeneral(
    _congregationId: string,
    _dto: PlanThoroughDto,
    _user: AuthenticatedUser,
  ): Promise<CleaningAssignment> {
    throw new BadRequestException(
      refusal(
        'CLEANING_GENERAL_IS_EVENT',
        'The general cleaning is kept in the events now.',
      ),
    );
  }

  /** A week is named by its Monday, as a plain date and nothing else. */
  private static assertMonday(date: string): void {
    const ok =
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      new Date(`${date}T00:00:00Z`).getUTCDay() === 1;
    if (!ok) {
      throw new BadRequestException(
        refusal('CLEANING_NOT_MONDAY', 'A week is given by its Monday'),
      );
    }
  }

  /** Throws if the planned datetime falls outside the assignment week. */
  private static assertInsideWeek(
    plannedAt: Date | null,
    weekStartDate: string,
  ): void {
    if (!plannedAt) return;
    const weekStart = new Date(`${weekStartDate}T00:00:00Z`);
    const weekEnd = new Date(weekStart);
    weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
    // Local wall-clock times land within a day of the UTC week bounds.
    const slack = 24 * 60 * 60 * 1000;
    if (
      plannedAt.getTime() < weekStart.getTime() - slack ||
      plannedAt.getTime() >= weekEnd.getTime() + slack
    ) {
      throw new BadRequestException(
        refusal(
          'CLEANING_OUTSIDE_WEEK',
          'plannedAt must fall inside the assignment week',
        ),
      );
    }
  }

  private async canPlanThorough(
    congregationId: string,
    serviceGroupId: string,
    user: AuthenticatedUser,
  ): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;

    const holdsResponsibility = await this.responsibilityRepo.count({
      where: {
        congregationId,
        userId: user.id,
        type: ResponsibilityType.CLEANING_COORDINATOR,
      },
    });
    if (holdsResponsibility > 0) return true;

    // The overseer of the group and his assistant (cleaning R-02): with the
    // overseer away, the group had nobody who could choose its day.
    const group = await this.groupRepo.findOne({
      where: { id: serviceGroupId, congregationId },
    });
    const leaders = [
      group?.overseerPublisherId,
      group?.assistantPublisherId,
    ].filter((x): x is string => !!x);
    if (leaders.length === 0) return false;

    const myPublisher = await this.publisherRepo.findOne({
      where: { congregationId, userId: user.id },
    });
    return !!myPublisher && leaders.includes(myPublisher.id);
  }

  /** Clearing is idempotent — removing a non-existent slot is a no-op. */
  async clearSlot(
    congregationId: string,
    weekStartDate: string,
    slotType: CleaningSlotType,
  ): Promise<void> {
    // Who was cleaning that week goes into the journal before the row goes.
    // The row itself is not worth keeping — the week and the slot identify it
    // completely, so it can be written again from these three facts — but
    // without them a cleared week is simply a blank nobody can explain.
    const existing = await this.repo.findOne({
      where: { congregationId, weekStartDate, slotType },
    });
    await this.repo.delete({ congregationId, weekStartDate, slotType });
    if (existing) {
      await this.auditLog.logEvent({
        tenantId: congregationId,
        entityType: 'cleaning',
        entityId: existing.id,
        action: 'DELETE',
        detail: {
          weekStartDate,
          slotType,
          serviceGroupId: existing.serviceGroupId ?? null,
        },
      });
    }
  }

  /**
   * «Убрано» — or taken back (cleaning R-14, 10 December 2026; was R-06).
   * The overseer of the group or his assistant says it — the ones who answer
   * for the cleaning; the coordinator and an administrator too, after a word
   * with the group. The rest of the group sees it, and presses nothing. With
   * it, what ran out, for the coordinator to see. From the first day of the
   * week until two weeks after: not before the cleaning could have been, not
   * a year later.
   */
  async markThoroughDone(
    congregationId: string,
    dto: MarkThoroughDoneDto,
    user: AuthenticatedUser,
  ): Promise<CleaningAssignment> {
    CleaningService.assertMonday(dto.weekStartDate);
    const slot = await this.repo.findOne({
      where: {
        congregationId,
        weekStartDate: dto.weekStartDate,
        slotType: CleaningSlotType.THOROUGH,
      },
    });
    if (!slot || !slot.serviceGroupId) {
      throw new NotFoundException(
        refusal(
          'CLEANING_NOT_ASSIGNED',
          'No weekly cleaning with a group for this week',
        ),
      );
    }
    if (
      !(await this.canPlanThorough(congregationId, slot.serviceGroupId, user))
    ) {
      throw new ForbiddenException(
        refusal(
          'CLEANING_DONE_FORBIDDEN',
          "Only the group's overseer, his assistant or the coordinator can say it is done",
        ),
      );
    }
    const today = await this.todayOf(congregationId);
    if (
      today < dto.weekStartDate ||
      today > addDays(dto.weekStartDate, DONE_WINDOW_DAYS)
    ) {
      throw new BadRequestException(
        refusal(
          'CLEANING_DONE_OUT_OF_TIME',
          'It can be marked from the first day of the week until two weeks after',
        ),
      );
    }
    const before = {
      done: !!slot.doneAt,
      shortage: slot.shortage ?? null,
    };
    if (dto.done) {
      slot.doneAt = slot.doneAt ?? new Date();
      slot.doneByUserId = slot.doneByUserId ?? user.id;
      // A second «done» without a note keeps the note somebody left.
      if (dto.shortage !== undefined) {
        const note = dto.shortage?.trim();
        slot.shortage = note ? note : null;
      }
    } else {
      slot.doneAt = null;
      slot.doneByUserId = null;
      slot.shortage = null;
    }
    const saved = await this.repo.save(slot);
    // logUpdate writes nothing when nothing changed.
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'cleaning',
      entityId: saved.id,
      actorUserId: user.id,
      before,
      after: { done: !!saved.doneAt, shortage: saved.shortage ?? null },
      fields: ['done', 'shortage'],
    });
    return saved;
  }

  private async todayOf(congregationId: string): Promise<string> {
    const cong = await this.congregationRepo.findOne({
      where: { id: congregationId },
      select: { id: true, timezone: true },
    });
    return todayIn(new Date(), cong?.timezone || DEFAULT_CONGREGATION_TIMEZONE);
  }

  /**
   * «Заполнить квартал» — what it WOULD write (cleaning R-05). Each slot
   * keeps its own turn: the group after the one that had it last, in the
   * order of the groups' names, as the one-week hint has always counted.
   * A week already filled is shown as it is and only moves the turn on; a
   * week without meetings (a convention) gets nobody after meetings.
   */
  async fillPreview(
    congregationId: string,
    from: string,
    weeks = FILL_WEEKS,
  ): Promise<FillWeek[]> {
    CleaningService.assertMonday(from);
    const groups = await this.orderedGroups(congregationId);
    const span = Array.from({ length: weeks }, (_, i) => addDays(from, i * 7));
    const rows = await this.repo.find({
      where: {
        congregationId,
        weekStartDate: And(
          MoreThanOrEqual(from),
          LessThan(addDays(from, weeks * 7)),
        ),
      },
    });
    const turn = async (slotType: CleaningSlotType) => {
      const prior = await this.repo.findOne({
        where: {
          congregationId,
          slotType,
          weekStartDate: LessThan(from),
          serviceGroupId: Not(IsNull()),
        },
        order: { weekStartDate: 'DESC' },
      });
      let idx = prior
        ? groups.findIndex((g) => g.id === prior.serviceGroupId)
        : -1;
      return {
        next(): string | null {
          if (groups.length === 0) return null;
          idx = (idx + 1) % groups.length;
          return groups[idx].id;
        },
        saw(groupId: string | null) {
          const i = groups.findIndex((g) => g.id === groupId);
          if (i !== -1) idx = i;
        },
      };
    };
    const after = await turn(CleaningSlotType.AFTER_MEETING);
    const weekly = await turn(CleaningSlotType.THOROUGH);
    const covered = await this.coveredWeeks(
      congregationId,
      from,
      addDays(from, (weeks - 1) * 7),
    );
    const out: FillWeek[] = [];
    for (const week of span) {
      // A row without a group is an empty week too (review, 5 December 2026).
      const has = (t: CleaningSlotType) =>
        rows.find(
          (r) =>
            r.weekStartDate === week && r.slotType === t && r.serviceGroupId,
        );
      const gatherings = await this.meetingAttendance.gatheringsForWeek(
        congregationId,
        week,
      );
      const meetings = gatherings.some(
        (g) => g.kind === 'midweek' || g.kind === 'weekend',
      );
      const a = has(CleaningSlotType.AFTER_MEETING);
      let afterMeeting: FillWeek['afterMeeting'];
      if (a) {
        after.saw(a.serviceGroupId);
        afterMeeting = { serviceGroupId: a.serviceGroupId, existing: true };
      } else if (!meetings) {
        afterMeeting = null;
      } else {
        afterMeeting = { serviceGroupId: after.next(), existing: false };
      }
      const t = has(CleaningSlotType.THOROUGH);
      const general = covered.get(week) ?? null;
      let thorough: FillWeek['thorough'];
      if (general && !t) {
        // Covered by the general cleaning: nobody, and the turn stays.
        thorough = { serviceGroupId: null, existing: false };
      } else if (t) {
        // A row in a covered week moves no turn: that group cleans nothing.
        if (!general) weekly.saw(t.serviceGroupId);
        thorough = { serviceGroupId: t.serviceGroupId, existing: true };
      } else {
        // Not the group that already cleans after the meetings that week,
        // when there is another (5 December 2026): two cleanings in one week
        // for one group, and none for the next, is the turn gone wrong.
        let g = weekly.next();
        if (g && groups.length > 1 && afterMeeting?.serviceGroupId === g)
          g = weekly.next();
        thorough = { serviceGroupId: g, existing: false };
      }
      out.push({ weekStartDate: week, afterMeeting, thorough, general });
    }
    return out;
  }

  /**
   * Writes what the coordinator kept of the preview — and ONLY into empty
   * weeks: a week somebody filled meanwhile is left as it is and counted.
   */
  async fill(
    congregationId: string,
    dto: FillCleaningDto,
  ): Promise<{ written: number; skipped: number }> {
    let written = 0;
    let skipped = 0;
    const groupIds = new Set(
      (await this.orderedGroups(congregationId)).map((g) => g.id),
    );
    const firstWeek = mondayOf(await this.todayOf(congregationId));
    const lastWeek = addDays(firstWeek, (FILL_WEEKS * 2 - 1) * 7);
    for (const item of dto.items) {
      CleaningService.assertMonday(item.weekStartDate);
      // A past week is not filled from here, nor one half a year away.
      if (item.weekStartDate < firstWeek || item.weekStartDate > lastWeek) {
        throw new BadRequestException(
          refusal('CLEANING_OUTSIDE_WEEK', 'That week cannot be filled here'),
        );
      }
      if (item.slotType === CleaningSlotType.GENERAL) {
        throw new BadRequestException(
          refusal(
            'CLEANING_GENERAL_IS_EVENT',
            'The general cleaning is kept in the events now.',
          ),
        );
      }
      if (!groupIds.has(item.serviceGroupId)) {
        throw new BadRequestException(
          refusal('CLEANING_GROUP_UNKNOWN', 'No such service group'),
        );
      }
      const exists = await this.repo.findOne({
        where: {
          congregationId,
          weekStartDate: item.weekStartDate,
          slotType: item.slotType,
        },
      });
      const coveredWeek =
        item.slotType === CleaningSlotType.THOROUGH &&
        (
          await this.coveredWeeks(
            congregationId,
            item.weekStartDate,
            item.weekStartDate,
          )
        ).size > 0;
      if (exists?.serviceGroupId || coveredWeek) {
        skipped += 1;
        continue;
      }
      try {
        await this.setSlot(congregationId, {
          weekStartDate: item.weekStartDate,
          slotType: item.slotType,
          serviceGroupId: item.serviceGroupId,
        });
        written += 1;
      } catch (err) {
        // Two fills at once: the other one wrote this week first.
        if ((err as { code?: string }).code === '23505') {
          skipped += 1;
          continue;
        }
        throw err;
      }
    }
    return { written, skipped };
  }

  /**
   * What waits in the cleaning for this person (cleaning R-03, R-05), for
   * «Нужно сделать»: his group's weekly cleaning without a day, from a week
   * before it, when he may choose it; and for the coordinator, empty weeks in
   * the next three.
   */
  async waitingFor(
    congregationId: string,
    user: AuthenticatedUser,
    today: string,
  ): Promise<CleaningWaiting> {
    const monday = mondayOf(today);
    const soon = await this.repo.find({
      where: {
        congregationId,
        weekStartDate: And(
          MoreThanOrEqual(monday),
          LessThan(addDays(monday, GAP_HORIZON_WEEKS * 7)),
        ),
      },
    });

    const covered = await this.coveredWeeks(
      congregationId,
      monday,
      addDays(monday, (GAP_HORIZON_WEEKS - 1) * 7),
    );
    let pickDay: CleaningWaiting['pickDay'] = null;
    for (const s of soon) {
      if (covered.has(s.weekStartDate)) continue;
      if (s.slotType !== CleaningSlotType.THOROUGH) continue;
      if (!s.serviceGroupId || s.thoroughPlannedAt) continue;
      // From a week before the week begins until its last day.
      if (today < addDays(s.weekStartDate, -PICK_LEAD_DAYS)) continue;
      if (today > addDays(s.weekStartDate, 6)) continue;
      if (!(await this.isGroupLeader(congregationId, s.serviceGroupId, user)))
        continue;
      if (!pickDay || s.weekStartDate < pickDay.weekStartDate)
        pickDay = { weekStartDate: s.weekStartDate };
    }

    let gaps: CleaningWaiting['gaps'] = null;
    // The coordinator's, not every administrator's (cleaning R-05).
    const coordinates =
      (await this.responsibilityRepo.count({
        where: {
          congregationId,
          userId: user.id,
          type: ResponsibilityType.CLEANING_COORDINATOR,
        },
      })) > 0;
    if (coordinates) {
      const empty: string[] = [];
      for (let i = 0; i < GAP_HORIZON_WEEKS; i++) {
        const week = addDays(monday, i * 7);
        const has = (t: CleaningSlotType) =>
          soon.some(
            (r) =>
              r.weekStartDate === week && r.slotType === t && r.serviceGroupId,
          );
        if (!has(CleaningSlotType.THOROUGH) && !covered.has(week)) {
          empty.push(week);
          continue;
        }
        if (!has(CleaningSlotType.AFTER_MEETING)) {
          const g = await this.meetingAttendance.gatheringsForWeek(
            congregationId,
            week,
          );
          if (g.some((x) => x.kind === 'midweek' || x.kind === 'weekend'))
            empty.push(week);
        }
      }
      if (empty.length) gaps = { count: empty.length, first: empty[0] };
    }
    const generalMissing = coordinates
      ? await this.generalMissing(congregationId, today)
      : null;
    return { pickDay, gaps, generalMissing };
  }

  /**
   * The general cleaning not yet set (cleaning R-13, 5 December 2026). On
   * the live site the only one was «Уборка перед Вечерей» — so the Memorial
   * is what it is set before: within eight weeks of it, with none between
   * today and it, the coordinator is told. And with none at all in the
   * coming year.
   */
  private async generalMissing(
    congregationId: string,
    today: string,
  ): Promise<CleaningWaiting['generalMissing']> {
    const year = addDays(today, 365);
    const memorial = await this.events.findOne({
      where: {
        congregationId,
        type: 'memorial',
        date: Between(today, addDays(today, 8 * 7)),
      },
      order: { date: 'ASC' },
      select: { id: true, date: true },
    });
    // Past ones count too: the cleaning done on Saturday is the cleaning
    // before Thursday's Memorial (review, 5 December 2026).
    const generals = await this.events.find({
      where: {
        congregationId,
        type: GENERAL_CLEANING_TYPE,
        date: Between(addDays(today, -365), year),
      },
      select: { id: true, date: true, endDate: true },
    });
    const lastDay = (g: SpecialEvent) =>
      String(g.endDate ?? g.date).slice(0, 10);
    if (memorial) {
      const m = String(memorial.date).slice(0, 10);
      const from = addDays(m, -8 * 7);
      if (!generals.some((g) => lastDay(g) >= from && lastDay(g) <= m))
        return { before: m };
    }
    // A year gone by with none behind and none ahead.
    if (generals.length === 0) return { before: null };
    return null;
  }

  /** The overseer or the assistant of the group — not the coordinator. */
  private async isGroupLeader(
    congregationId: string,
    serviceGroupId: string,
    user: AuthenticatedUser,
  ): Promise<boolean> {
    const group = await this.groupRepo.findOne({
      where: { id: serviceGroupId, congregationId },
    });
    const leaders = [
      group?.overseerPublisherId,
      group?.assistantPublisherId,
    ].filter((x): x is string => !!x);
    if (!leaders.length) return false;
    const me = await this.publisherRepo.findOne({
      where: { congregationId, userId: user.id },
      select: { id: true },
    });
    return !!me && leaders.includes(me.id);
  }
}

/** dateStr + n days, staying a calendar date. */
function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week of a calendar date. */
function mondayOf(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return addDays(dateStr, -dow);
}
