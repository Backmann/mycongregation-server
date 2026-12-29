import { TerritoryRemindersService } from '../territories/territory-reminders.service';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { NotHeldService } from '../not-held/not-held.service';
import { PioneerMeetingsService } from '../pioneer-meetings/pioneer-meetings.service';
import { CoVisitFolderService } from '../co-visit-folder/co-visit-folder.service';
import { CoVisitNoticeService } from '../co-visit-items/co-visit-notice.service';
import { AttendanceReminderService } from '../meeting-attendance/attendance-reminder.service';
import { Cron } from '@nestjs/schedule';
import { MemorialService } from '../memorial/memorial.service';
import { PublishersService } from '../publishers/publishers.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { AssignmentRemindersService } from '../assignment-reminders/assignment-reminders.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CleaningRemindersService } from '../cleaning/cleaning-reminders.service';
import { CalendarTasksService } from '../tasks/calendar-tasks.service';
import { TaskRemindersService } from '../tasks/task-reminders.service';
import { GroupVisitTasksService } from '../field-service-meetings/group-visit-tasks.service';
import { InactiveHoldsService } from '../tasks/inactive-holds.service';
import { AdminNotElderService } from '../tasks/admin-not-elder.service';
import { MemorialDetailsService } from '../tasks/memorial-details.service';
import { MemorialCampaignService } from '../tasks/memorial-campaign.service';
import { FieldServiceAutomationService } from '../field-service-meetings/field-service-automation.service';
import { EventNotificationsService } from '../special-events/event-notifications.service';
import { AnnualSentService } from '../annual-report/annual-sent.service';
import { MonthlySentService } from '../service-reports/monthly-sent.service';
import { UsersService } from '../users/users.service';
import { ConductRunsService } from '../conduct-runs/conduct-runs.service';
import { ConductLiveService } from '../conduct-live/conduct-live.service';
import { TimekeeperReminderService } from '../conduct-live/timekeeper-reminder.service';
import { ProgrammeNoticeService } from '../assignments/programme-notice.service';
import { TalkAttentionService } from '../talk-exchange/talk-attention.service';
import { TalkConsistencyService } from '../talk-exchange/talk-consistency.service';
import { FieldServiceConsistencyService } from '../field-service-meetings/field-service-consistency.service';
import { LocalNeedsRemindersService } from '../local-needs/local-needs-reminders.service';
import { AuxApplicationsService } from '../auxiliary-pioneers/aux-applications.service';
import { LocalNeedsService } from '../local-needs/local-needs.service';
import { SCHOOL_SYNC, type SchoolSync } from '../pioneer-school/school-sync';
import { CardMergeService } from '../publishers/card-merge.service';
import { PossibleDuplicateService } from '../tasks/possible-duplicate.service';
import { CartRemindersService } from '../cart-weeks/cart-reminders.service';
import { SchoolAbsencesService } from '../special-events/school-absences.service';
import { ConventionRulesService } from '../announcements/convention-rules.service';

@Injectable()
export class ScheduledJobsService {
  private readonly logger = new Logger(ScheduledJobsService.name);

