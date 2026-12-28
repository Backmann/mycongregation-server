import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { assertAssignable } from '../common/inactive';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { PioneerSchool } from '../entities/pioneer-school.entity';
import { PioneerSchoolDay } from '../entities/pioneer-school-day.entity';
import { PioneerSchoolDuty } from '../entities/pioneer-school-duty.entity';
import { PioneerSchoolHelper } from '../entities/pioneer-school-helper.entity';
import { Absence } from '../entities/absence.entity';
import { MeetingAttendanceService } from '../meeting-attendance/meeting-attendance.service';
import { Duty } from '../entities/duty.entity';
import { DutyType } from '../common/enums/duty-type.enum';
import { UserRole } from '../common/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AuditLog } from '../entities/audit-log.entity';
import { mondayOf } from '../common/week';
import { CongregationClock } from '../common/congregation-clock.service';
import {
  DEFAULT_CONGREGATION_TIMEZONE,
  todayIn,
} from '../common/congregation-clock';
import {
  AssignPioneerSchoolDutyDto,
  CreatePioneerSchoolDto,
  CreatePioneerSchoolDutyDto,
  CreatePioneerSchoolHelperDto,
  UpdatePioneerSchoolDayDto,
  UpdatePioneerSchoolDto,
  UpdatePioneerSchoolHelperDto,
} from './dto/pioneer-school.dto';
import { refusal } from '../common/errors/refusal';

/** The roles a school day carries, in the order they are read. */
const AV_SLOT = { dutyType: DutyType.AV, slotIndex: 0 };
const VENTILATION_SLOT = { dutyType: DutyType.VENTILATION, slotIndex: 0 };

