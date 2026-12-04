import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  IsArray,
  IsISO8601,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ArrayMaxSize,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { TasksService } from './tasks.service';
import { InactiveHoldsService } from './inactive-holds.service';
import { PossibleDuplicateService } from './possible-duplicate.service';
import { AdminNotElderService } from './admin-not-elder.service';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../common/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { TaskAddresseesService } from './task-addressees.service';
import { EldersMeetingRightsService } from './elders-meeting-rights.service';
import { TASK_AREAS } from './task-areas';
import { CongregationClock } from '../common/congregation-clock.service';
import { refusal } from '../common/errors/refusal';

// The one list, shared with the entity's type and checked against the
// database's own constraints by task-areas.spec.ts.
const AREAS = TASK_AREAS;

const ASSIGNEE_KINDS = [
  'people',
  'service_committee',
  'body_of_elders',
] as const;
/** The same three values as a type, so a DTO can carry them onward. */
type AssigneeKind = (typeof ASSIGNEE_KINDS)[number];

export class UpsertMeetingDto {
  @IsOptional() @IsISO8601() date?: string;
  @IsOptional() @IsString() @MaxLength(5) startTime?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) note?: string | null;
  /** A hall from the list, OR a line of one's own — meetings are often at home. */
  @IsOptional() @IsUUID() hallId?: string | null;
  @IsOptional() @IsString() @MaxLength(300) placeText?: string | null;
  /**
   * Accepted and IGNORED for one release (1 December 2026): the minute-taker
   * left with the agenda, but a phone not yet updated still sends it, and the
   * strict pipe would refuse the whole save. Remove once the app is out.
   */
  @IsOptional() @IsUUID() minuteTakerPublisherId?: string | null;
  @IsOptional() @IsUUID() openingPrayerPublisherId?: string | null;
  @IsOptional() @IsUUID() closingPrayerPublisherId?: string | null;
}

/**
 * One recipient of a task (R-12): a brother, a responsibility, a service
 * group, the service committee, the body of elders. Each carries the one id
 * its kind needs.
 */
export class TaskRecipientDto {
  @IsIn([
    'publisher',
    'responsibility',
    'service_group',
    'service_committee',
    'body_of_elders',
  ])
  kind!:
    | 'publisher'
    | 'responsibility'
    | 'service_group'
    | 'service_committee'
    | 'body_of_elders';

  @ValidateIf((r: TaskRecipientDto) => r.kind === 'publisher')
  @IsUUID()
  publisherId?: string;

  @ValidateIf((r: TaskRecipientDto) => r.kind === 'responsibility')
  @IsIn(Object.values(ResponsibilityType))
  responsibility?: string;

  @ValidateIf((r: TaskRecipientDto) => r.kind === 'service_group')
  @IsUUID()
  serviceGroupId?: string;
}

/** «Кому» as the form holds it, before saving. */
export class PreviewRecipientsDto {
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => TaskRecipientDto)
  recipients!: TaskRecipientDto[];
}

export class UpsertTaskDto {
  /**
   * Whom it is for, all kinds in one list (R-12). When sent it decides, and
   * the two fields above are written from it; an app that sends only those
   * keeps working as before.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => TaskRecipientDto)
  recipients?: TaskRecipientDto[];
  /** One is enough, or each marks his own (R-12). */
  @IsOptional() @IsIn(['any', 'each']) completion?: 'any' | 'each';
  @IsOptional() @IsString() @MaxLength(300) title?: string;
  @IsOptional() @IsString() @MaxLength(8000) details?: string | null;
  @IsOptional() @IsIn(AREAS) area?: string;
  @IsOptional() @IsUUID() assigneePublisherId?: string | null;
  @IsOptional()
  @IsIn(ASSIGNEE_KINDS)
  assigneeKind?: AssigneeKind;
  /** Named brothers — only meaningful when the kind is «people». */
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  assigneePublisherIds?: string[];
  @IsOptional() @IsISO8601() dueDate?: string | null;
  @IsOptional() @IsString() @MaxLength(5) dueTime?: string | null;
  /**
   * How far ahead, when the person names a period instead of a date. Turned
   * into a plain date on save — from then on it is an ordinary deadline that
   * can be seen and moved, which is what everybody expects of a date.
   */
  @IsOptional() @IsInt() @Min(1) @Max(60) dueInDays?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) dueInMonths?: number;
  @IsOptional() @IsUUID() eldersMeetingId?: string | null;
  @IsOptional() @IsIn(['open', 'done']) status?: 'open' | 'done';
}

/**
 * Tasks of the body of elders.
 *
 * Elders and admins only, and refused HERE rather than merely hidden in the
 * app: a hidden tab is a convenience, not a barrier. Every elder sees every
 * task — the body decides together, and a task nobody may read is a task
 * nobody will do.
 */
@Controller('tasks')
@UseGuards(RolesGuard)
@Roles(UserRole.ADMIN, UserRole.ELDER)
export class TasksController {
  constructor(
    private readonly service: TasksService,
    private readonly addressees: TaskAddresseesService,
    private readonly rights: EldersMeetingRightsService,
    private readonly clock: CongregationClock,
    private readonly inactiveHolds: InactiveHoldsService,
    private readonly adminNotElder: AdminNotElderService,
    @Optional()
    private readonly possibleDuplicate?: PossibleDuplicateService,
  ) {}

  // ---- Meetings ---------------------------------------------------------

  @Get('meetings')
  listMeetings(@TenantId() tenantId: string) {
    return this.service.listMeetings(tenantId);
  }