  constructor(
    private readonly publishersService: PublishersService,
    private readonly pushNotificationsService: PushNotificationsService,
    private readonly notifications: NotificationsService,
    private readonly auditLogService: AuditLogService,
    private readonly cleaningReminders: CleaningRemindersService,
    private readonly calendarTasks: CalendarTasksService,
    private readonly taskReminders: TaskRemindersService,
    private readonly groupVisitTasks: GroupVisitTasksService,
    private readonly inactiveHolds: InactiveHoldsService,
    private readonly adminNotElder: AdminNotElderService,
    private readonly memorialDetails: MemorialDetailsService,
    private readonly fieldServiceAutomation: FieldServiceAutomationService,
    private readonly memorial: MemorialService,
    private readonly eventNotifications: EventNotificationsService,
    private readonly annualSent: AnnualSentService,
    private readonly monthlySent: MonthlySentService,
    private readonly assignmentReminders: AssignmentRemindersService,
    private readonly users: UsersService,
    private readonly conductRuns: ConductRunsService,
    private readonly conductLive: ConductLiveService,
    private readonly programmeNotices: ProgrammeNoticeService,
    private readonly talkAttention: TalkAttentionService,
    /** The morning comparison of the talk journal and the programme. */
    @Optional()
    private readonly talkConsistency?: TalkConsistencyService,
    @Optional()
    private readonly fieldServiceConsistency?: FieldServiceConsistencyService,
    /** «Местные потребности» without a topic — the coordinator hears of it. */
    @Optional()
    private readonly localNeedsReminders?: LocalNeedsRemindersService,
    @Optional()
    private readonly localNeeds?: LocalNeedsService,
    /** Applications to serve as an auxiliary pioneer: reminders, open places. */
    @Optional()
    private readonly auxApplications?: AuxApplicationsService,
    /** The pioneer schools' absences, brought in line each night. */
    @Optional()
    @Inject(SCHOOL_SYNC)
    private readonly schools?: SchoolSync,
    /** The annual meeting with the pioneers: the body's task, reminders. */
    @Optional()
    private readonly pioneerMeetings?: PioneerMeetingsService,
    @Optional()
    private readonly attendanceReminder?: AttendanceReminderService,
    /** Merged cards: after thirty days the merge is final, its record goes. */
    @Optional()
    private readonly cardMerge?: CardMergeService,
    @Optional()
    private readonly possibleDuplicates?: PossibleDuplicateService,
    /** The folder for the circuit overseer (S-61): reminders, page 2 erased. */
    @Optional()
    private readonly coVisitFolder?: CoVisitFolderService,
    @Optional()
    private readonly coVisitNotices?: CoVisitNoticeService,
    /** The stand: sign-up closing, a plan not published, a permit ending. */
    @Optional()
    private readonly cartReminders?: CartRemindersService,
    /** Assignments left on meetings that are not held: one notice to the editor. */
    @Optional()
    private readonly notHeld?: NotHeldService,
    /** The territories: two weeks before the day; a territory to take back. */
    @Optional()
    private readonly territoryReminders?: TerritoryRemindersService,
    /** The Kingdom Ministry School's absences: appointments change. */
    @Optional()
    private readonly schoolAbsences?: SchoolAbsencesService,
    /** Before a convention: the chairman's item and the overseer's tasks. */
    @Optional()
    private readonly conventionRules?: ConventionRulesService,
    /** «Кампания приглашения на Вечерю» (Memorial R-40). */
    @Optional()
    private readonly memorialCampaign?: MemorialCampaignService,
    @Optional()
    private readonly timekeeperReminder?: TimekeeperReminderService,
  ) {}

  /**
   * Before a convention (announcements R-05, 26 November 2026): the programme
   * on the screens on the chairman's list three weeks ahead of the last
   * midweek meeting before a circuit assembly, and the overseer's tasks.
   */
  @Cron('15 8 * * *', {
    name: 'convention-rules',
    timeZone: 'Europe/Berlin',
  })
  async handleConventionRules(): Promise<void> {
    try {
      const r = await this.conventionRules?.tick();
      if (r && r.placed + r.tasks > 0) {
        this.logger.log(
          `convention rules: placed ${r.placed}, tasks ${r.tasks}`,
        );
      }
    } catch (err) {
      this.logger.error(`convention rules failed: ${String(err)}`);
    }
  }

  /**
   * The territories (11 November 2026): the holder two weeks before his
   * territory is due, the territory servant when a holder has left.
   */
  @Cron('25 8 * * *', {
    name: 'territory-reminders',
    timeZone: 'Europe/Berlin',
  })
  async handleTerritoryReminders(): Promise<void> {
    await this.territoryRemindersDaily();
  }

  private async territoryRemindersDaily(): Promise<void> {
    try {
      const r = await this.territoryReminders?.tick();
      if (r && r.due + r.takeBack > 0) {
        this.logger.log(
          `territory reminders: due ${r.due}, to take back ${r.takeBack}`,
        );
      }
    } catch (err) {
      this.logger.error(`territory reminders failed: ${String(err)}`);
    }
  }

  /**
   * A congress, the Memorial or an event replacing a meeting can leave parts
   * and duties on a meeting that will not take place (8 November 2026). Every
   * quarter of an hour the editors of such a meeting hear of it once; the
   * alert row keeps it to once, and goes when the meeting is cleared.
   */
  @Cron('*/15 * * * *', {
    name: 'not-held-alert',
    timeZone: 'UTC',
  })
  async handleNotHeldAlert(): Promise<void> {
    try {
      await this.notHeld?.alertAll();
    } catch (err) {
      this.logger.error(`not-held alert failed: ${(err as Error).message}`);
    }
  }

