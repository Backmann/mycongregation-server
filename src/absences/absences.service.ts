import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { RestoreOptions, stopIfDryRun } from '../common/restore-dry-run';
import { InjectRepository } from '@nestjs/typeorm';
import { AuditLogService } from '../audit-log/audit-log.service';
import { In, Repository } from 'typeorm';
import { Absence } from '../entities/absence.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { Publisher } from '../entities/publisher.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { UserRole } from '../common/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { CreateAbsenceDto } from './dto/create-absence.dto';
import { UpdateAbsenceDto } from './dto/update-absence.dto';
import { QueryAbsencesDto } from './dto/query-absences.dto';
import { CongregationClock } from '../common/congregation-clock.service';
import { refusal } from '../common/errors/refusal';

@Injectable()
export class AbsencesService {
  constructor(
    @InjectRepository(Absence)
    private readonly repo: Repository<Absence>,
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
    @InjectRepository(Responsibility)
    private readonly responsibilitiesRepo: Repository<Responsibility>,
    private readonly auditLog: AuditLogService,
    private readonly clock: CongregationClock,
    /** The kind of the event an absence comes from — for its label. */
    @Optional()
    @InjectRepository(SpecialEvent)
    private readonly eventsRepo?: Repository<SpecialEvent>,
  ) {}

  /**
   * An absence the Kingdom Ministry School wrote carries the school's kind
   * (19 November 2026): the app names it in the reader's language, as it
   * names the pioneer school's. Nothing else of the event — its place and
   * note are for the invited.
   */
  private async withEventType(rows: Absence[]): Promise<Absence[]> {
    const ids = [
      ...new Set(
        rows.map((a) => a.specialEventId).filter((x): x is string => !!x),
      ),
    ];
    if (!ids.length || !this.eventsRepo) return rows;
    const events = await this.eventsRepo.find({
      where: { id: In(ids) },
      select: { id: true, type: true },
      withDeleted: true,
    });
    const typeOf = new Map(events.map((e) => [e.id, e.type]));
    return rows.map((a) =>
      a.specialEventId
        ? Object.assign(a, {
            specialEventType: typeOf.get(a.specialEventId) ?? null,
          })
        : a,
    );
  }

  private static fromEvent(): BadRequestException {
    return new BadRequestException(
      refusal(
        'ABSENCE_FROM_EVENT',
        'This absence comes from an event the brother is invited to. Change the event instead.',
      ),
    );
  }

  /** Responsibilities that may manage ANY publisher's absences. */
  private static readonly MANAGER_RESPONSIBILITIES = [
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.LIFE_MINISTRY_OVERSEER,
    ResponsibilityType.SECRETARY,
  ];