  @Post('meetings')
  async createMeeting(
    @TenantId() tenantId: string,
    @Body() dto: UpsertMeetingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // Naming the evening asks what changing one asks: the coordinator, his
    // assistant, or an administrator.
    await this.mustBuild(user);
    return this.service.createMeeting(
      tenantId,
      { ...dto, date: dto.date as string },
      user?.id ?? null,
    );
  }

  /**
   * Changing and deleting a meeting belong to whoever arranges it.
   *
   * They were open to every elder — an oversight, and the kind that only shows
   * itself the day somebody deletes an evening he did not arrange. The guard
   * on the class admits elders; inside, they ask for more.
   */
  @Patch('meetings/:id')
  async updateMeeting(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @Body() dto: UpsertMeetingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.mustBuild(user);
    return this.service.updateMeeting(tenantId, id, dto);
  }

  @Delete('meetings/:id')
  async removeMeeting(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.mustBuild(user);
    return this.service.removeMeeting(tenantId, id, user.id);
  }

  private async mustBuild(user: AuthenticatedUser): Promise<void> {
    if (!(await this.rights.mayArrange(user))) {
      throw new ForbiddenException(refusal('AGENDA_FORBIDDEN', 'Not allowed'));
    }
  }

  /** Whether THIS person may arrange the meeting. */
  @Get('meetings/:id/rights')
  async meetingRights(@CurrentUser() user: AuthenticatedUser) {
    return { mayBuild: await this.rights.mayArrange(user) };
  }

  /**
   * Approve it, and let the body know.
   *
   * The one act that makes a planned meeting known: word goes out to every
   * elder with the day, the hour and the place. Approving twice sends word
   * once.
   */
  @Post('meetings/:id/approve')
  async approve(
    @Param('id') id: string,
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.mustBuild(user);
    return this.service.approveMeeting(tenantId, id, user);
  }

  // ---- The agenda -------------------------------------------------------

  @Get('agenda')
  async agenda(
    @TenantId() tenantId: string,
    @Query('meetingId') meetingId?: string,
  ) {
    const today = await this.clock.todayFor(tenantId);
    return this.service.agenda(tenantId, meetingId ?? null, today);
  }

  // ---- Tasks ------------------------------------------------------------

  @Get()
  list(
    @TenantId() tenantId: string,
    @Query('status') status?: 'open' | 'done',
  ) {
    return this.service.listTasks(tenantId, status);
  }

  /**
   * «Замена назначений»: whose the task is and what is still his, read as
   * the card is shown (1 November 2026). Elders and admins only, like the
   * whole of this controller — the name of an inactive brother is theirs.
   */
  /** «Администратор не старейшина»: whose account it is (elders only). */
  @Get(':id/admin-not-elder')
  adminNotElderOf(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.adminNotElder.forTask(tenantId, id);
  }

  /** «Возможно, одна и та же карточка»: the two cards (elders only). */
  @Get(':id/possible-duplicate')
  possibleDuplicateOf(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.possibleDuplicate!.forTask(tenantId, id);
  }

  /** «Это разные люди» — remembered, and the task closes. */
  @Post(':id/possible-duplicate/distinct')
  @HttpCode(200)
  async possibleDuplicateDistinct(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.possibleDuplicate!.markDistinct(tenantId, id, user?.id ?? null);
    return { ok: true };
  }

  @Get(':id/inactive-holds')
  async inactiveHoldsOf(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.inactiveHolds.forTask(
      tenantId,
      id,
      await this.clock.todayFor(tenantId),
    );
  }

  /**
   * Why a brother must not audit the accounts, per brother.
   *
   * Asked by the form as the choice is made, so the answer arrives before the
   * save rather than as a refusal after it. Two of the three are refusals and
   * one is advice — the caller is told which, and the wording is the app's.
   */
  @Get('audit-objections')
  async auditObjections(
    @TenantId() tenantId: string,
    @Query('publisherIds') publisherIds?: string,
  ) {
    const ids = (publisherIds ?? '').split(',').filter(Boolean);
    const out: Record<string, string> = {};
    for (const id of ids) {
      const reason = await this.addressees.auditObjection(tenantId, id);
      if (reason) out[id] = reason;
    }
    return out;
  }

  /**
   * Whom these recipients reach today, and which of them are not elders —
   * for the form, before saving (R-12). Elders and admins, as the class.
   */
  @Post('recipients-preview')
  @HttpCode(200)
  previewRecipients(
    @TenantId() tenantId: string,
    @Body() dto: PreviewRecipientsDto,
  ) {
    return this.service.previewRecipients(tenantId, dto.recipients);
  }

  @Post()
  async create(
    @TenantId() tenantId: string,
    @Body() dto: UpsertTaskDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const saved = await this.service.createTask(
      tenantId,
      { ...dto, title: dto.title as string } as never,
      user?.id ?? null,
    );
    // The task as the list shows it — whom it reaches included — so the form
    // refills from the same shape it was opened with.
    return this.service.view(tenantId, saved.id);
  }

  @Patch(':id')
  async update(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @Body() dto: UpsertTaskDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const saved = await this.service.updateTask(
      tenantId,
      id,
      dto as never,
      user?.id ?? null,
    );
    return this.service.view(tenantId, saved.id);
  }

  @Delete(':id')
  remove(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.service.removeTask(tenantId, id);
  }

  /**
   * Who set the task and what changed since — read from the journal, which
   * an elder who is not an administrator cannot open (3 December 2026). The
   * journal carries no words of a task, so neither does this.
   */
  @Get(':id/history')
  history(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.taskHistory(tenantId, id);
  }

  /** «Отменить» after a delete: the same task comes back. */
  @Post(':id/restore')
  @HttpCode(200)
  restore(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.restoreTask(tenantId, id);
  }
}