  /**
   * The stand's own reminders, once a morning (2 November 2026): the day
   * before sign-up closes and the day it does, a week about to begin with no
   * published plan, a town permit a month from its end. Each carries a key.
   */
  @Cron('45 8 * * *', {
    name: 'cart-reminders',
    timeZone: 'Europe/Berlin',
  })
  async handleCartReminders(): Promise<void> {
    try {
      await this.cartReminders?.tick();
    } catch (err) {
      this.logger.error(`cart reminders failed: ${(err as Error).message}`);
    }
  }

  /**
   * A merge of two cards can be undone for thirty days; its record holds the
   * merged card's personal data, so after that it is deleted (1 November
   * 2026).
   */
  @Cron('35 3 * * *', {
    name: 'card-merge-expiry',
    timeZone: 'Europe/Berlin',
  })
  async handleCardMergeExpiry(): Promise<void> {
    try {
      const n = (await this.cardMerge?.expire()) ?? 0;
      if (n > 0) this.logger.log(`card merges made final: ${n}`);
    } catch (e) {
      this.logger.error(`card merge expiry failed: ${String(e)}`);
    }
  }

  /**
   * The annual meeting of the elders with the pioneers (S-211): the body's
   * task in November, and — each evening — tomorrow's meeting to everyone it
   * concerns, the one a week away to the elder who prepares it.
   */
  @Cron('40 8 * * *', {
    name: 'pioneer-meeting-task',
    timeZone: 'Europe/Berlin',
  })
  async handlePioneerMeetingTask(): Promise<void> {
    try {
      await this.pioneerMeetings?.ensureTasks();
    } catch (err) {
      this.logger.error(
        `pioneer-meeting task failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * «Посещаемость встречи — … сегодня ещё не внесена», at 20:00 in the
   * congregation's own time (31 October 2026). Every quarter of an hour; the
   * service acts only in that hour, and its key keeps it to once a meeting.
   */
  @Cron('*/15 * * * *', {
    name: 'attendance-reminder',
    timeZone: 'UTC',
  })
  async handleAttendanceReminder(): Promise<void> {
    try {
      await this.attendanceReminder?.run();
    } catch (err) {
      this.logger.error(
        `attendance reminder failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * The folder for the circuit overseer (17 November 2026): the S-62 a month
   * before its date, the open items a week before the Tuesday, page 2
   * erased the day after the visit. Each reminder once — its key says so.
   */
  @Cron('50 8 * * *', {
    name: 'co-visit-folder',
    timeZone: 'Europe/Berlin',
  })
  async handleCoVisitFolder(): Promise<void> {
    try {
      await this.coVisitFolder?.daily();
    } catch (err) {
      this.logger.error(
        `co-visit folder round failed: ${(err as Error).message}`,
      );
    }
  }

  @Cron('5 18 * * *', {
    name: 'pioneer-meeting-remind',
    timeZone: 'Europe/Berlin',
  })
  async handlePioneerMeetingRemind(): Promise<void> {
    try {
      await this.pioneerMeetings?.remindEvening();
    } catch (err) {
      this.logger.error(
        `pioneer-meeting reminders failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Trips of ours that need a brother, 14 and 7 days before, and trips that
   * came into question — once a day, in the morning (23 October 2026).
   */
  @Cron('10 8 * * *', {
    name: 'talk-attention',
    timeZone: 'Europe/Berlin',
  })
  async handleTalkAttention(): Promise<void> {
    try {
      await this.talkAttention.runDaily();
    } catch (e) {
      this.logger.error(`talk attention failed: ${String(e)}`);
    }
  }

  /**
   * A «Местные потребности» part still without a topic, 14 and 7 days
   * before its meeting — to the body of elders' coordinator only
   * (28 October 2026).
   */
  @Cron('20 8 * * *', {
    name: 'local-needs-reminder',
    timeZone: 'Europe/Berlin',
  })
  async handleLocalNeedsReminder(): Promise<void> {
    try {
      await this.localNeedsReminders?.runDaily();
    } catch (e) {
      this.logger.error(`local needs reminder failed: ${String(e)}`);
    }
  }

  /**
   * Applications to serve as an auxiliary pioneer (29 October 2026): one
   * whose months are over leaves quietly; a place three days without an
   * answer is reminded once, and opened to the other elders when its holder
   * is written away.
   */
  @Cron('30 8 * * *', {
    name: 'aux-applications',
    timeZone: 'Europe/Berlin',
  })
  async handleAuxApplications(): Promise<void> {
    try {
      await this.auxApplications?.runDaily();
    } catch (e) {
      this.logger.error(`aux applications failed: ${String(e)}`);
    }
  }

  /** Each time a local-needs topic was given is kept two years. */
  @Cron('25 3 * * *', {
    name: 'local-needs-history',
    timeZone: 'Europe/Berlin',
  })
  async handleLocalNeedsHistory(): Promise<void> {
    try {
      const n = (await this.localNeeds?.pruneHistory()) ?? 0;
      if (n > 0) this.logger.log(`local needs: ${n} old uses deleted`);
    } catch (e) {
      this.logger.error(`local needs history failed: ${String(e)}`);
    }
  }

  /**
   * The lunch bag for the guest speaker: its bringer hears of it the evening
   * two days before — Friday for a Sunday (Lionel, 25 October 2026).
   */
  @Cron('0 18 * * *', {
    name: 'guest-lunch-bag',
    timeZone: 'Europe/Berlin',
  })
  async handleGuestLunchBag(): Promise<void> {
    try {
      await this.talkAttention.runLunchBagEvening();
    } catch (e) {
      this.logger.error(`guest lunch bag failed: ${String(e)}`);
    }
  }

  /**
   * Do the talk journal and the weekend programme still say the same for the
   * weeks ahead? Each morning, before the day's notices; the administrators
   * hear of a difference (23 October 2026).
   */
  @Cron('50 7 * * *', {
    name: 'talk-consistency',
    timeZone: 'Europe/Berlin',
  })
  async handleTalkConsistency(): Promise<void> {
    try {
      await this.talkConsistency?.runDaily();
    } catch (e) {
      this.logger.error(`talk consistency failed: ${String(e)}`);
    }
  }

  /**
   * The field-service meetings ahead against what has changed since they
   * were planned — after the night's automation, before the day begins
   * (24 October 2026).
   */
  @Cron('55 7 * * *', {
    name: 'field-service-consistency',
    timeZone: 'Europe/Berlin',
  })
  async handleFieldServiceConsistency(): Promise<void> {
    try {
      await this.fieldServiceConsistency?.runDaily();
    } catch (e) {
      this.logger.error(`field-service check failed: ${String(e)}`);
    }
  }

  /**
   * Edits of a published meeting — every minute: ten minutes after the last
   * edit (one minute when the meeting is near), at 18:00 when held for the
   * evening, never at night (assignments/programme-notice.service.ts).
   */
  @Cron('* * * * *', {
    name: 'programme-notices',
    timeZone: 'UTC',
  })
  async handleProgrammeNotices(): Promise<void> {
    try {
      await this.programmeNotices.runDue();
    } catch (err) {
      this.logger.error('[ProgrammeNotices] pass failed', err as Error);
    }
  }

  /**
   * A published visit week edited — every minute: its people are told ten
   * minutes after the last edit, never at night (co-visit-notice.service.ts).
   */
  @Cron('* * * * *', {
    name: 'co-visit-notices',
    timeZone: 'UTC',
  })
  async handleCoVisitNotices(): Promise<void> {
    try {
      await this.coVisitNotices?.tick();
    } catch (err) {
      this.logger.error('[CoVisitNotices] pass failed', err as Error);
    }
  }

  /**
   * The stand's published plan — every minute: its people are told ten
   * minutes after the last change, and whoever arranges hears of somebody
   * who will not come (cart-weeks.service.ts).
   */
  @Cron('* * * * *', { name: 'cart-changes', timeZone: 'UTC' })
  async handleCartChanges(): Promise<void> {
    try {
      await this.cartReminders?.minute();
    } catch (err) {
      this.logger.error('[CartChanges] pass failed', err as Error);
    }
  }

  /**
   * Duties given or taken away — every 5 minutes, once the coordinator has
   * stopped editing. Marks of what was said make a repeated pass silent.
   */
  @Cron('*/5 * * * *', {
    name: 'duty-notices',
    timeZone: 'UTC',
  })
  async handleDutyNotices(): Promise<void> {
    try {
      await this.assignmentReminders.announceDuties();
    } catch (err) {
      this.logger.error('[DutyNotices] pass failed', err as Error);
    }
  }

  /**
   * The evening digest of a person's own assignments — every 15 minutes, said
   * between 18:00 and 21:00 in the congregation's own time. The digest's key
   * carries the day, so a repeated tick says nothing new.
   */
  @Cron('*/15 * * * *', {
    name: 'assignment-reminders',
    timeZone: 'UTC',
  })
  async handleAssignmentReminders(): Promise<void> {
    try {
      await this.assignmentReminders.tick();
    } catch (err) {
      this.logger.error('[AssignmentReminders] tick failed', err as Error);
    }
  }

  /**
   * Events entered, changed or removed — every minute: told once their
   * keeper has left them alone (special-events/event-told.ts).
   */
  @Cron('* * * * *', { name: 'event-changes', timeZone: 'UTC' })
  async handleEventChanges(): Promise<void> {
    try {
      await this.eventNotifications.tellSettled();
    } catch (err) {
      this.logger.error('[EventChanges] pass failed', err as Error);
    }
  }

  /**
   * «Tomorrow — …» for the congregation's events — every 15 minutes, sent
   * between 18:00 and 21:00 in the congregation's own time on the evening
   * before. The key carries the day, so a repeated tick sends nothing.
   */
  @Cron('*/15 * * * *', {
    name: 'event-reminders',
    timeZone: 'UTC',
  })
  async handleEventReminders(): Promise<void> {
    try {
      await this.eventNotifications.remindEveningBefore();
    } catch (err) {
      this.logger.error('[EventReminders] tick failed', err as Error);
    }
    // The invited are also reminded a week ahead (10 November 2026).
    try {
      await this.eventNotifications.remindWeekBefore();
    } catch (err) {
      this.logger.error('[EventReminders] week-before failed', err as Error);
    }
  }

  /**
   * «The Memorial is tomorrow» — every 15 minutes, sent after 19:00 in the
   * congregation's own timezone on the evening before. The service decides
   * whether anything is due; a repeated tick sends nothing, because the
   * notification key already carries the evening.
   */
  @Cron('*/15 * * * *', {
    name: 'memorial-reminders',
    timeZone: 'UTC',
  })
  async handleMemorialReminders(): Promise<void> {
    try {
      await this.memorial.remindEveningBefore();
    } catch (err) {
      this.logger.error('[MemorialReminders] tick failed', err as Error);
    }
  }

  /**
   * Cleaning reminders — every 15 minutes. Each tick checks, per congregation
   * and in its local timezone, whether a reminder is due: 2h before each
   * meeting (after-meeting group), Monday 09:00 (weekly group + windows), and
   * 2h before the day the weekly group agreed on. A reminder_log row makes
   * every send idempotent, so delayed ticks or restarts never double-send.
   * The cadence must match TICK_MINUTES in CleaningRemindersService.
   */
  @Cron('*/15 * * * *', {
    name: 'cleaning-reminders',
    timeZone: 'UTC',
  })
  async handleCleaningReminders(): Promise<void> {
    try {
      await this.cleaningReminders.runTick();
    } catch (err) {
      this.logger.error('[CleaningReminders] tick failed', err as Error);
    }
  }

  /**
   * «Встреча в 19:00: время ведёте вы» — every 5 minutes, sent in the last
   * quarter of an hour before a meeting (R-86). The key carries the meeting,
   * so a repeated tick sends nothing.
   */
  @Cron('*/5 * * * *', {
    name: 'timekeeper-reminder',
    timeZone: 'UTC',
  })
  async handleTimekeeperReminder(): Promise<void> {
    try {
      await this.timekeeperReminder?.run();
    } catch (err) {
      this.logger.error('[TimekeeperReminder] tick failed', err as Error);
    }
  }

  /**
   * Deliver notifications whose hour has come — every 5 minutes.
   *
   * Anything raised outside the congregation's waking hours waits in the
   * outbox with a `not_before`; this is what lets it out in the morning. A
   * tick that finds nothing due does nothing, which is the usual case.
   */
  @Cron('*/5 * * * *', {
    name: 'notification-outbox-deliver',
    timeZone: 'UTC',
  })
  async handleNotificationOutbox(): Promise<void> {
    try {
      const { sent } = await this.notifications.deliverDue();
      if (sent > 0) this.logger.log(`[Notifications] delivered=${sent}`);
    } catch (err) {
      this.logger.error('[Notifications] delivery tick failed', err as Error);
    }
  }

  /** Prune the outbox nightly at 04:15 UTC — see NotificationsService. */
  /**
   * Put the calendar's own work on the list.
   *
   * Nightly and early, so a thing that starts today is there before anybody
   * opens the app. Creating is idempotent — a period already offered is
   * skipped — so running twice costs nothing and a missed night catches up by
   * itself.
   */
  /**
   * The body's own reminders — given, tomorrow, two hours before, still late.
   *
   * Every fifteen minutes because «two hours before» needs a fine enough sieve;
   * each reminder carries a key, so a pass that finds nothing new sends
   * nothing at all.
   */
  @Cron('*/15 * * * *', {
    name: 'task-reminders',
    timeZone: 'Europe/Berlin',
  })
  async handleTaskReminders(): Promise<void> {
    try {
      await this.taskReminders.runDue();
    } catch (e) {
      this.logger.error(`task reminders failed: ${String(e)}`);
    }
    // Raised when a group has gone the service year without a visit, and
    // lowered again by itself when one is planned. On its own: a failure in
    // one used to skip the other every quarter of an hour (sync audit L10).
    try {
      await this.groupVisitTasks.ensureForToday();
    } catch (e) {
      this.logger.error(`group visit tasks failed: ${String(e)}`);
    }
    // «Замена назначений»: raised for a publisher who became inactive with
    // something still his, lowered when nothing is left (1 November 2026).
    try {
      await this.inactiveHolds.syncAll();
    } catch (e) {
      this.logger.error(`inactive holds failed: ${String(e)}`);
    }
    // «Администратор не старейшина»: told, never taken (1 November 2026).
    try {
      await this.adminNotElder.syncAll();
    } catch (e) {
      this.logger.error(`admin-not-elder failed: ${String(e)}`);
    }
    // «Указать время и место Вечери» (27 November 2026).
    try {
      await this.memorialDetails.syncAll();
    } catch (e) {
      this.logger.error(`memorial details failed: ${String(e)}`);
    }
    // «Кампания приглашения на Вечерю» (Memorial R-40, 29 November 2026).
    try {
      await this.memorialCampaign?.syncAll();
    } catch (e) {
      this.logger.error(
        `memorial campaign failed: ${(e as Error)?.constructor?.name}`,
      );
    }
    // «Возможно, одна и та же карточка» (1 November 2026).
    try {
      await this.possibleDuplicates?.syncAll();
    } catch (e) {
      this.logger.error(`possible duplicates failed: ${String(e)}`);
    }
  }

  /**
   * The month of field-service meetings prepared, reminded about and
   * published without being asked — once a night, each congregation on its
   * own day. After the calendar tasks, so the task it raises joins a whole
   * list.
   */
  @Cron('40 3 * * *', {
    name: 'field-service-automation',
    timeZone: 'Europe/Berlin',
  })
  async handleFieldServiceAutomation(): Promise<void> {
    try {
      await this.fieldServiceAutomation.ensureForToday();
    } catch (e) {
      this.logger.error(`field-service automation failed: ${String(e)}`);
    }
  }

  @Cron('30 3 * * *', {
    name: 'calendar-tasks',
    timeZone: 'Europe/Berlin',
  })
  async handleCalendarTasks(): Promise<void> {
    try {
      await this.calendarTasks.ensureForToday();
    } catch (e) {
      this.logger.error(`calendar tasks failed: ${String(e)}`);
    }
  }

  /**
   * The pioneer schools still to come against the meeting days, once a
   * night (24 October 2026): a change of the meeting settings reaches the
   * school's absences here; a visit, an assembly or the Memorial already
   * does when it is saved.
   */
  @Cron('20 3 * * *', {
    name: 'pioneer-school-absences',
    timeZone: 'Europe/Berlin',
  })
  async handlePioneerSchoolAbsences(): Promise<void> {
    try {
      await this.schools?.resyncUpcoming();
    } catch (e) {
      this.logger.error(`pioneer school absences failed: ${String(e)}`);
    }
  }

  /**
   * The Kingdom Ministry Schools still to come, once a night (19 November
   * 2026): a brother appointed or no longer appointed since the school was
   * saved is invited or not, and his absence follows.
   */
  @Cron('22 3 * * *', {
    name: 'kingdom-ministry-school-absences',
    timeZone: 'Europe/Berlin',
  })
  async handleSchoolAbsences(): Promise<void> {
    try {
      await this.schoolAbsences?.resyncUpcoming();
    } catch (e) {
      this.logger.error(`school absences failed: ${String(e)}`);
    }
  }

  /**
   * The annual report's own calendar: from 1 September «save what was sent»
   * on the secretary's list, and from 21 September the year frozen as the app
   * counts it if nobody did. After the calendar tasks, so the list is whole.
   */
  @Cron('35 3 * * *', {
    name: 'annual-report-sent',
    timeZone: 'Europe/Berlin',
  })
  async handleAnnualReportSent(): Promise<void> {
    try {
      const done = await this.annualSent.nightly();
      if (done > 0) this.logger.log(`annual report: ${done} change(s)`);
    } catch (e) {
      this.logger.error(`annual report round failed: ${String(e)}`);
    }
    // The S-1 of a month whose deadline has passed and that nobody closed:
    // kept as the app counts it, so it stops moving.
    try {
      const frozen = await this.monthlySent.nightly();
      if (frozen > 0) this.logger.log(`S-1 frozen: ${frozen}`);
    } catch (e) {
      this.logger.error(`S-1 freeze round failed: ${String(e)}`);
    }
  }

  /**
   * Sessions that can no longer be used — nightly, 04:20 UTC. See
   * UsersService.forgetDeadSessions for what may go and what must stay.
   */
  @Cron('20 4 * * *', {
    name: 'dead-sessions-cleanup',
    timeZone: 'UTC',
  })
  async handleDeadSessionsCleanup(): Promise<void> {
    try {
      const deleted = await this.users.forgetDeadSessions();
      this.logger.log(
        `[Sessions] dead sessions forgotten — deleted=${deleted}`,
      );
    } catch (err) {
      this.logger.error('[Sessions] cleanup failed', err as Error);
    }
  }

  @Cron('15 4 * * *', {
    name: 'notification-outbox-cleanup',
    timeZone: 'UTC',
  })
  async handleNotificationOutboxCleanup(): Promise<void> {
    try {
      const deleted = await this.notifications.cleanupOld();
      this.logger.log(`[Notifications] outbox cleanup — deleted=${deleted}`);
    } catch (err) {
      this.logger.error('[Notifications] outbox cleanup failed', err as Error);
    }
  }

  /** Daily housekeeping of the reminder ledger. Runs at 04:00 UTC. */
  @Cron('0 4 * * *', {
    name: 'cleaning-reminder-log-cleanup',
    timeZone: 'UTC',
  })
  async handleReminderLogCleanup(): Promise<void> {
    try {
      const deleted = await this.cleaningReminders.cleanupOldLog();
      this.logger.log(`[CleaningReminders] log cleanup — deleted=${deleted}`);
    } catch (err) {
      this.logger.error('[CleaningReminders] log cleanup failed', err as Error);
    }
  }

  /**
   * Nightly job — recompute every active publisher's status from the last
   * 6 months of reports. Skips publishers with a sticky manual override.
   *
   * Runs at 03:00 UTC daily. NestJS Schedule prevents overlapping ticks
   * automatically (if a previous run is still going, the next tick is
   * deferred), so no extra lock is needed for the single-container deploy.
   */
  @Cron('0 3 * * *', {
    name: 'status-recompute-nightly',
    timeZone: 'UTC',
  })
  async handleNightlyStatusRecompute(): Promise<void> {
    this.logger.log('[StatusRecompute] starting nightly run...');
    try {
      const summary = await this.publishersService.recomputeEveryCongregation();
      this.logger.log(
        `[StatusRecompute] done — processed=${summary.processed} ` +
          `updated=${summary.updated} unchanged=${summary.unchanged} ` +
          `skipped(override)=${summary.skipped} errors=${summary.errors} ` +
          `tookMs=${summary.durationMs}`,
      );
    } catch (err: any) {
      this.logger.error(
        '[StatusRecompute] nightly run failed',
        err?.stack ?? err?.message ?? String(err),
      );
    }
  }

  /**
   * Cron — every 30 minutes, fetch Expo push receipts for tickets sent at
   * least 15 minutes ago, update push_receipts.status, and clean up
   * push_tokens whose Expo receipt is DeviceNotRegistered.
   *
   * Runs at :00 and :30 of every hour, UTC. NestJS Schedule prevents
   * overlapping ticks automatically.
   */
  @Cron('*/30 * * * *', {
    name: 'push-receipt-check',
    timeZone: 'UTC',
  })
  async handleReceiptCheck(): Promise<void> {
    this.logger.log('[PushReceipts] starting receipt-check run...');
    const start = Date.now();
    try {
      const summary = await this.pushNotificationsService.checkReceipts();
      const tookMs = Date.now() - start;
      this.logger.log(
        `[PushReceipts] done — checked=${summary.checked} ok=${summary.ok} ` +
          `errors=${summary.errors} tokensDeleted=${summary.tokensDeleted} ` +
          `tookMs=${tookMs}`,
      );
    } catch (err: any) {
      this.logger.error(
        '[PushReceipts] receipt-check run failed',
        err?.stack ?? err?.message ?? String(err),
      );
    }
  }

  /**
   * Cron — daily cleanup of push_receipts older than 7 days. Runs at
   * 03:30 UTC, just after the nightly status recompute, to keep the table
   * small. Expo only retains receipt data for ~24h anyway, so older
   * 'pending' rows are effectively orphans.
   */
  @Cron('30 3 * * *', {
    name: 'push-receipt-cleanup',
    timeZone: 'UTC',
  })
  async handleReceiptCleanup(): Promise<void> {
    this.logger.log('[PushReceiptsCleanup] starting daily cleanup...');
    const start = Date.now();
    try {
      const deleted = await this.pushNotificationsService.cleanupOldReceipts();
      const tookMs = Date.now() - start;
      this.logger.log(
        `[PushReceiptsCleanup] done — deleted=${deleted} tookMs=${tookMs}`,
      );
    } catch (err: any) {
      this.logger.error(
        '[PushReceiptsCleanup] daily cleanup failed',
        err?.stack ?? err?.message ?? String(err),
      );
    }
  }

  /**
   * Cron — daily cleanup of audit_logs older than 12 months, enforcing the
   * retention period stated in the privacy policy (storage limitation,
   * GDPR Art. 5(1)(e)). Runs at 03:45 UTC, after the other nightly jobs.
   */
  @Cron('45 3 * * *', {
    name: 'audit-log-cleanup',
    timeZone: 'UTC',
  })
  async handleAuditLogCleanup(): Promise<void> {
    this.logger.log('[AuditLogCleanup] starting daily cleanup...');
    const start = Date.now();
    try {
      const deleted = await this.auditLogService.cleanupOldAuditLogs();
      await this.auditLogService.forgetDutySnapshots();
      const tookMs = Date.now() - start;
      this.logger.log(
        `[AuditLogCleanup] done — deleted=${deleted} tookMs=${tookMs}`,
      );
    } catch (err: any) {
      this.logger.error(
        '[AuditLogCleanup] daily cleanup failed',
        err?.stack ?? err?.message ?? String(err),
      );
    }
  }

  /**
   * Cron — how a midweek meeting ran is kept SEVEN DAYS, then deleted
   * (Lionel, 14 October 2026; entities/conduct-run.entity.ts). Runs at
   * 03:50 UTC, after the other nightly jobs. Reading checks the age too, so a
   * night this does not run stretches nothing.
   */
  @Cron('50 3 * * *', {
    name: 'conduct-run-cleanup',
    timeZone: 'UTC',
  })
  async handleConductRunCleanup(): Promise<void> {
    try {
      const deleted = await this.conductRuns.deleteExpired();
      // The meeting as it ran live is kept a day — gone with the same pass.
      const live = await this.conductLive.deleteExpired();
      this.logger.log(
        `[ConductRunCleanup] done — deleted=${deleted} live=${live}`,
      );
    } catch (err: any) {
      this.logger.error(
        '[ConductRunCleanup] daily cleanup failed',
        err?.stack ?? err?.message ?? String(err),
      );
    }
  }
}
