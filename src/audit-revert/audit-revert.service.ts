import {
  Optional,
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { AuditLog } from '../entities/audit-log.entity';
import { UserRole } from '../common/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { ProgrammeFreezeService } from '../assignments/programme-freeze.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { LocalNeedsService } from '../local-needs/local-needs.service';
import { AbsencesService } from '../absences/absences.service';
import { HallsService } from '../halls/halls.service';
import { PublishersService } from '../publishers/publishers.service';
import { ServiceGroupsService } from '../service-groups/service-groups.service';
import { CartLocationsService } from '../cart-locations/cart-locations.service';
import { CircuitOverseerService } from '../circuit-overseer/circuit-overseer.service';
import { ExternalCongregationsService } from '../external-congregations/external-congregations.service';
import { SpecialEventsService } from '../special-events/special-events.service';
import { PioneerSchoolService } from '../pioneer-school/pioneer-school.service';
import { CoVisitItemsService } from '../co-visit-items/co-visit-items.service';
import { REVERTABLE_FIELDS } from './revertable';
import { Responsibility } from '../entities/responsibility.entity';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { Assignment } from '../entities/assignment.entity';
import type { EntityTarget, ObjectLiteral } from 'typeorm';
import { LocalNeedsTopic } from '../entities/local-needs-topic.entity';
import { Absence } from '../entities/absence.entity';
import { Hall } from '../entities/hall.entity';
import { Publisher } from '../entities/publisher.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { CartLocation } from '../entities/cart-location.entity';
import { CircuitOverseer } from '../entities/circuit-overseer.entity';
import { ExternalCongregation } from '../entities/external-congregation.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { PioneerSchool } from '../entities/pioneer-school.entity';
import { CoVisitItem } from '../entities/co-visit-item.entity';

/**
 * The row each kind of record is about. A row deleted, or erased by the
 * retention rules (R-20), has nothing left to put a value back into:
 * «Вернуть» is not offered for it (29 November 2026) — pressed, it only
 * answered «not found».
 */
const ROW_OF: Record<string, EntityTarget<ObjectLiteral>> = {
  assignment: Assignment,
  local_need: LocalNeedsTopic,
  absence: Absence,
  hall: Hall,
  publisher: Publisher,
  service_group: ServiceGroup,
  cart_location: CartLocation,
  circuit_overseer: CircuitOverseer,
  external_congregation: ExternalCongregation,
  special_event: SpecialEvent,
  pioneer_school: PioneerSchool,
  co_visit_item: CoVisitItem,
};
import { EVENT_TYPE_RESPONSIBILITY } from '../common/guards/assignment-section.guard';
import { refusal } from '../common/errors/refusal';
import { TasksService } from '../tasks/tasks.service';
import { AnnouncementsService } from '../announcements/announcements.service';
import { ServiceReportsService } from '../service-reports/service-reports.service';
import { TalkExchangeService } from '../talk-exchange/talk-exchange.service';
import { VisitingSpeakersService } from '../visiting-speakers/visiting-speakers.service';
import { PioneerMeetingsService } from '../pioneer-meetings/pioneer-meetings.service';
import { RestoreDryRun, RestoreOptions } from '../common/restore-dry-run';
import { JOURNAL_RESTORABLE } from '../audit-log/journal-restorable';
import {
  JournalService,
  type RestoreRefusal,
} from '../audit-log/journal.service';

/**
 * Putting a change back the way it was.
 *
 * The journal has always held BOTH sides of every edit — what a field was and
 * what it became — and nobody ever read the first half back. This is that
 * half, and three rules hold it together:
 *
 *   1. A revert is an ORDINARY EDIT. It goes through the same service method a
 *      person's own change would, so every rule still applies: a frozen past
 *      week stays frozen, a closed report month stays closed, a right the
 *      caller does not have is still refused. It never writes to a table
 *      directly — that would turn the journal into a way around the app.
 *   2. The revert is ITSELF journalled, because it is an ordinary edit. History
 *      can be continued, never rewritten; an undo that left no trace would be
 *      the one action in the app able to erase its own footprint.
 *   3. Only fields on the ALLOWLIST come back. The journal stores whatever the
 *      service wrote, and a DTO is normally filtered by the validation pipe —
 *      calling a service straight from here skips that filter, so the filter
 *      has to live here instead.
 *
 * Entity types not listed are refused outright rather than half-handled.
 * Reports and pioneer records are regulated documents; users hold roles and
 * passwords; attendance is a number somebody counted. For those the journal
 * stays what it was — a record to read, and to retype from by hand if need be.
 */
@Injectable()
export class AuditRevertService implements OnModuleInit {
  constructor(
    @InjectRepository(AuditLog)
    private readonly logRepo: Repository<AuditLog>,
    @InjectRepository(Responsibility)
    private readonly responsibilitiesRepo: Repository<Responsibility>,
    @InjectRepository(Assignment)
    private readonly assignmentsRepo: Repository<Assignment>,
    private readonly assignments: AssignmentsService,
    private readonly localNeeds: LocalNeedsService,
    private readonly absences: AbsencesService,
    private readonly halls: HallsService,
    private readonly publishers: PublishersService,
    private readonly serviceGroups: ServiceGroupsService,
    private readonly cartLocations: CartLocationsService,
    private readonly circuitOverseer: CircuitOverseerService,
    private readonly externalCongregations: ExternalCongregationsService,
    private readonly specialEvents: SpecialEventsService,
    private readonly pioneerSchool: PioneerSchoolService,
    private readonly coVisitItems: CoVisitItemsService,
    private readonly tasks: TasksService,
    private readonly announcements: AnnouncementsService,
    private readonly serviceReports: ServiceReportsService,
    private readonly talkExchange: TalkExchangeService,
    private readonly visitingSpeakers: VisitingSpeakersService,
    private readonly pioneerMeetings: PioneerMeetingsService,
    /**
     * The programme's freeze: a part whose meeting is already the record is
     * said to be not revertable before anyone presses «Вернуть». Optional
     * and last, because the spec builds this service positionally.
     */
    @Optional()
    private readonly freeze?: ProgrammeFreezeService,
    /** Lent the restore check for its list (3 December 2026). */
    @Optional()
    private readonly journal?: JournalService,
  ) {}

  onModuleInit(): void {
    this.journal?.useRestoreCheck((tenantId, user, logs) =>
      this.restoreRefusals(tenantId, user, logs),
    );
  }

  /**
   * Which of these deletions (each the last word on a kept row) the restore
   * itself refuses, and why — the same dry run as the sheet's.
   */
  async restoreRefusals(
    tenantId: string,
    user: AuthenticatedUser,
    logs: { id: string; entityType: string; entityId: string }[],
  ): Promise<Map<string, RestoreRefusal>> {
    const out = new Map<string, RestoreRefusal>();
    for (const log of logs) {
      try {
        const said = await this.dryRestore(tenantId, log, user);
        if (said.reason !== null) out.set(log.id, said as RestoreRefusal);
      } catch (e) {
        // One odd old row must not take the whole journal down: that entry
        // simply offers nothing (review, 3 December 2026).
        this.logger.warn(
          `restore check failed for journal entry ${log.id}: ${String(e)}`,
        );
        out.set(log.id, { reason: 'refused' });
      }
    }
    return out;
  }

  private readonly logger = new Logger(AuditRevertService.name);

  /**
   * What each kind of record allows back, and how it is applied.
   *
   * The field lists are deliberately short: a field is here because putting an
   * old value back into it is meaningful on its own. Identity, ownership and
   * anything a second table depends on are left out.
   */
  private readonly revertable: Record<
    string,
    {
      fields: string[];
      apply: (
        tenantId: string,
        id: string,
        dto: Record<string, unknown>,
        user: AuthenticatedUser,
      ) => Promise<unknown>;
    }
  > = {
    assignment: {
      fields: REVERTABLE_FIELDS.assignment,
      apply: (tenantId, id, dto) => this.assignments.update(tenantId, id, dto),
    },
    local_need: {
      fields: REVERTABLE_FIELDS.local_need,
      apply: (tenantId, id, dto, user) =>
        this.localNeeds.update(tenantId, id, dto, user),
    },
    absence: {
      fields: REVERTABLE_FIELDS.absence,
      apply: (tenantId, id, dto, user) =>
        this.absences.update(tenantId, id, dto, user),
    },
    hall: {
      fields: REVERTABLE_FIELDS.hall,
      apply: (tenantId, id, dto) => this.halls.update(tenantId, id, dto),
    },
    publisher: {
      // Name, place in the congregation and the dates that describe service.
      // NOT the status: it is computed from reports, and a hand-set value has
      // its own override switch which this must not impersonate.
      fields: REVERTABLE_FIELDS.publisher,
      apply: (tenantId, id, dto, user) =>
        this.publishers.update(tenantId, id, dto, user.id),
    },
    service_group: {
      fields: REVERTABLE_FIELDS.service_group,
      apply: (tenantId, id, dto) =>
        this.serviceGroups.update(tenantId, id, dto),
    },
    cart_location: {
      fields: REVERTABLE_FIELDS.cart_location,
      apply: (tenantId, id, dto) =>
        this.cartLocations.update(tenantId, id, dto),
    },
    circuit_overseer: {
      fields: REVERTABLE_FIELDS.circuit_overseer,
      apply: (tenantId, id, dto) =>
        this.circuitOverseer.update(tenantId, id, dto),
    },
    external_congregation: {
      fields: REVERTABLE_FIELDS.external_congregation,
      apply: (tenantId, id, dto, user) =>
        this.externalCongregations.update(tenantId, id, dto, user),
    },
    special_event: {
      fields: REVERTABLE_FIELDS.special_event,
      apply: (tenantId, id, dto) =>
        this.specialEvents.update(tenantId, id, dto),
    },
    pioneer_school: {
      fields: REVERTABLE_FIELDS.pioneer_school,
      apply: (tenantId, id, dto, user) =>
        this.pioneerSchool.update(tenantId, id, dto, user),
    },
    co_visit_item: {
      fields: REVERTABLE_FIELDS.co_visit_item,
      apply: (tenantId, id, dto, user) =>
        this.coVisitItems.update(tenantId, id, dto, user),
    },
  };

  /**
   * What each kind demands of whoever asks — copied from that kind's own
   * controller, and this is the part that was missing.
   *
   * A revert calls a service DIRECTLY, which means it walks straight past the
   * guard on the controller. Several of those services trust that guard and
   * check nothing themselves: halls, service groups and the circuit overseer
   * are administrators' business, special events belong to the body
   * coordinator, cart locations to the brothers over public witnessing. With
   * only «elder or administrator» checked here, ANY elder could have edited
   * all of them through the journal — a way in that the app does not have
   * anywhere else. That is a hole this module opened, and it closes here.
   *
   * An administrator passes everything, exactly as the guards allow.
   */
  private readonly demands: Record<
    string,
    { responsibilities?: ResponsibilityType[]; adminOnly?: boolean }
  > = {
    hall: { adminOnly: true },
    service_group: { adminOnly: true },
    circuit_overseer: { adminOnly: true },
    special_event: { responsibilities: [ResponsibilityType.BODY_COORDINATOR] },
    cart_location: {
      responsibilities: [
        ResponsibilityType.PUBLIC_WITNESSING,
        ResponsibilityType.SERVICE_OVERSEER,
        ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
      ],
    },
    pioneer_school: { adminOnly: true },
    local_need: {
      responsibilities: [ResponsibilityType.LIFE_MINISTRY_OVERSEER],
    },
  };

  /**
   * Administrators only — the same door as the journal itself.
   *
   * Reverting was written for any elder «within what he may already change»,
   * and the per-kind demands below still enforce exactly that. But the JOURNAL
   * is an administrator's screen, on the server and in the app both: an elder
   * never reaches an entry, so the wider rule delivered nothing while leaving
   * two routes open beside a door that is shut. One door, one key.
   *
   * If the journal is ever opened to elders, this is the line to widen — and
   * the per-kind demands are already waiting underneath it.
   */
  private assertMayAsk(user: AuthenticatedUser): void {
    if (user.role === UserRole.ADMIN) return;
    throw new BadRequestException(
      refusal('NEEDS_ROLE', 'Not allowed', { roles: ['admin'] }),
    );
  }

  private async holdsAny(
    user: AuthenticatedUser,
    types: ResponsibilityType[],
  ): Promise<boolean> {
    const count = await this.responsibilitiesRepo.count({
      where: {
        congregationId: user.congregationId,
        userId: user.id,
        type: In(types),
      },
    });
    return count > 0;
  }

  /**
   * May THIS person put THIS kind of record back.
   *
   * A meeting part is judged the way its own guard judges it: by the section
   * it belongs to, so the brother over Life and Ministry can undo a midweek
   * part and not a weekend one.
   */
  private async mayRevert(
    user: AuthenticatedUser,
    entityType: string,
    entityId: string,
  ): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;

    if (entityType === 'assignment') {
      const row = await this.assignmentsRepo.findOne({
        where: { id: entityId, congregationId: user.congregationId },
      });
      if (!row) return false;
      const allowed = EVENT_TYPE_RESPONSIBILITY[row.eventType];
      if (!allowed || allowed.length === 0) return false;
      return this.holdsAny(user, allowed);
    }

    const demand = this.demands[entityType];
    if (!demand) return true; // the service checks for itself
    if (demand.adminOnly) return false;
    return this.holdsAny(user, demand.responsibilities ?? []);
  }

  private async entry(tenantId: string, id: string): Promise<AuditLog> {
    const found = await this.logRepo.findOne({
      where: { id, congregationId: tenantId },
    });
    if (!found) throw new NotFoundException('Journal entry not found');
    return found;
  }

  /**
   * What a revert would do — asked before it is done.
   *
   * `changedAfter` is the part worth pausing over: somebody may have edited
   * the same record since, and putting an old value back would quietly undo
   * their work too. The app says so; it does not decide for the reader.
   */
  async preview(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<{
    supported: boolean;
    reason?: string;
    /**
     * A deletion the restore's own rules refuse: the refusal as the restore
     * itself would send it, so the app words it with its facts (a date, a
     * name) by the same table as any other refusal.
     */
    refusal?: { status: number; body: unknown };
    fields: { field: string; from: unknown; to: unknown }[];
    changedAfter: number;
  }> {
    this.assertMayAsk(user);
    const log = await this.entry(tenantId, id);
    const rule = this.revertable[log.entityType];

    if (log.action === 'DELETE') {
      const { reason, refusal } = await this.restorePlan(tenantId, log, user);
      return {
        supported: reason === null,
        ...(reason ? { reason } : {}),
        ...(refusal ? { refusal } : {}),
        fields: [],
        changedAfter: 0,
      };
    }
    if (log.action !== 'UPDATE') {
      return {
        supported: false,
        reason: 'notAnEdit',
        fields: [],
        changedAfter: 0,
      };
    }
    if (log.source === 'computed') {
      return {
        supported: false,
        reason: 'notAnEdit',
        fields: [],
        changedAfter: 0,
      };
    }
    if (log.redactedAt) {
      return {
        supported: false,
        reason: 'redacted',
        fields: [],
        changedAfter: 0,
      };
    }
    if (!rule) {
      return {
        supported: false,
        reason: 'entityNotSupported',
        fields: [],
        changedAfter: 0,
      };
    }

    const before = this.parse(log.beforeJson);
    const after = this.parse(log.afterJson);
    const fields = Object.keys(before)
      .filter((f) => rule.fields.includes(f))
      .map((f) => ({
        field: f,
        from: after[f] ?? null,
        to: before[f] ?? null,
      }));

    if (fields.length === 0) {
      return {
        supported: false,
        reason: 'nothingRevertable',
        fields: [],
        changedAfter: 0,
      };
    }

    if (!(await this.mayRevert(user, log.entityType, log.entityId))) {
      return {
        supported: false,
        reason: 'notAllowed',
        fields: [],
        changedAfter: 0,
      };
    }

    const rowOf = ROW_OF[log.entityType];
    if (
      rowOf &&
      !(await this.logRepo.manager
        .getRepository(rowOf)
        .exists({ where: { id: log.entityId } }))
    ) {
      return {
        supported: false,
        reason: 'gone',
        fields: [],
        changedAfter: 0,
      };
    }

    // A part of a programme that is already the record: «Вернуть» would be
    // refused when pressed — so it is said here, before (13 October 2026).
    if (log.entityType === 'assignment' && this.freeze) {
      const row = await this.assignmentsRepo.findOne({
        where: { id: log.entityId, congregationId: tenantId },
        withDeleted: true,
        select: { id: true, weekStartDate: true, eventType: true },
      });
      if (
        row &&
        (await this.freeze.isFrozen(tenantId, {
          weekStartDate: row.weekStartDate,
          eventType: row.eventType,
        }))
      ) {
        return {
          supported: false,
          reason: 'programmeFrozen',
          fields: [],
          changedAfter: 0,
        };
      }
    }

    const changedAfter = await this.logRepo.count({
      where: {
        congregationId: tenantId,
        entityType: log.entityType,
        entityId: log.entityId,
        createdAt: MoreThan(log.createdAt),
      },
    });

    return { supported: true, fields, changedAfter };
  }

  /** Apply it — through the module's own update, with the caller's rights. */
  async revert(
    tenantId: string,
    id: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    const plan = await this.preview(tenantId, id, user);
    if (!plan.supported) {
      throw new BadRequestException(
        refusal('NOT_REVERTABLE', plan.reason ?? 'Not revertable', {
          reason: plan.reason ?? null,
        }),
      );
    }
    const log = await this.entry(tenantId, id);
    if (log.action === 'DELETE') {
      await this.restorers()[log.entityType](tenantId, log.entityId, user);
      return;
    }
    const rule = this.revertable[log.entityType];
    const dto: Record<string, unknown> = {};
    for (const f of plan.fields) dto[f.field] = f.to;
    await rule.apply(tenantId, log.entityId, dto, user);
  }

  /**
   * «Вернуть» on a deletion (3 December 2026, undo R-03): each kind through
   * its own restore — the strip's — with its rights and rules.
   *
   * Two of them (tasks, service groups) check no rights of their own: their
   * controllers carry the role guard. Here assertMayAsk (administrator
   * only) stands in for it — loosen that, and give those two their check.
   * Each must call stopIfDryRun before its first write: the journal list
   * dry-runs them on every load (restore-dry-run.spec.ts).
   */
  private restorers(): Record<
    string,
    (
      t: string,
      id: string,
      u: AuthenticatedUser,
      o?: RestoreOptions,
    ) => Promise<unknown>
  > {
    return {
      elder_task: (t, id, _u, o) => this.tasks.restoreTask(t, id, o),
      meeting_announcement: (_t, id, u, o) =>
        this.announcements.restore(u, id, o),
      special_event: (t, id, u, o) => this.specialEvents.restore(t, id, u, o),
      service_report: (t, id, u, o) =>
        this.serviceReports.restoreReport(t, u, id, o),
      talk_exchange: (t, id, u, o) => this.talkExchange.restore(t, id, u, o),
      visiting_speaker: (t, id, u, o) =>
        this.visitingSpeakers.restore(t, id, u, o),
      external_congregation: (t, id, u, o) =>
        this.externalCongregations.restore(t, id, u, o),
      service_group: (t, id, _u, o) => this.serviceGroups.restore(t, id, o),
      absence: (t, id, u, o) => this.absences.restore(t, id, u, o),
      co_visit_item: (t, id, u, o) => this.coVisitItems.restore(t, id, u, o),
      pioneer_meeting: (t, id, u, o) =>
        this.pioneerMeetings.restore(t, u, id, o),
    };
  }

  /**
   * Null when the restore would go ahead, otherwise why not. Only the last
   * entry of its row brings it back, and only while the row is kept; then
   * the restore itself is asked, dry — its own checks, nothing written.
   */
  private async restorePlan(
    tenantId: string,
    log: AuditLog,
    user: AuthenticatedUser,
  ): Promise<{
    reason: string | null;
    refusal?: { status: number; body: unknown };
  }> {
    const no = (reason: string) => ({ reason });
    const restore = this.restorers()[log.entityType];
    const table = JOURNAL_RESTORABLE[log.entityType];
    if (!restore || !table) return no('entityNotSupported');
    const [latest] = await this.logRepo.manager.query<{ id: string }[]>(
      `SELECT id FROM audit_logs
        WHERE congregation_id = $1 AND entity_type = $2 AND entity_id = $3
          AND action IN ('CREATE', 'UPDATE', 'DELETE', 'RESTORE')
        ORDER BY created_at DESC, id DESC LIMIT 1`,
      [tenantId, log.entityType, log.entityId],
    );
    if (latest?.id !== log.id) return no('notLatest');
    const kept = await this.logRepo.manager.query<unknown[]>(
      `SELECT 1 FROM "${table}" WHERE id = $1 AND congregation_id = $2 AND deleted_at IS NOT NULL`,
      [log.entityId, tenantId],
    );
    if (kept.length === 0) return no('gone');
    return this.dryRestore(tenantId, log, user);
  }

  /** The restore itself, stopped before its first write. */
  private async dryRestore(
    tenantId: string,
    log: { entityType: string; entityId: string },
    user: AuthenticatedUser,
  ): Promise<{
    reason: string | null;
    refusal?: { status: number; body: unknown };
  }> {
    const restore = this.restorers()[log.entityType];
    if (!restore) return { reason: 'entityNotSupported' };
    try {
      await restore(tenantId, log.entityId, user, { dryRun: true });
      // Returned without reaching its write: nothing to bring back.
      return { reason: 'gone' };
    } catch (e) {
      if (e instanceof RestoreDryRun) return { reason: null };
      if (e instanceof HttpException) {
        const body = e.getResponse() as { code?: string } | string;
        return {
          reason:
            typeof body === 'object' && body?.code ? body.code : 'refused',
          refusal: { status: e.getStatus(), body },
        };
      }
      throw e;
    }
  }

  private parse(json: string | null): Record<string, unknown> {
    if (!json) return {};
    try {
      const parsed: unknown = JSON.parse(json);
      return parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
}