/** Every day of a range, inclusive, as calendar dates. */
function datesBetween(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  const end = new Date(`${endDate}T00:00:00Z`);
  const cursor = new Date(`${startDate}T00:00:00Z`);
  // A school is days, not months. The guard is a plain sanity limit so a
  // mistyped year cannot ask the database for thirty thousand rows.
  while (cursor.getTime() <= end.getTime() && out.length < 90) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/** What the journal says of a helper: his name and where he is from. */
function helperSeen(h: PioneerSchoolHelper): Record<string, unknown> {
  return {
    firstName: h.firstName,
    lastName: h.lastName,
    congregationName: h.congregationName ?? null,
    publisherId: h.publisherId ?? null,
  };
}

@Injectable()
export class PioneerSchoolService {
  constructor(
    @InjectRepository(PioneerSchool)
    private readonly schoolsRepo: Repository<PioneerSchool>,
    @InjectRepository(PioneerSchoolDay)
    private readonly daysRepo: Repository<PioneerSchoolDay>,
    @InjectRepository(PioneerSchoolDuty)
    private readonly dutiesRepo: Repository<PioneerSchoolDuty>,
    @InjectRepository(PioneerSchoolHelper)
    private readonly helpersRepo: Repository<PioneerSchoolHelper>,
    @InjectRepository(Absence)
    private readonly absencesRepo: Repository<Absence>,
    private readonly meetingAttendance: MeetingAttendanceService,
    @InjectRepository(Duty)
    private readonly meetingDutiesRepo: Repository<Duty>,
    private readonly auditLog: AuditLogService,
    // Optional so the specs that build this by hand need not carry it.
    @Optional() private readonly clock?: CongregationClock,
  ) {}

  /** The congregation's today; the default zone where no clock was given (specs). */
  private async today(tenantId: string): Promise<string> {
    return this.clock
      ? this.clock.todayFor(tenantId)
      : todayIn(new Date(), DEFAULT_CONGREGATION_TIMEZONE);
  }

  /**
   * Bring every school still to come in line with the meetings (24 October
   * 2026). A school's absences followed the meeting days only when someone
   * opened or edited the school; a circuit overseer's visit that moved the
   * midweek meeting, an assembly, the Memorial or new meeting settings left
   * brothers «away» on the old evening and free on the new one (sync audit
   * M5). Run every night, and when a special event changes.
   */
  async resyncUpcoming(tenantId?: string): Promise<number> {
    const rows = await this.schoolsRepo
      .createQueryBuilder('s')
      .select(['s.id', 's.congregationId', 's.endDate'])
      .where(tenantId ? 's.congregationId = :tenantId' : '1=1', { tenantId })
      .getMany();
    let done = 0;
    for (const school of rows) {
      if (
        String(school.endDate).slice(0, 10) <
        (await this.today(school.congregationId))
      )
        continue;
      try {
        await this.syncAbsencesForSchool(school.congregationId, school.id);
        done += 1;
      } catch {
        // One school that cannot be brought in line does not stop the rest.
      }
    }
    return done;
  }

  /**
   * Only an administrator keeps the schedule — Lionel's decision, and the
   * narrow door is deliberate: this is one person's job at a time.
   *
   * Reading is open to elders as well. They are the ones organising the week,
   * and the sheet goes out to twenty brothers anyway; refusing them a look at
   * what they are about to be sent would be theatre.
   */
  private assertCanEdit(user: AuthenticatedUser): void {
    if (user.role !== UserRole.ADMIN) {
      throw new ForbiddenException(
        refusal('NEEDS_ROLE', 'Only an administrator may edit the school', {
          roles: ['admin'],
        }),
      );
    }
  }

  private assertCanView(user: AuthenticatedUser): void {
    if (user.role === UserRole.ADMIN || user.role === UserRole.ELDER) return;
    throw new ForbiddenException(
      refusal('SCHOOL_FOR_ELDERS', 'The school schedule is for elders'),
    );
  }

  // ---------------------------------------------------------------- schools

  async findAll(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<PioneerSchool[]> {
    this.assertCanView(user);
    return this.schoolsRepo.find({
      where: { congregationId: tenantId },
      // Chronological: a schedule is read forwards, and the school people are
      // asking about is the next one, not the last one.
      order: { startDate: 'ASC' },
    });
  }

  async create(
    tenantId: string,
    dto: CreatePioneerSchoolDto,
    user: AuthenticatedUser,
  ): Promise<PioneerSchool> {
    this.assertCanEdit(user);
    if (dto.endDate < dto.startDate) {
      throw new BadRequestException(
        refusal('END_BEFORE_START', 'endDate is before startDate'),
      );
    }
    const school = await this.schoolsRepo.save(
      this.schoolsRepo.create({
        ...dto,
        congregationId: tenantId,
        microphoneSlots: dto.microphoneSlots ?? 2,
      }),
    );
    await this.reconcile(school);
    await this.auditLog.logCreate({
      tenantId,
      entityType: 'pioneer_school',
      entityId: school.id,
      after: {
        title: school.title,
        startDate: school.startDate,
        endDate: school.endDate,
      },
    });
    return school;
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdatePioneerSchoolDto,
    user: AuthenticatedUser,
  ): Promise<PioneerSchool> {
    this.assertCanEdit(user);
    const school = await this.getSchool(tenantId, id);
    const before = {
      title: school.title,
      startDate: school.startDate,
      endDate: school.endDate,
      hallName: school.hallName,
      microphoneSlots: school.microphoneSlots,
    };
    Object.assign(school, dto);
    if (school.endDate < school.startDate) {
      throw new BadRequestException(
        refusal('END_BEFORE_START', 'endDate is before startDate'),
      );
    }
    const saved = await this.schoolsRepo.save(school);
    await this.reconcile(saved);
    // New dates are new days: their absences now, not when the screen is
    // next opened (sync audit M5).
    await this.syncAbsencesForSchool(tenantId, saved.id);
    await this.auditLog.logUpdate({
      tenantId,
      entityType: 'pioneer_school',
      entityId: saved.id,
      before,
      after: {
        title: saved.title,
        startDate: saved.startDate,
        endDate: saved.endDate,
        hallName: saved.hallName,
        microphoneSlots: saved.microphoneSlots,
      },
      fields: ['title', 'startDate', 'endDate', 'hallName', 'microphoneSlots'],
    });
    return saved;
  }

  async remove(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    this.assertCanEdit(user);
    const school = await this.getSchool(tenantId, id);
    // Its absences go with it (sync audit M6): the days and duties stay
    // behind the hidden school, so the cascade from a duty never fires and
    // every brother on a meeting evening stayed «away» for a school that no
    // longer exists.
    const days = await this.daysRepo.find({ where: { schoolId: id } });
    const duties = days.length
      ? await this.dutiesRepo.find({
          where: { dayId: In(days.map((d) => d.id)) },
        })
      : [];
    if (duties.length) {
      await this.absencesRepo.delete({
        congregationId: tenantId,
        pioneerSchoolDutyId: In(duties.map((d) => d.id)),
      });
    }
    await this.auditLog.logEvent({
      tenantId,
      entityType: 'pioneer_school',
      entityId: id,
      action: 'DELETE',
      detail: { title: school.title },
    });
    await this.schoolsRepo.softDelete(id);
  }

  /**
   * The days and the role rows the school's own settings imply.
   *
   * Adds what is missing and removes only what the settings no longer allow —
   * a day outside the dates, a microphone above the count. Assignments on
   * everything that survives are left exactly as they were: moving the end of
   * a school by a day must not quietly empty the other five.
   */
  private async reconcile(school: PioneerSchool): Promise<void> {
    const wanted = datesBetween(school.startDate, school.endDate);
    const existing = await this.daysRepo.find({
      where: { schoolId: school.id },
    });
    const byDate = new Map(existing.map((d) => [d.date.slice(0, 10), d]));

    const gone = existing.filter((d) => !wanted.includes(d.date.slice(0, 10)));
    if (gone.length > 0) {
      await this.daysRepo.delete({ id: In(gone.map((d) => d.id)) });
    }

    for (const date of wanted) {
      let day = byDate.get(date);
      if (!day) {
        day = await this.daysRepo.save(
          this.daysRepo.create({
            congregationId: school.congregationId,
            schoolId: school.id,
            date,
            startTime: null,
            endTime: null,
          }),
        );
      }
      await this.reconcileDuties(school, day);
    }
  }

  private async reconcileDuties(
    school: PioneerSchool,
    day: PioneerSchoolDay,
  ): Promise<void> {
    const rows = await this.dutiesRepo.find({ where: { dayId: day.id } });
    const has = (dutyType: DutyType, slotIndex: number) =>
      rows.some((r) => r.dutyType === dutyType && r.slotIndex === slotIndex);

    const wanted: { dutyType: DutyType; slotIndex: number }[] = [
      AV_SLOT,
      ...Array.from({ length: school.microphoneSlots }, (_, i) => ({
        dutyType: DutyType.MICROPHONE,
        slotIndex: i,
      })),
      VENTILATION_SLOT,
    ];

    for (const slot of wanted) {
      if (has(slot.dutyType, slot.slotIndex)) continue;
      await this.dutiesRepo.save(
        this.dutiesRepo.create({
          congregationId: school.congregationId,
          dayId: day.id,
          dutyType: slot.dutyType,
          slotIndex: slot.slotIndex,
          customLabel: null,
          helperId: null,
        }),
      );
    }

    // Microphones above the current count go; custom rows are never touched by
    // reconciliation, because nothing in the settings implies them.
    const surplus = rows.filter(
      (r) =>
        r.dutyType === DutyType.MICROPHONE &&
        r.slotIndex >= school.microphoneSlots,
    );
    if (surplus.length > 0) {
      await this.dutiesRepo.delete({ id: In(surplus.map((r) => r.id)) });
    }
  }

  private async getSchool(
    tenantId: string,
    id: string,
  ): Promise<PioneerSchool> {
    const found = await this.schoolsRepo.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!found) throw new NotFoundException('School not found');
    return found;
  }

  // ------------------------------------------------------------- the sheet

  /**
   * Everything one screen and one printed sheet need, in one answer: the
   * school, its days in order, the roles of each day with the names already
   * resolved, and the warnings.
   */
  async getFull(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<{
    school: PioneerSchool;
    days: {
      id: string;
      date: string;
      startTime: string | null;
      endTime: string | null;
      duties: {
        id: string;
        dutyType: DutyType;
        slotIndex: number;
        customLabel: string | null;
        helperId: string | null;
        helperName: string | null;
        helperCongregation: string | null;
        /** He is no longer on the list of brothers, but he is still here. */
        helperRemoved: boolean;
        warnings: string[];
      }[];
    }[];
  }> {
    this.assertCanView(user);
    const school = await this.getSchool(tenantId, id);
    try {
      await this.syncAbsencesForSchool(tenantId, id);
    } catch {
      // A schedule that opens is worth more than a reconciliation that ran.
    }
    const days = await this.daysRepo.find({
      where: { schoolId: school.id },
      order: { date: 'ASC' },
    });
    const duties =
      days.length === 0
        ? []
        : await this.dutiesRepo.find({
            where: { dayId: In(days.map((d) => d.id)) },
          });
    // withDeleted: a brother taken off the list still stands on the days he
    // was given. Dropping him from this map turned his rows into «не
    // назначен» — on screen and on the printed sheet — as if nobody had ever
    // been there, which is the one thing a schedule must not do quietly.
    const helpers = await this.helpersRepo.find({
      where: { congregationId: tenantId },
      withDeleted: true,
    });
    const helperById = new Map(helpers.map((h) => [h.id, h]));
    const warnings = await this.warningsFor(tenantId, days, duties, helpers);

    return {
      school,
      days: days.map((d) => ({
        id: d.id,
        date: d.date.slice(0, 10),
        startTime: d.startTime,
        endTime: d.endTime,
        duties: duties
          .filter((r) => r.dayId === d.id)
          .sort(
            (a, b) =>
              this.order(a.dutyType) - this.order(b.dutyType) ||
              a.slotIndex - b.slotIndex,
          )
          .map((r) => {
            const helper = r.helperId ? helperById.get(r.helperId) : null;
            return {
              id: r.id,
              dutyType: r.dutyType,
              slotIndex: r.slotIndex,
              customLabel: r.customLabel,
              helperId: r.helperId,
              helperName: helper
                ? `${helper.firstName} ${helper.lastName}`.trim()
                : null,
              helperCongregation: helper?.congregationName ?? null,
              helperRemoved: !!helper?.deletedAt,
              warnings: warnings.get(r.id) ?? [],
            };
          }),
      })),
    };
  }

  private order(dutyType: DutyType): number {
    if (dutyType === DutyType.AV) return 0;
    if (dutyType === DutyType.MICROPHONE) return 1;
    if (dutyType === DutyType.VENTILATION) return 2;
    return 3;
  }

  /**
   * What the person filling the sheet cannot see for himself.
   *
   * Never a refusal — the man arranging this knows things the app does not,
   * and a brother may well have arranged to come back early from his trip. But
   * a schedule that quietly puts an absent brother on a microphone is found
   * out on the day, in front of the class.
   *
   *   away            — an absence covering that date
   *   busyAtMeeting   — already on a duty at our own meeting that week
   *   twoMicrophones  — both microphones in one day, which is not possible
   */
  private async warningsFor(
    tenantId: string,
    days: PioneerSchoolDay[],
    duties: PioneerSchoolDuty[],
    helpers: PioneerSchoolHelper[],
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const add = (id: string, w: string) =>
      out.set(id, [...(out.get(id) ?? []), w]);
    if (days.length === 0) return out;

    const ours = helpers.filter((h) => h.publisherId);
    const publisherIds = ours.map((h) => h.publisherId as string);
    const helperByPublisher = new Map(
      ours.map((h) => [h.publisherId as string, h.id]),
    );
    const dateById = new Map(days.map((d) => [d.id, d.date.slice(0, 10)]));

    // Both microphones on one day — the only thing here that is impossible
    // rather than merely awkward.
    const micByDay = new Map<string, Map<string, string[]>>();
    for (const r of duties) {
      if (r.dutyType !== DutyType.MICROPHONE || !r.helperId) continue;
      const perDay = micByDay.get(r.dayId) ?? new Map<string, string[]>();
      perDay.set(r.helperId, [...(perDay.get(r.helperId) ?? []), r.id]);
      micByDay.set(r.dayId, perDay);
    }
    for (const perDay of micByDay.values()) {
      for (const ids of perDay.values()) {
        if (ids.length > 1) ids.forEach((id) => add(id, 'twoMicrophones'));
      }
    }

    if (publisherIds.length === 0) return out;

    // The app's own bookkeeping must not be read back as news.
    //
    // Serving here on our meeting evening WRITES an absence — and that absence
    // was then found again by this very check, so the schedule told the reader
    // «в этот день в отъезде» about the man standing in front of him, on the
    // row that had put him there. The app was arguing with itself.
    //
    // Absences from ANOTHER school stay: a brother booked in Soest that
    // evening genuinely cannot be in Ahlen, and that is worth saying.
    const ownDutyIds = new Set(duties.map((d) => d.id));
    const absences = (
      await this.absencesRepo.find({
        where: { congregationId: tenantId, publisherId: In(publisherIds) },
      })
    ).filter(
      (a) => !a.pioneerSchoolDutyId || !ownDutyIds.has(a.pioneerSchoolDutyId),
    );
    const meetingDuties = await this.meetingDutiesRepo.find({
      where: {
        congregationId: tenantId,
        publisherId: In(publisherIds),
        weekStartDate: In([
          ...new Set(days.map((d) => mondayOf(d.date.slice(0, 10)))),
        ]),
      },
    });

    // The DAY of each of those meetings, as the week rules hold it (4 November
    // 2026). A duty used to make him «busy» on any day of its week, so a
    // school day on a Tuesday was flagged for a microphone on the Sunday.
    const meetingDayOf = new Map<string, string>();
    for (const week of new Set(
      meetingDuties.map((d) => d.weekStartDate.slice(0, 10)),
    )) {
      for (const g of await this.meetingAttendance.gatheringsForWeek(
        tenantId,
        week,
      )) {
        meetingDayOf.set(`${week}|${g.kind}`, g.date);
      }
    }

    for (const r of duties) {
      if (!r.helperId) continue;
      const date = dateById.get(r.dayId);
      if (!date) continue;
      const publisherId = ours.find((h) => h.id === r.helperId)?.publisherId;
      if (!publisherId) continue;

      const away = absences.some(
        (a) =>
          a.publisherId === publisherId &&
          a.startDate.slice(0, 10) <= date &&
          (a.endDate ?? a.startDate).slice(0, 10) >= date,
      );
      if (away) add(r.id, 'away');

      const busy = meetingDuties.some(
        (d) =>
          d.publisherId === publisherId &&
          meetingDayOf.get(`${d.weekStartDate.slice(0, 10)}|${d.eventType}`) ===
            date,
      );
      if (busy) add(r.id, 'busyAtMeeting');
    }
    void helperByPublisher;
    return out;
  }

  // ----------------------------------------------------------------- days

  async updateDay(
    tenantId: string,
    schoolId: string,
    dayId: string,
    dto: UpdatePioneerSchoolDayDto,
    user: AuthenticatedUser,
  ): Promise<PioneerSchoolDay> {
    this.assertCanEdit(user);
    await this.getSchool(tenantId, schoolId);
    const day = await this.daysRepo.findOne({ where: { id: dayId, schoolId } });
    if (!day) throw new NotFoundException('Day not found');
    const hours = (d: PioneerSchoolDay) =>
      [d.startTime, d.endTime]
        .map((t) => t?.slice(0, 5))
        .filter(Boolean)
        .join('–');
    const was = hours(day);
    Object.assign(day, dto);
    const saved = await this.daysRepo.save(day);
    if (hours(saved) !== was) {
      await this.auditLog.logFact({
        tenantId,
        entityType: 'pioneer_school',
        entityId: schoolId,
        action: 'UPDATE',
        detail: {
          date: saved.date.slice(0, 10),
          time: hours(saved) || null,
          was: was || null,
        },
      });
    }
    return saved;
  }

  // ---------------------------------------------------------------- duties

  /**
   * A duty, checked against the school it is claimed to belong to.
   *
   * Scoping by congregation alone let a duty of one school be edited through
   * another school's address. Same congregation, so nothing leaked — but the
   * two schools are separate documents, and an id in the wrong one is a bug
   * waiting for the day two schools overlap.
   */
  private async dutyOfSchool(
    tenantId: string,
    schoolId: string,
    dutyId: string,
  ): Promise<PioneerSchoolDuty> {
    const duty = await this.dutiesRepo.findOne({
      where: { id: dutyId, congregationId: tenantId },
    });
    if (!duty) throw new NotFoundException('Duty not found');
    const day = await this.daysRepo.findOne({
      where: { id: duty.dayId, schoolId },
    });
    if (!day) throw new NotFoundException('Duty not found');
    return duty;
  }

  async assignDuty(
    tenantId: string,
    schoolId: string,
    dutyId: string,
    dto: AssignPioneerSchoolDutyDto,
    user: AuthenticatedUser,
  ): Promise<PioneerSchoolDuty> {
    this.assertCanEdit(user);
    await this.getSchool(tenantId, schoolId);
    const duty = await this.dutyOfSchool(tenantId, schoolId, dutyId);
    if (dto.helperId) {
      const helper = await this.helpersRepo.findOne({
        where: { id: dto.helperId, congregationId: tenantId },
      });
      if (!helper) throw new NotFoundException('Helper not found');
      // The helper is a card of ours or a guest: only a card has a standing.
      if (dto.helperId !== duty.helperId)
        await assertAssignable(this.helpersRepo.manager, tenantId, [
          helper.publisherId,
        ]);
    }
    const before = duty.helperId
      ? await this.helperName(tenantId, duty.helperId)
      : null;
    duty.helperId = dto.helperId ?? null;
    const saved = await this.dutiesRepo.save(duty);
    await this.syncAbsencesForSchool(tenantId, schoolId);
    // WHO put WHOM on WHICH role — the thing people come back and dispute
    // about a sheet that went out to twenty brothers. The school itself was
    // journalled from the start; the assignments, which are the whole content
    // of the schedule, were not.
    const day = await this.daysRepo.findOne({ where: { id: saved.dayId } });
    // The day and the role live in the field NAME rather than in a detail
    // blob: the journal shows «what changed, from what, to what», and a line
    // reading «25 ноября · microphone 2: Иванов → Петров» needs no lookup to
    // be understood a month later.
    const label = [
      day ? day.date.slice(0, 10) : '?',
      saved.customLabel ??
        `${saved.dutyType}${
          saved.dutyType === DutyType.MICROPHONE
            ? ` ${saved.slotIndex + 1}`
            : ''
        }`,
    ].join(' · ');
    await this.auditLog.logUpdate({
      tenantId,
      entityType: 'pioneer_school_duty',
      entityId: saved.id,
      before: { [label]: before },
      after: {
        [label]: dto.helperId
          ? await this.helperName(tenantId, dto.helperId)
          : null,
      },
      fields: [label],
    });
    return saved;
  }

  /**
   * Absences for the whole school, brought in line with who is standing where.
   *
   * Batch rather than per-duty, and run when the school is READ as well as
   * when a duty changes. Two reasons, both learned the hard way: assignments
   * made before this existed would otherwise never get an absence — nothing
   * would ever revisit them — and doing it one duty at a time meant four
   * queries per row, which for a week of four roles is a hundred queries to
   * open one screen.
   *
   * WHICH DAY counts is not «the weekday the settings name». It is asked of
   * the meeting rules themselves — the same ones the attendance card uses —
   * so a circuit visit that MOVES the midweek meeting moves this with it, and
   * a week replaced by an assembly produces no absence at all, because there
   * was no meeting to miss.
   *
   * Only our own brothers: a helper from another congregation has no card
   * here and nothing to be absent from.
   */
  private async syncAbsencesForSchool(
    tenantId: string,
    schoolId: string,
  ): Promise<void> {
    // Days already gone are history: neither written nor taken away (28
    // November 2026). Opening a past school wrote its absences again, and
    // the retention rule (R-20) erased them again the next night.
    const today = await this.today(tenantId);
    const days = (await this.daysRepo.find({ where: { schoolId } })).filter(
      (d) => d.date.slice(0, 10) >= today,
    );
    if (days.length === 0) return;
    const duties = await this.dutiesRepo.find({
      where: { dayId: In(days.map((d) => d.id)) },
    });
    const helpers = await this.helpersRepo.find({
      where: { congregationId: tenantId },
    });
    const publisherByHelper = new Map(
      helpers.filter((h) => h.publisherId).map((h) => [h.id, h.publisherId!]),
    );

    // Which of the school's days carry a meeting of ours, asked once per
    // week rather than once per day. Any of ours (24 October 2026, Lionel):
    // the weekend meeting and the Memorial too — a brother on duty at the
    // school on Sunday morning is not free for our programme either. Until
    // then only the midweek evening counted.
    const weeks = [...new Set(days.map((d) => mondayOf(d.date.slice(0, 10))))];
    const meetingDates = new Set<string>();
    for (const week of weeks) {
      const meetings = await this.meetingAttendance.pendingForWeek(
        tenantId,
        week,
      );
      for (const m of meetings) meetingDates.add(m.date);
    }

    const dateById = new Map(days.map((d) => [d.id, d.date.slice(0, 10)]));
    /** duty id -> the absence it should produce, or nothing. */
    const wanted = new Map<string, { publisherId: string; date: string }>();
    /**
     * One absence per brother per day, whatever number of duties he carries.
     *
     * A brother can hold two duties on the same school day — the microphone
     * and the door, say. Keyed by duty, that wrote him TWO away-periods for
     * one day, and his own home screen said «Тебя нет» twice under the same
     * date. Both rows were true by the rule that made them and wrong about
     * the fact they describe: he is away once.
     *
     * The first duty of the day owns the absence; the others produce none, so
     * the reconciliation below deletes any extra rows left from before.
     */
    const claimed = new Set<string>();
    for (const duty of duties) {
      const publisherId = duty.helperId
        ? publisherByHelper.get(duty.helperId)
        : undefined;
      const date = dateById.get(duty.dayId);
      if (!publisherId || !date || !meetingDates.has(date)) continue;
      const perPerson = `${publisherId}|${date}`;
      if (claimed.has(perPerson)) continue;
      claimed.add(perPerson);
      wanted.set(duty.id, { publisherId, date });
    }

    // Deleted rows too (23 October 2026). The index that keeps one absence per
    // duty does not care whether a row is deleted; reading only live rows
    // made a deleted one invisible here, the insert below hit the index, and
    // every later assignment in the school failed. A deleted absence the duty
    // still wants is brought back instead.
    const existing = await this.absencesRepo.find({
      where: {
        congregationId: tenantId,
        pioneerSchoolDutyId: In(duties.map((d) => d.id)),
      },
      withDeleted: true,
    });
    for (const row of existing) {
      const want = wanted.get(row.pioneerSchoolDutyId as string);
      if (
        want &&
        want.publisherId === row.publisherId &&
        want.date === row.startDate.slice(0, 10)
      ) {
        if (row.deletedAt) await this.absencesRepo.restore(row.id);
        wanted.delete(row.pioneerSchoolDutyId as string);
        continue;
      }
      // The duty changed hands, moved, or was cleared: the absence the app
      // wrote goes with it. Absences a person entered carry no duty id and are
      // never touched.
      await this.absencesRepo.delete(row.id);
    }

    for (const [dutyId, want] of wanted) {
      await this.absencesRepo.save(
        this.absencesRepo.create({
          congregationId: tenantId,
          publisherId: want.publisherId,
          startDate: want.date,
          endDate: null,
          // No words of its own (23 October 2026): the duty it comes from
          // says why, and the app says it in the reader's language. A fixed
          // Russian note stood in German and English screens.
          note: null,
          pioneerSchoolDutyId: dutyId,
        }),
      );
    }
  }

  async addCustomDuty(
    tenantId: string,
    schoolId: string,
    dto: CreatePioneerSchoolDutyDto,
    user: AuthenticatedUser,
  ): Promise<PioneerSchoolDuty> {
    this.assertCanEdit(user);
    await this.getSchool(tenantId, schoolId);
    const day = await this.daysRepo.findOne({
      where: { id: dto.dayId, schoolId },
    });
    if (!day) throw new NotFoundException('Day not found');
    const existing = await this.dutiesRepo.find({
      where: { dayId: day.id, dutyType: DutyType.CUSTOM },
    });
    const slotIndex =
      existing.length === 0
        ? 0
        : Math.max(...existing.map((r) => r.slotIndex)) + 1;
    const created = await this.dutiesRepo.save(
      this.dutiesRepo.create({
        congregationId: tenantId,
        dayId: day.id,
        dutyType: DutyType.CUSTOM,
        slotIndex,
        customLabel: dto.customLabel,
        helperId: dto.helperId ?? null,
      }),
    );
    await this.auditLog.logFact({
      tenantId,
      entityType: 'pioneer_school_duty',
      entityId: created.id,
      action: 'CREATE',
      detail: {
        date: day.date.slice(0, 10),
        label: dto.customLabel,
        ...(dto.helperId
          ? { name: await this.helperName(tenantId, dto.helperId) }
          : {}),
      },
    });
    await this.syncAbsencesForSchool(tenantId, schoolId);
    return created;
  }

  async removeCustomDuty(
    tenantId: string,
    schoolId: string,
    dutyId: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    this.assertCanEdit(user);
    await this.getSchool(tenantId, schoolId);
    const duty = await this.dutyOfSchool(tenantId, schoolId, dutyId);
    if (duty.dutyType !== DutyType.CUSTOM) {
      // The standing roles come from the school's settings; removing one here
      // would be undone by the next reconciliation, which is worse than a
      // refusal because it looks like it worked.
      throw new BadRequestException(
        refusal('SCHOOL_ONLY_OWN_ROLE', 'Only a custom role can be removed'),
      );
    }
    const day = await this.daysRepo.findOne({ where: { id: duty.dayId } });
    // It went without a word until 1 December 2026 — the one removal in the
    // application that left no trace. Now journalled, with the role whole as
    // the entry's «before» (encrypted, never drawn as a line; let go after a
    // day by the nightly cleanup), so «Отменить» can put it back.
    await this.auditLog.logEvent({
      tenantId,
      entityType: 'pioneer_school_duty',
      entityId: duty.id,
      action: 'DELETE',
      detail: {
        date: day ? day.date.slice(0, 10) : null,
        label: duty.customLabel ?? null,
      },
      kept: {
        role: {
          id: duty.id,
          dayId: duty.dayId,
          slotIndex: duty.slotIndex,
          customLabel: duty.customLabel ?? null,
          helperId: duty.helperId ?? null,
        },
      },
    });
    // The entry first: a removal that failed after it leaves an entry for a
    // role still there, which a restore simply completes; the other order
    // could lose the role with nothing to bring it back from (review,
    // 1 December 2026).
    await this.dutiesRepo.delete(duty.id);
    // Its absence went with it (the database cascades); the rest stand.
  }

  /**
   * «Отменить» after the bin (1 December 2026): the very role comes back —
   * same id, day, label and helper — for ten minutes after it was removed,
   * by a person, and only while its day still stands. A number taken since
   * by a new role gives way to the next free one (it only keeps roles apart).
   * A helper since removed is not put back; the role comes back empty. The
   * helper's absence at our meeting is written again, as for any role.
   */
  async restoreCustomDuty(
    tenantId: string,
    schoolId: string,
    dutyId: string,
    user: AuthenticatedUser,
  ): Promise<PioneerSchoolDuty> {
    this.assertCanEdit(user);
    await this.getSchool(tenantId, schoolId);
    const last = await this.dutiesRepo.manager.findOne(AuditLog, {
      where: {
        congregationId: tenantId,
        entityType: 'pioneer_school_duty',
        entityId: dutyId,
        action: Not('DENY'),
      },
      order: { createdAt: 'DESC' },
    });
    const role = last?.beforeJson
      ? ((
          JSON.parse(last.beforeJson) as {
            role?: {
              id: string;
              dayId: string;
              slotIndex: number;
              customLabel: string | null;
              helperId: string | null;
            };
          }
        ).role ?? null)
      : null;
    const already = await this.dutiesRepo.findOne({
      where: { id: dutyId, congregationId: tenantId },
    });
    if (already) {
      const ofThisSchool = await this.daysRepo.findOne({
        where: { id: already.dayId, schoolId },
      });
      if (!ofThisSchool) throw new NotFoundException('Duty not found');
      // Back already. Put back by a tap whose absence or journal step failed
      // (the last entry still the removal): finish those now, so the second
      // tap completes the first instead of returning a half-done role.
      if (last?.action === 'DELETE') {
        await this.finishRestore(tenantId, schoolId, ofThisSchool, already);
      }
      return already;
    }
    if (
      !role ||
      last?.action !== 'DELETE' ||
      last.source !== 'user' ||
      Date.now() - last.createdAt.getTime() > SCHOOL_UNDO_WINDOW_MS
    ) {
      throw new ConflictException(
        refusal(
          'SCHOOL_ROLE_NOT_RESTORABLE',
          'This role can no longer be brought back; add it again.',
        ),
      );
    }
    const day = await this.daysRepo.findOne({
      where: { id: role.dayId, schoolId },
    });
    if (!day) {
      throw new ConflictException(
        refusal(
          'SCHOOL_ROLE_NOT_RESTORABLE',
          'This role can no longer be brought back; add it again.',
        ),
      );
    }
    // His removal from the helpers' list since takes him off days from today
    // on and leaves past ones (removeHelper): the role comes back by the same
    // rule — on a past day with his name, ahead of today empty.
    const found = role.helperId
      ? await this.helpersRepo.findOne({
          where: { id: role.helperId, congregationId: tenantId },
          withDeleted: true,
        })
      : null;
    const helper =
      found &&
      (!found.deletedAt || day.date.slice(0, 10) < (await this.today(tenantId)))
        ? found
        : null;
    // No «may he be assigned» test: it is the same person on the same role,
    // as an unchanged helper on assignDuty — and a card gone inactive since
    // must not keep the role itself from coming back (review, 1 December).
    // Two tries: a new role added to the same day at the same moment can take
    // the number this one picked; the second try picks again after it.
    for (let attempt = 0; attempt < 2; attempt++) {
      const custom = await this.dutiesRepo.find({
        where: { dayId: day.id, dutyType: DutyType.CUSTOM },
      });
      const slotIndex = custom.some((r) => r.slotIndex === role.slotIndex)
        ? Math.max(...custom.map((r) => r.slotIndex)) + 1
        : role.slotIndex;
      try {
        await this.dutiesRepo.insert({
          id: role.id,
          congregationId: tenantId,
          dayId: day.id,
          dutyType: DutyType.CUSTOM,
          slotIndex,
          customLabel: role.customLabel,
          helperId: helper ? helper.id : null,
        });
      } catch (e) {
        if ((e as { code?: string }).code !== '23505') throw e;
        // Two taps at once: the other one put it back and finishes it.
        const back = await this.dutiesRepo.findOne({ where: { id: role.id } });
        if (back) return back;
        continue;
      }
      const saved = (await this.dutiesRepo.findOne({
        where: { id: role.id },
      }))!;
      await this.finishRestore(tenantId, schoolId, day, saved);
      return saved;
    }
    throw new ConflictException(
      refusal(
        'SCHOOL_ROLE_NOT_RESTORABLE',
        'This role can no longer be brought back; add it again.',
      ),
    );
  }

  /** His absence at our meetings again, and the entry saying it came back. */
  private async finishRestore(
    tenantId: string,
    schoolId: string,
    day: PioneerSchoolDay,
    role: PioneerSchoolDuty,
  ): Promise<void> {
    await this.syncAbsencesForSchool(tenantId, schoolId);
    await this.auditLog.logEvent({
      tenantId,
      entityType: 'pioneer_school_duty',
      entityId: role.id,
      action: 'RESTORE',
      detail: { date: day.date.slice(0, 10), label: role.customLabel ?? null },
      kept: {
        role: {
          id: role.id,
          dayId: role.dayId,
          slotIndex: role.slotIndex,
          customLabel: role.customLabel ?? null,
          helperId: role.helperId ?? null,
        },
      },
    });
  }

  // --------------------------------------------------------------- helpers

  async listHelpers(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<PioneerSchoolHelper[]> {
    this.assertCanView(user);
    return this.helpersRepo.find({
      where: { congregationId: tenantId },
      order: { lastName: 'ASC', firstName: 'ASC' },
    });
  }

  async createHelper(
    tenantId: string,
    dto: CreatePioneerSchoolHelperDto,
    user: AuthenticatedUser,
  ): Promise<PioneerSchoolHelper> {
    this.assertCanEdit(user);
    await assertAssignable(this.helpersRepo.manager, tenantId, [
      dto.publisherId,
    ]);
    const saved = await this.helpersRepo.save(
      this.helpersRepo.create({ ...dto, congregationId: tenantId }),
    );
    await this.auditLog.logCreate({
      tenantId,
      entityType: 'pioneer_school_helper',
      entityId: saved.id,
      subjectId: saved.publisherId ?? null,
      after: helperSeen(saved),
    });
    return saved;
  }

  async updateHelper(
    tenantId: string,
    id: string,
    dto: UpdatePioneerSchoolHelperDto,
    user: AuthenticatedUser,
  ): Promise<PioneerSchoolHelper> {
    this.assertCanEdit(user);
    const helper = await this.helpersRepo.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!helper) throw new NotFoundException('Helper not found');
    await assertAssignable(
      this.helpersRepo.manager,
      tenantId,
      [dto.publisherId],
      [helper.publisherId],
    );
    const before = helperSeen(helper);
    Object.assign(helper, dto);
    const saved = await this.helpersRepo.save(helper);
    await this.auditLog.logUpdate({
      tenantId,
      entityType: 'pioneer_school_helper',
      entityId: id,
      subjectId: saved.publisherId ?? null,
      before,
      after: helperSeen(saved),
      fields: ['firstName', 'lastName', 'congregationName', 'publisherId'],
    });
    return saved;
  }

  async removeHelper(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<{ cleared: { dutyId: string; date: string }[] }> {
    this.assertCanEdit(user);
    const helper = await this.helpersRepo.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!helper) throw new NotFoundException('Helper not found');
    // His places from today on are taken off (24 October 2026, Lionel): the
    // sheet showed him on the microphone while his absence was gone and the
    // programme took him for free (sync audit M4). Past ones stay — he
    // served there. The ids come back so «Отменить» can put him back.
    const ahead = await this.futureDutiesOf(tenantId, id);
    if (ahead.length) {
      await this.dutiesRepo.update(
        { id: In(ahead.map((d) => d.id)) },
        { helperId: null },
      );
    }
    // Soft: his name stays on the schools he already served, and the duty rows
    // keep pointing at a row that still exists.
    await this.helpersRepo.softDelete(id);
    for (const schoolId of new Set(ahead.map((d) => d.schoolId))) {
      await this.syncAbsencesForSchool(tenantId, schoolId);
    }
    // With places to clear or without: he is off the list either way.
    await this.auditLog.logEvent({
      tenantId,
      entityType: 'pioneer_school_helper',
      entityId: id,
      action: 'DELETE',
      subjectId: helper.publisherId ?? null,
      detail: {
        name: `${helper.firstName} ${helper.lastName}`.trim(),
        ...(ahead.length
          ? {
              dutiesCleared: ahead.length,
              dates: [...new Set(ahead.map((d) => d.date))].sort(),
            }
          : {}),
      },
    });
    return { cleared: ahead.map((d) => ({ dutyId: d.id, date: d.date })) };
  }

  /** What removing a helper takes off the schools to come. */
  async helperRemovalImpact(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<{ duties: number; dates: string[] }> {
    this.assertCanEdit(user);
    const helper = await this.helpersRepo.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!helper) throw new NotFoundException('Helper not found');
    const ahead = await this.futureDutiesOf(tenantId, id);
    return {
      duties: ahead.length,
      dates: [...new Set(ahead.map((d) => d.date))].sort(),
    };
  }

  /** His duties on school days from today on, in schools that stand. */
  private async futureDutiesOf(
    tenantId: string,
    helperId: string,
  ): Promise<{ id: string; schoolId: string; date: string }[]> {
    const today = await this.today(tenantId);
    const rows = await this.dutiesRepo
      .createQueryBuilder('d')
      .innerJoin(PioneerSchoolDay, 'day', 'day.id = d.dayId')
      .innerJoin(
        PioneerSchool,
        's',
        's.id = day.schoolId AND s.deletedAt IS NULL',
      )
      // The day as text: a raw date comes back as a Date in the process's
      // own time zone, and a day east of UTC turned into the day before.
      .select([
        'd.id AS id',
        'day.schoolId AS "schoolId"',
        `to_char(day.date, 'YYYY-MM-DD') AS date`,
      ])
      .where('d.helperId = :helperId', { helperId })
      .andWhere('d.congregationId = :tenantId', { tenantId })
      .andWhere('day.date >= :today', { today })
      .getRawMany<{ id: string; schoolId: string; date: string }>();
    return rows;
  }

  /**
   * Undo a removal — the same act, backwards.
   *
   * The row was only hidden, so nothing has to be rebuilt: his name is still
   * on the schools he served and the duty rows still point at him. What was
   * missing was a way to say «not that one» in the second after the tap, and
   * without it the only way back was the database.
   *
   * Restoring one that was never removed does nothing and says so quietly:
   * pressing «Отменить» twice must not become an error message.
   */
  async restoreHelper(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
    dutyIds: string[] = [],
  ): Promise<void> {
    this.assertCanEdit(user);
    const helper = await this.helpersRepo.findOne({
      where: { id, congregationId: tenantId },
      withDeleted: true,
    });
    if (!helper) throw new NotFoundException('Helper not found');
    if (!helper.deletedAt) return;
    await this.helpersRepo.restore(id);
    await this.auditLog.logEvent({
      tenantId,
      entityType: 'pioneer_school_helper',
      entityId: id,
      action: 'RESTORE',
      subjectId: helper.publisherId ?? null,
      detail: { name: `${helper.firstName} ${helper.lastName}`.trim() },
    });
    // The places his removal took off, given back where nobody has been
    // put since (24 October 2026).
    if (dutyIds.length === 0) return;
    const free = await this.dutiesRepo.find({
      where: { id: In(dutyIds), congregationId: tenantId, helperId: IsNull() },
    });
    if (free.length === 0) return;
    await this.dutiesRepo.update(
      { id: In(free.map((d) => d.id)) },
      { helperId: id },
    );
    const days = await this.daysRepo.find({
      where: { id: In([...new Set(free.map((d) => d.dayId))]) },
    });
    for (const schoolId of new Set(days.map((d) => d.schoolId))) {
      await this.syncAbsencesForSchool(tenantId, schoolId);
    }
  }

  /** A helper's name for the journal — an id in a journal explains nothing. */
  private async helperName(
    tenantId: string,
    helperId: string,
  ): Promise<string | null> {
    const helper = await this.helpersRepo.findOne({
      where: { id: helperId, congregationId: tenantId },
      withDeleted: true,
    });
    return helper ? `${helper.firstName} ${helper.lastName}`.trim() : null;
  }

  /** How many days each helper already holds — the load, for the picker. */
  async helperLoad(
    tenantId: string,
    schoolId: string,
    user: AuthenticatedUser,
  ): Promise<Record<string, number>> {
    this.assertCanView(user);
    // The school has to be OURS. Without this, a school id from another
    // congregation answered with its day counts to any elder who asked —
    // small, but a leak is a leak.
    await this.getSchool(tenantId, schoolId);
    const days = await this.daysRepo.find({ where: { schoolId } });
    if (days.length === 0) return {};
    const duties = await this.dutiesRepo.find({
      where: {
        congregationId: tenantId,
        dayId: In(days.map((d) => d.id)),
        helperId: Not(IsNull()),
      },
    });
    const perHelper = new Map<string, Set<string>>();
    for (const r of duties) {
      const set = perHelper.get(r.helperId as string) ?? new Set<string>();
      set.add(r.dayId);
      perHelper.set(r.helperId as string, set);
    }
    return Object.fromEntries(
      [...perHelper.entries()].map(([id, set]) => [id, set.size]),
    );
  }
}

/** How long after the bin «Отменить» may put a role of the school back. */
const SCHOOL_UNDO_WINDOW_MS = 10 * 60 * 1000;
