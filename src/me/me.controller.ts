import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { MeService } from './me.service';
import { MePendingService } from './me-pending.service';
import { DataRightsService } from './data-rights.service';
import { EraseAccountDto } from './dto/erase-account.dto';
import { UpdateMyContactsDto } from './dto/update-my-contacts.dto';
import { UpdateNotificationPreferenceDto } from './dto/update-notification-preference.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationReachService } from '../notifications/notification-reach.service';
import { InboxService } from '../notifications/inbox.service';
import { ReportPushStateDto } from './dto/report-push-state.dto';
import { SetReminderLadderDto } from './dto/set-reminder-ladder.dto';
import { TestNotificationDto } from './dto/test-notification.dto';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { TasksService } from '../tasks/tasks.service';
import { StageAllowed } from '../common/stage';
import { refusal } from '../common/errors/refusal';

/**
 * Aggregated "my" views for the signed-in member. Open to any authenticated
 * user; everything is scoped to the publisher linked to their login
 * (publisher.userId) and returns an empty list when no publisher is linked.
 */
@Controller('me')
export class MeController {
  constructor(
    private readonly service: MeService,
    private readonly notifications: NotificationsService,
    private readonly reach: NotificationReachService,
    private readonly inboxService: InboxService,
    private readonly dataRights: DataRightsService,
    private readonly tasks: TasksService,
    private readonly pendingService: MePendingService,
  ) {}

  @Get('assignments')
  myAssignments(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.myAssignments(tenantId, user.id);
  }

  @Get('weeks')
  myWeeks(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.myWeeks(tenantId, user.id);
  }

  /** A publisher updating their own contacts (phone, e-mail, address). */
  @Patch('publisher/contacts')
  updateMyContacts(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateMyContactsDto,
  ) {
    return this.service.updateMyContacts(tenantId, user.id, dto);
  }

  /** "My contacts are still correct" — the yearly check, without edits. */
  @Post('publisher/contacts/confirm')
  @HttpCode(200)
  confirmMyContacts(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.confirmMyContacts(tenantId, user.id);
  }

  // The stage screen reads this (common/stage.ts).
  @StageAllowed()
  @Get('publisher')
  myPublisher(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.myPublisher(tenantId, user.id);
  }

  /**
   * The open tasks put on ME — and nothing else.
   *
   * The tasks section belongs to the elders, and that stays: a brother has no
   * business reading what the body is working through. But a task given to him
   * and invisible to him is not a task, it is a telephone call somebody still
   * has to make. This route is the narrow answer: his own, whichever way they
   * were addressed, and refused by the server to anybody asking about another.
   */
  /**
   * What is waiting for this person: the report, their contacts, the tasks
   * that are due. One request instead of four, and no role to check — it
   * answers about nobody but the caller.
   */
  @Get('pending')
  pending(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.pendingService.pending(tenantId, user);
  }

  @Get('tasks')
  async myTasks(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const me = await this.service.myPublisher(tenantId, user.id);
    const card = (me as { publisher?: { id?: string } })?.publisher;
    if (!card?.id) return [];
    return this.tasks.myTasks(tenantId, card.id);
  }

  /**
   * «Сделано» from the one who does it (R-12, 3 December 2026). Only a task
   * that reaches him today — refused by the service otherwise. One is
   * enough: it closes under his name. Each his own: his mark is kept, and the
   * last one closes it.
   */
  @Post('tasks/:id/done')
  @HttpCode(200)
  async markTaskDone(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const card = await this.myCard(tenantId, user);
    return this.tasks.markDone(tenantId, id, card, user.id);
  }

  /**
   * «Отменить» — his own marks, and the closing they caused; nothing else.
   * `?keys=g:…,r:…` — only those recipients: the strip after «Сделано» takes
   * back what that press marked, not a part marked earlier (4 December 2026).
   * Without it, the card's «Отменить» takes back his whole part.
   */
  @Delete('tasks/:id/done')
  async unmarkTaskDone(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('keys') keys?: string,
  ) {
    const card = await this.myCard(tenantId, user);
    return this.tasks.unmarkDone(
      tenantId,
      id,
      card,
      user.id,
      recipientKeys(keys),
    );
  }

  /** The caller's own card; without one there is no task of his. */
  private async myCard(
    tenantId: string,
    user: AuthenticatedUser,
  ): Promise<string> {
    const me = await this.service.myPublisher(tenantId, user.id);
    const id = (me as { publisher?: { id?: string } })?.publisher?.id;
    if (!id) throw new NotFoundException('Task not found');
    return id;
  }

  /**
   * What this person hears about, and the switch for each. Personal settings,
   * so they hang off /me and need no role: everyone decides for themselves.
   */
  @Get('notification-preferences')
  notificationPreferences(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.getPreferences(user.id);
  }

  @Patch('notification-preferences')
  setNotificationPreference(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateNotificationPreferenceDto,
  ) {
    return this.notifications.setPreference(user.id, dto.category, dto.enabled);
  }

  /**
   * «Отправить пробное» — one notification to the caller's own devices, now.
   * The answer says where it went, or that there was nowhere to send it.
   */
  @Post('notifications/test')
  @HttpCode(200)
  testNotification(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TestNotificationDto,
  ) {
    return this.notifications.sendTest(tenantId, user.id, user.uiLanguage, dto);
  }

  /** How often my own assignments are recalled. */
  @Get('reminder-ladder')
  reminderLadder(@CurrentUser() user: AuthenticatedUser) {
    return this.reach.ladderOf(user.id);
  }

  @Patch('reminder-ladder')
  setReminderLadder(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SetReminderLadderDto,
  ) {
    return this.reach.setLadder(user.id, dto.ladder);
  }

  /**
   * Everything the app has told me lately, whether or not a device took it —
   * and up to when I have read it. See InboxService.
   */
  @Get('inbox')
  inbox(@TenantId() tenantId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.inboxService.read(tenantId, user.id);
  }

  /** I have opened the list. */
  @Post('inbox/seen')
  @HttpCode(204)
  async inboxSeen(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.inboxService.markSeen(user.id);
  }

  /** Whether the phone app is already registered for me. */
  @Get('devices')
  devices(@CurrentUser() user: AuthenticatedUser) {
    return this.reach.devicesOf(user.id);
  }

  /** The device's own account of where it stands with notifications. */
  @Post('push-state')
  @HttpCode(204)
  async reportPushState(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ReportPushStateDto,
  ): Promise<void> {
    await this.reach.reportState(user.id, dto.state);
  }

  @Get('export')
  exportMyData(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.dataRights.exportMyData(tenantId, user.id);
  }

  @Post('erase')
  @HttpCode(200)
  eraseMyAccount(
    @TenantId() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: EraseAccountDto,
  ) {
    return this.dataRights.eraseMyAccount(tenantId, user.id, dto.password);
  }
}

/**
 * `keys` of «Отменить»: recipient keys, comma-separated; anything else is
 * refused rather than read as «all».
 */
function recipientKeys(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const keys = raw.split(',').filter(Boolean);
  const KEY =
    /^(p:[0-9a-f-]{36}|g:[0-9a-f-]{36}|r:[a-z_]{1,64}|service_committee|body_of_elders)$/;
  if (
    keys.length === 0 ||
    keys.length > 60 ||
    !keys.every((k) => KEY.test(k))
  ) {
    throw new BadRequestException(
      refusal('INVALID_FIELD', 'keys are recipient keys.', {
        fields: [{ field: 'keys', rules: ['matches'] }],
      }),
    );
  }
  return keys;
}