  /** True when the user may manage absences for anyone (admin or held). */
  private async isManager(user: AuthenticatedUser): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    const held = await this.responsibilitiesRepo.count({
      where: {
        congregationId: user.congregationId,
        userId: user.id,
        type: In(AbsencesService.MANAGER_RESPONSIBILITIES),
      },
    });
    return held > 0;
  }

  /**
   * Authorize a write. Managers may write any publisher's absence; anyone
   * else may only write their OWN (the publisher linked to their user).
   */
  /**
   * An absence that ends before it starts covers no day at all: every check
   * («absent that day?») passes it by, and the brother reads as free. The
   * form never sent one, but the server took it (found 28 October 2026).
   */
  private assertOrder(
    startDate: string,
    endDate: string | null | undefined,
  ): void {
    if (endDate && endDate.slice(0, 10) < startDate.slice(0, 10)) {
      throw new BadRequestException(
        refusal(
          'ABSENCE_ENDS_BEFORE_START',
          'An absence cannot end before it starts.',
        ),
      );
    }
  }

  private async assertCanWrite(
    user: AuthenticatedUser,
    targetPublisherId: string,
  ): Promise<void> {
    if (await this.isManager(user)) return;
    const mine = await this.publishersRepo.findOne({
      where: { congregationId: user.congregationId, userId: user.id },
    });
    if (!mine || mine.id !== targetPublisherId) {
      throw new ForbiddenException(
        refusal('ABSENCE_ONLY_OWN', 'You may only manage your own absences'),
      );
    }
  }

  private baseQuery(tenantId: string) {
    // leftJoin (not AndSelect) + explicit addSelect keeps encrypted publisher
    // columns out of the query while still hydrating a light publisher object.
    return this.repo
      .createQueryBuilder('a')
      .leftJoin('a.publisher', 'p')
      .addSelect(['p.id', 'p.displayName', 'p.firstName', 'p.lastName'])
      .where('a.congregation_id = :tenantId', { tenantId });
  }

  /**
   * Absence READS are scoped: admins, elders, and holders of any
   * responsibility (planners of schedules/duties/cleaning legitimately need
   * the full picture) see everything; a regular publisher sees only their
   * OWN absences. Personal notes must not leak congregation-wide.
   */
  /**
   * Кому видна ПРИЧИНА отсутствия, созданного поездкой.
   *
   * Такая заметка называет чужое собрание и номер речи. Само отсутствие видеть
   * нужно многим — тем, кто ставит расписания, обязанности, уборку: им важно
   * знать, что брата не будет. А вот зачем он уехал — дело тех, кто ведёт
   * речи, и тех, кто отвечает за собрание целиком.
   *
   * Решение Лионеля 10 сентября: администраторы, координатор совета старейшин,
   * координатор речей с помощником и секретарь. Остальные видят строку
   * отсутствия без причины.
   */
  private static readonly NOTE_READERS = [
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.PUBLIC_TALK_COORDINATOR,
    ResponsibilityType.PUBLIC_TALK_COORDINATOR_ASSISTANT,
    ResponsibilityType.SECRETARY,
  ];

  private async canReadTripNote(user: AuthenticatedUser): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    const held = await this.responsibilitiesRepo.count({
      where: {
        congregationId: user.congregationId,
        userId: user.id,
        type: In(AbsencesService.NOTE_READERS),
      },
    });
    return held > 0;
  }

  /**
   * Своя заметка — всегда своя.
   *
   * Правило выше про ЧУЖИЕ отсутствия. Брат, открывший собственное, видит его
   * целиком: это про него, и скрывать от него нечего.
   */
  private async hideTripNotes(
    rows: Absence[],
    user: AuthenticatedUser,
  ): Promise<Absence[]> {
    if (await this.canReadTripNote(user)) return rows;
    const myId = await this.ownPublisherId(user);
    return rows.map((a) =>
      a.talkExchangeId && a.publisherId !== myId
        ? ({ ...a, note: null } as Absence)
        : a,
    );
  }

  /**
   * Whether the list this person gets is everyone's — the «Собрание»
   * contents says «сейчас в отъезде: N» only then (27 September).
   */
  readsAll(user: AuthenticatedUser): Promise<boolean> {
    return this.canReadAll(user);
  }

  private async canReadAll(user: AuthenticatedUser): Promise<boolean> {
    if (user.role === UserRole.ADMIN || user.role === UserRole.ELDER) {
      return true;
    }
    const held = await this.responsibilitiesRepo.count({
      where: { congregationId: user.congregationId, userId: user.id },
    });
    return held > 0;
  }

  private async ownPublisherId(
    user: AuthenticatedUser,
  ): Promise<string | null> {
    const me = await this.publishersRepo.findOne({
      where: { congregationId: user.congregationId, userId: user.id },
    });
    return me?.id ?? null;
  }

  async findAll(
    tenantId: string,
    query: QueryAbsencesDto,
    user: AuthenticatedUser,
  ): Promise<Absence[]> {
    const qb = this.baseQuery(tenantId);

    if (!(await this.canReadAll(user))) {
      const myId = await this.ownPublisherId(user);
      if (!myId) return [];
      qb.andWhere('a.publisher_id = :own', { own: myId });
    } else if (query.publisherId) {
      qb.andWhere('a.publisher_id = :pid', { pid: query.publisherId });
    }
    if (query.all !== 'true') {
      qb.andWhere('COALESCE(a.end_date, a.start_date) >= :today', {
        today: await this.clock.todayFor(tenantId),
      });
    }
    if (query.includeRemoved === 'true') {
      qb.withDeleted();
    }

    const rows = await qb.orderBy('a.start_date', 'ASC').getMany();
    return this.withEventType(await this.hideTripNotes(rows, user));
  }

  async findOne(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<Absence> {
    const found = await this.baseQuery(tenantId)
      .andWhere('a.id = :id', { id })
      .withDeleted()
      .getOne();
    if (!found) {
      throw new NotFoundException('Absence not found');
    }
    if (!(await this.canReadAll(user))) {
      const myId = await this.ownPublisherId(user);
      if (!myId || found.publisherId !== myId) {
        throw new ForbiddenException(
          refusal('ABSENCE_ONLY_OWN', 'You may only view your own absences'),
        );
      }
    }
    // Карточка отсутствия — то же правило, что и список: причина поездки не
    // для всех, кто просто планирует расписание.
    const [visible] = await this.hideTripNotes([found], user);
    const [named] = await this.withEventType([visible]);
    return named;
  }

  async create(
    tenantId: string,
    dto: CreateAbsenceDto,
    user: AuthenticatedUser,
  ): Promise<Absence> {
    await this.assertCanWrite(user, dto.publisherId);
    this.assertOrder(dto.startDate, dto.endDate);
    const entity = this.repo.create({ ...dto, congregationId: tenantId });
    const saved = await this.repo.save(entity);
    await this.auditLog.logCreate({
      tenantId,
      entityType: 'absence',
      entityId: saved.id,
      subjectId: saved.publisherId,
      after: {
        publisherId: saved.publisherId,
        startDate: saved.startDate,
        endDate: saved.endDate,
      },
    });
    return saved;
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateAbsenceDto,
    user: AuthenticatedUser,
  ): Promise<Absence> {
    const found = await this.repo.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!found) {
      throw new NotFoundException('Absence not found');
    }
    // Ownership is checked against the STORED publisher, not the DTO.
    await this.assertCanWrite(user, found.publisherId);
    // Nor changed by hand (24 October 2026): the school writes it from the
    // duty, and its next pass put the old dates back over the edit in
    // silence (sync audit L1). The duty is what to change.
    if (found.pioneerSchoolDutyId) {
      throw new BadRequestException(
        refusal(
          'ABSENCE_FROM_SCHOOL',
          'This absence comes from the pioneer service school. Change the assignment in the school instead.',
        ),
      );
    }
    // Nor one written by the Kingdom Ministry School (19 November 2026).
    if (found.specialEventId) throw AbsencesService.fromEvent();
    // Nor one written by a trip «От нас» (24 October 2026, events audit L4):
    // the trip's next save puts its dates back. The trip is what to change.
    if (found.talkExchangeId) {
      throw new BadRequestException({
        code: 'ABSENCE_FROM_TRIP',
        message:
          'This absence comes from a talk trip. Change the trip in the talk log instead.',
      });
    }
    // A non-manager may not reassign the absence to another publisher.
    if (dto.publisherId && dto.publisherId !== found.publisherId) {
      await this.assertCanWrite(user, dto.publisherId);
    }
    const before = {
      publisherId: found.publisherId,
      startDate: found.startDate,
      endDate: found.endDate,
    };
    this.assertOrder(
      dto.startDate ?? found.startDate,
      dto.endDate === undefined ? found.endDate : dto.endDate,
    );
    Object.assign(found, dto);
    const saved = await this.repo.save(found);
    await this.auditLog.logUpdate({
      tenantId,
      entityType: 'absence',
      entityId: saved.id,
      subjectId: saved.publisherId,
      before,
      after: {
        publisherId: saved.publisherId,
        startDate: saved.startDate,
        endDate: saved.endDate,
      },
      fields: ['publisherId', 'startDate', 'endDate'],
    });
    return saved;
  }

  async remove(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    const found = await this.repo.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!found) {
      throw new NotFoundException('Absence not found');
    }
    await this.assertCanWrite(user, found.publisherId);
    /**
     * Отсутствие, идущее из поездки, отдельно не убирается.
     *
     * Оно не решение человека, а следствие: брат в этот день у чужого
     * собрания. Убрать его, оставив поездку, значит соврать программе — и
     * приложение всё равно вернёт его при следующем сохранении поездки.
     * Отменять надо поездку, и это делает координатор речей.
     */
    /**
     * Nor one written by the pioneer service school (23 October 2026): the
     * duty in the school is the decision, the absence follows it. Deleting it
     * here hid the row from the school, whose next sync then tried to write a
     * second one, met the unique index and failed on every assignment after.
     */
    if (found.pioneerSchoolDutyId) {
      throw new BadRequestException(
        refusal(
          'ABSENCE_FROM_SCHOOL',
          'This absence comes from the pioneer service school. Change the assignment in the school instead.',
        ),
      );
    }
    if (found.talkExchangeId) {
      throw new BadRequestException({
        code: 'ABSENCE_FROM_TRIP',
        message:
          'This absence comes from a talk in another congregation. Cancel the trip instead.',
      });
    }
    if (found.specialEventId) throw AbsencesService.fromEvent();
    await this.auditLog.logEvent({
      tenantId,
      entityType: 'absence',
      entityId: id,
      action: 'DELETE',
      subjectId: found.publisherId,
      detail: { startDate: found.startDate, endDate: found.endDate },
    });
    await this.repo.softDelete(id);
  }

  async restore(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
    opts?: RestoreOptions,
  ): Promise<Absence> {
    const found = await this.repo.findOne({
      where: { id, congregationId: tenantId },
      withDeleted: true,
    });
    if (!found) {
      throw new NotFoundException('Absence not found');
    }
    await this.assertCanWrite(user, found.publisherId);
    // A trip or school absence comes back only with what wrote it.
    if (found.specialEventId) throw AbsencesService.fromEvent();
    if (found.talkExchangeId || found.pioneerSchoolDutyId) {
      throw new BadRequestException({
        code: found.talkExchangeId
          ? 'ABSENCE_FROM_TRIP'
          : 'ABSENCE_FROM_SCHOOL',
        message:
          'This absence belongs to a trip or the pioneer school and follows it.',
      });
    }
    stopIfDryRun(opts);
    await this.repo.restore(id);
    // The journal says it came back (3 December 2026): before, a restored
    // absence left its deletion as the last word, and «Вернуть» in the
    // journal kept offering what was already back.
    if (found.deletedAt) {
      await this.auditLog.logEvent({
        tenantId,
        entityType: 'absence',
        entityId: id,
        action: 'RESTORE',
        subjectId: found.publisherId,
        detail: { startDate: found.startDate, endDate: found.endDate },
      });
    }
    return this.findOne(tenantId, id, user);
  }
}
