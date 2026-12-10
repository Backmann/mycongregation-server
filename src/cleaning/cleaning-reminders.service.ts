import { versionForWeek } from '../common/week-rules';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Congregation } from '../entities/congregation.entity';
import { MeetingSettings } from '../entities/meeting-settings.entity';
import { CleaningAssignment } from '../entities/cleaning-assignment.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { Publisher } from '../entities/publisher.entity';
import { ReminderLog } from '../entities/reminder-log.entity';
import { CleaningSlotType } from '../common/enums/cleaning-slot-type.enum';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import {
  NotificationsService,
  QUIET_FROM_HOUR,
  QUIET_UNTIL_HOUR,
} from '../notifications/notifications.service';
import { SupportedLanguage } from '../common/i18n/supported-languages';
import { DEFAULT_CONGREGATION_TIMEZONE } from '../common/congregation-clock';
import { MeetingAttendanceService } from '../meeting-attendance/meeting-attendance.service';
import { Responsibility } from '../entities/responsibility.entity';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { PICK_LEAD_DAYS } from './cleaning.service';
import { SpecialEvent } from '../entities/special-event.entity';
import { AuditLogService } from '../audit-log/audit-log.service';
import { generalWeeks } from './general-cover';

const LEAD_MINUTES = 120; // push 2 hours before a meeting / planned time
const TICK_MINUTES = 15; // must match the cron cadence
const MONDAY_HOUR = 9; // weekly-group Monday reminder, local time
/** «Choose the day» goes out in waking hours only (cleaning R-03). */
const PICK_FROM_HOUR = 9;
const PICK_UNTIL_HOUR = 20;
/** Thursday before the week, still no day: the leaders and the coordinator. */
const NO_DAY_DOW = 4;
const NO_DAY_HOUR = 18;

/** Wall-clock fields for a given instant in a given IANA timezone. */
interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  isoDow: number; // 1=Mon..7=Sun
  date: string; // YYYY-MM-DD
  minutesOfDay: number;
}

const STR: Record<
  SupportedLanguage,
  {
    afterTitle: string;
    afterBody: string;
    weeklyTitle: string;
    weeklyBody: (windows: string) => string;
    weeklyBodyNoWindows: string;
    plannedTitle: string;
    plannedBody: string;
    pickTitle: string;
    pickBody: (week: string) => string;
    noDayTitle: string;
    noDayBody: (week: string) => string;
    coveredTitle: string;
    coveredBody: (week: string) => string;
    backTitle: string;
    backBody: (week: string) => string;
  }
> = {
  ru: {
    afterTitle: 'Уборка после встречи',
    afterBody:
      'Сегодня ваша группа убирает зал после встречи. Спасибо за ваш труд!',
    weeklyTitle: 'Еженедельная уборка',
    weeklyBody: (w) =>
      `На этой неделе ваша группа проводит еженедельную уборку. Окна: ${w}. Договоритесь о дне.`,
    weeklyBodyNoWindows:
      'На этой неделе ваша группа проводит еженедельную уборку. Договоритесь о дне.',
    plannedTitle: 'Еженедельная уборка сегодня',
    plannedBody: 'Через 2 часа ваша группа проводит еженедельную уборку зала.',
    pickTitle: 'Выберите день уборки',
    pickBody: (w) =>
      `Ваша группа убирает зал на неделе ${w}. Выберите день — группа сразу получит сообщение.`,
    noDayTitle: 'День уборки не выбран',
    noDayBody: (w) =>
      `На неделе ${w} группа убирает зал, но день ещё не выбран.`,
    coveredTitle: 'Еженедельная уборка входит в генеральную',
    coveredBody: (w) =>
      `На неделе ${w} генеральная уборка — отдельная еженедельная уборка вашей группы не нужна.`,
    backTitle: 'Еженедельная уборка снова ваша',
    backBody: (w) =>
      `Генеральной уборки на неделе ${w} больше нет — ваша группа убирает зал. Выберите день.`,
  },
  en: {
    afterTitle: 'Cleaning after the meeting',
    afterBody:
      'Your group cleans the hall after the meeting today. Thank you for your work!',
    weeklyTitle: 'Weekly cleaning',
    weeklyBody: (w) =>
      `Your group does the weekly cleaning this week. Windows: ${w}. Please agree on a day.`,
    weeklyBodyNoWindows:
      'Your group does the weekly cleaning this week. Please agree on a day.',
    plannedTitle: 'Weekly cleaning today',
    plannedBody: 'Your group does the weekly hall cleaning in 2 hours.',
    pickTitle: 'Choose the cleaning day',
    pickBody: (w) =>
      `Your group cleans the hall in the week of ${w}. Choose the day — the group is told at once.`,
    noDayTitle: 'No cleaning day yet',
    noDayBody: (w) =>
      `In the week of ${w} the group cleans the hall, but no day is chosen yet.`,
    coveredTitle: 'Weekly cleaning is part of the general one',
    coveredBody: (w) =>
      `In the week of ${w} there is a general cleaning — your group needs no weekly cleaning of its own.`,
    backTitle: 'The weekly cleaning is yours again',
    backBody: (w) =>
      `There is no general cleaning in the week of ${w} any more — your group cleans the hall. Choose the day.`,
  },
  de: {
    afterTitle: 'Reinigung nach der Zusammenkunft',
    afterBody:
      'Ihre Gruppe reinigt heute den Saal nach der Zusammenkunft. Danke für Ihren Einsatz!',
    weeklyTitle: 'Wöchentliche Reinigung',
    weeklyBody: (w) =>
      `Ihre Gruppe macht diese Woche die wöchentliche Reinigung. Fenster: ${w}. Bitte stimmen Sie einen Tag ab.`,
    weeklyBodyNoWindows:
      'Ihre Gruppe macht diese Woche die wöchentliche Reinigung. Bitte stimmen Sie einen Tag ab.',
    plannedTitle: 'Wöchentliche Reinigung heute',
    plannedBody: 'Ihre Gruppe reinigt in 2 Stunden den Saal.',
    pickTitle: 'Reinigungstag wählen',
    pickBody: (w) =>
      `Ihre Gruppe reinigt den Saal in der Woche ${w}. Wählen Sie den Tag — die Gruppe wird sofort benachrichtigt.`,
    noDayTitle: 'Noch kein Reinigungstag',
    noDayBody: (w) =>
      `In der Woche ${w} reinigt die Gruppe den Saal, aber der Tag ist noch nicht gewählt.`,
    coveredTitle: 'Wöchentliche Reinigung ist Teil der Grundreinigung',
    coveredBody: (w) =>
      `In der Woche ${w} ist Grundreinigung – Ihre Gruppe braucht keine eigene wöchentliche Reinigung.`,
    backTitle: 'Die wöchentliche Reinigung ist wieder Ihre',
    backBody: (w) =>
      `In der Woche ${w} ist keine Grundreinigung mehr – Ihre Gruppe reinigt den Saal. Bitte den Tag wählen.`,
  },
};

@Injectable()
export class CleaningRemindersService {
  private readonly logger = new Logger(CleaningRemindersService.name);

  constructor(
    @InjectRepository(Congregation)
    private readonly congregationRepo: Repository<Congregation>,
    @InjectRepository(MeetingSettings)
    private readonly meetingSettingsRepo: Repository<MeetingSettings>,
    @InjectRepository(CleaningAssignment)
    private readonly cleaningRepo: Repository<CleaningAssignment>,
    @InjectRepository(ServiceGroup)
    private readonly groupRepo: Repository<ServiceGroup>,
    @InjectRepository(Publisher)
    private readonly publisherRepo: Repository<Publisher>,
    @InjectRepository(ReminderLog)
    private readonly logRepo: Repository<ReminderLog>,
    private readonly push: PushNotificationsService,
    private readonly notifications: NotificationsService,
    private readonly meetingAttendance: MeetingAttendanceService,
    @InjectRepository(Responsibility)
    private readonly responsibilityRepo: Repository<Responsibility>,
    @InjectRepository(SpecialEvent)
    private readonly eventRepo: Repository<SpecialEvent>,
    private readonly auditLog: AuditLogService,
  ) {}

  /** Wall-clock parts for `now` in the given IANA timezone. */
  static localParts(now: Date, timezone: string): LocalParts {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      weekday: 'short',
    });
    const parts = fmt.formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const year = Number(get('year'));
    const month = Number(get('month'));
    const day = Number(get('day'));
    let hour = Number(get('hour'));
    if (hour === 24) hour = 0; // some engines emit '24' at midnight
    const minute = Number(get('minute'));
    const wd = get('weekday');
    const map: Record<string, number> = {
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
      Sun: 7,
    };
    const isoDow = map[wd] ?? 1;
    return {
      year,
      month,
      day,
      hour,
      minute,
      isoDow,
      date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(
        2,
        '0',
      )}`,
      minutesOfDay: hour * 60 + minute,
    };
  }

  /** True if `target` (minutes of day) falls in the current tick window. */
  private static hits(target: number, nowMinutes: number): boolean {
    return nowMinutes <= target && target < nowMinutes + TICK_MINUTES;
  }

  private static parseHm(hm: string): number {
    const [h, m] = hm.split(':').map(Number);
    return h * 60 + m;
  }

  /** Monday (YYYY-MM-DD) of the local week containing `date`. */
  private static mondayOf(date: string, isoDow: number): string {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - (isoDow - 1));
    return d.toISOString().slice(0, 10);
  }

  /**
   * Whether a reminder due now still reaches people before the thing begins
   * (4 November 2026). The hour itself is the notifications door's to decide:
   * at night it holds a message until 08:00. This service used to keep quiet
   * hours of its own (22–08) and simply return — so the reminder for a 09:30
   * meeting, due at 07:30, was lost rather than delivered at 08:00. It is now
   * handed over whenever 08:00 is still before the start; only a reminder that
   * would land after the event has begun is dropped.
   */
  private static arrivesInTime(p: LocalParts, startMinutes: number): boolean {
    if (p.hour >= QUIET_FROM_HOUR) return false; // held until tomorrow
    const delivered = Math.max(p.minutesOfDay, QUIET_UNTIL_HOUR * 60);
    return delivered < startMinutes;
  }

  /** Idempotent claim: returns true only for the first caller of this key. */
  private async claim(
    congregationId: string,
    kind: string,
    key: string,
  ): Promise<boolean> {
    try {
      await this.logRepo.insert({ congregationId, kind, key });
      return true;
    } catch {
      return false; // unique violation → already sent
    }
  }

  private async userIdsForGroup(
    congregationId: string,
    serviceGroupId: string,
  ): Promise<string[]> {
    const members = await this.publisherRepo.find({
      where: { congregationId, serviceGroupId },
    });
    return members
      .map((m) => m.userId)
      .filter((id): id is string => Boolean(id));
  }

  /** Entry point, called by the scheduler every TICK_MINUTES. */
  async runTick(now = new Date()): Promise<void> {
    const congregations = await this.congregationRepo.find();
    for (const cong of congregations) {
      try {
        await this.forCongregation(cong, now);
      } catch (err) {
        this.logger.error(
          `cleaning reminder tick failed for tenant=${cong.id}`,
          err as Error,
        );
      }
    }
  }

  private async forCongregation(cong: Congregation, now: Date): Promise<void> {
    const tz = cong.timezone || DEFAULT_CONGREGATION_TIMEZONE;
    // The words are made for each reader in his own language by the gateway;
    // the congregation's language decided them for everybody before.
    const p = CleaningRemindersService.localParts(now, tz);

    const weekStart = CleaningRemindersService.mondayOf(p.date, p.isoDow);
    // The version in force this week, not the latest one saved: a change
    // planned for later was already setting the reminders' day and time.
    const settings = versionForWeek(
      await this.meetingSettingsRepo.find({
        where: { congregationId: cong.id },
      }),
      weekStart,
    );

    const assignments = await this.cleaningRepo.find({
      where: { congregationId: cong.id, weekStartDate: weekStart },
    });
    // Weeks a general cleaning covers have no weekly cleaning (R-11).
    const covered = await generalWeeks(
      this.eventRepo,
      cong.id,
      weekStart,
      addDays(weekStart, 7),
    );
    await this.askToPick(cong, p, weekStart, covered, now);
    await this.warnNoDay(cong, p, weekStart, covered);

    const afterSlot = assignments.find(
      (a) => a.slotType === CleaningSlotType.AFTER_MEETING,
    );
    const thoroughSlot = assignments.find(
      (a) => a.slotType === CleaningSlotType.THOROUGH,
    );

    // 1. After-meeting group: 2h before each meeting today.
    if (settings && afterSlot?.serviceGroupId) {
      // WHICH day holds a meeting is asked of the meeting rules, not derived
      // from the weekday in the settings. A circuit visit MOVES the midweek
      // meeting — so the reminder used to arrive on the ordinary Thursday when
      // nobody was there, and stay silent on the Tuesday when the group was
      // actually expected. A week replaced by an assembly now produces no
      // reminder at all, because there is no meeting to clean up after.
      // What the hall HOSTS, not what attendance is recorded for. The Memorial
      // takes a meeting away, so it is absent from the meetings list — and the
      // reminder used to stay silent on the one evening the hall is fullest.
      const gatherings = await this.meetingAttendance.gatheringsForWeek(
        cong.id,
        weekStart,
      );
      // A special meeting held elsewhere leaves nothing here to clean
      // (R-12): it says so itself.
      const today = gatherings.find(
        (m) => m.date === p.date && m.cleaning !== false,
      );
      const meetingToday = today
        ? {
            name: today.kind,
            // The hour the week rules give the gathering (5 November 2026):
            // the settings' of that week, an event's changed hour, a meeting
            // moved for the week, the Memorial's own. A second reading of the
            // settings here was a copy that could only disagree with them.
            time: today.time,
          }
        : null;
      // A Memorial with no hour recorded cannot be reminded about — two hours
      // before nothing is nothing. Skipped rather than RETURNED: the thorough and
      // weekly reminders below are separate slots and must still
      // run. (A `return` here was my first attempt and would have silenced
      // them.)
      if (meetingToday?.time) {
        const start = CleaningRemindersService.parseHm(meetingToday.time);
        const target = start - LEAD_MINUTES;
        if (
          CleaningRemindersService.hits(target, p.minutesOfDay) &&
          CleaningRemindersService.arrivesInTime(p, start)
        ) {
          const key = `${p.date}:${meetingToday.name}`;
          if (await this.claim(cong.id, 'cleaning_after_meeting', key)) {
            const users = await this.userIdsForGroup(
              cong.id,
              afterSlot.serviceGroupId,
            );
            await this.notifications.notify({
              tenantId: cong.id,
              userIds: users,
              text: (l) => ({
                title: STR[l].afterTitle,
                body: STR[l].afterBody,
              }),
              kind: 'cleaning_after_meeting',
              data: {
                type: 'cleaning_after_meeting',
                weekStart,
                meeting: meetingToday.name,
              },
            });
          }
        }
      }
    }

    // 2. Weekly group: guaranteed Monday morning reminder with windows.
    // The group hears of its week on the Monday only when nobody chose a day
    // by then (cleaning R-03): once a day is chosen it was told that day.
    if (
      thoroughSlot?.serviceGroupId &&
      !thoroughSlot.thoroughPlannedAt &&
      !covered.has(weekStart) &&
      p.isoDow === 1
    ) {
      const target = MONDAY_HOUR * 60;
      if (CleaningRemindersService.hits(target, p.minutesOfDay)) {
        const key = `${weekStart}:monday`;
        if (await this.claim(cong.id, 'cleaning_weekly_monday', key)) {
          const users = await this.userIdsForGroup(
            cong.id,
            thoroughSlot.serviceGroupId,
          );
          const windows = thoroughSlot.windows ?? [];
          await this.notifications.notify({
            tenantId: cong.id,
            userIds: users,
            text: (l) => ({
              title: STR[l].weeklyTitle,
              body:
                windows.length > 0
                  ? STR[l].weeklyBody(windows.join(', '))
                  : STR[l].weeklyBodyNoWindows,
            }),
            kind: 'cleaning_weekly_monday',
            data: {
              type: 'cleaning_weekly_monday',
              weekStart,
              windows,
            },
          });
        }
      }
    }

    // 3. Weekly group: optional 2h-before push once a day was agreed.
    if (
      thoroughSlot?.serviceGroupId &&
      thoroughSlot.thoroughPlannedAt &&
      !covered.has(weekStart)
    ) {
      const planned = CleaningRemindersService.localParts(
        new Date(thoroughSlot.thoroughPlannedAt),
        tz,
      );
      if (planned.date === p.date) {
        const target = planned.minutesOfDay - LEAD_MINUTES;
        if (
          CleaningRemindersService.hits(target, p.minutesOfDay) &&
          CleaningRemindersService.arrivesInTime(p, planned.minutesOfDay)
        ) {
          const key = `${weekStart}:planned:${planned.date}`;
          if (await this.claim(cong.id, 'cleaning_weekly_planned', key)) {
            const users = await this.userIdsForGroup(
              cong.id,
              thoroughSlot.serviceGroupId,
            );
            await this.notifications.notify({
              tenantId: cong.id,
              userIds: users,
              text: (l) => ({
                title: STR[l].plannedTitle,
                body: STR[l].plannedBody,
              }),
              kind: 'cleaning_weekly_planned',
              data: { type: 'cleaning_weekly_planned', weekStart },
            });
          }
        }
      }
    }
  }

  /**
   * «Choose the day» for the leaders of the group, a week before its week
   * (cleaning R-03): from Monday 09:00 of the week before, in waking hours,
   * once. A week assigned later than that is asked about at the next tick —
   * the claim, not the hour, makes it once.
   */
  private async askToPick(
    cong: Congregation,
    p: LocalParts,
    weekStart: string,
    covered: Map<string, unknown>,
    now: Date,
  ): Promise<void> {
    if (p.hour < PICK_FROM_HOUR || p.hour >= PICK_UNTIL_HOUR) return;
    for (const week of [weekStart, addDays(weekStart, 7)]) {
      if (p.date < addDays(week, -PICK_LEAD_DAYS)) continue;
      const slot = (
        await this.cleaningRepo.find({
          where: {
            congregationId: cong.id,
            weekStartDate: week,
            slotType: CleaningSlotType.THOROUGH,
          },
        })
      ).find((a) => a.slotType === CleaningSlotType.THOROUGH);
      if (!slot?.serviceGroupId) continue;
      if (covered.has(week)) {
        await this.tellCovered(cong, week, slot, now);
        continue;
      }
      if (await this.tellBack(cong, week, slot, p.date)) continue;
      if (slot.thoroughPlannedAt) continue;
      const users = await this.leaderUserIds(cong.id, slot.serviceGroupId);
      if (users.length === 0) continue;
      // Per group: a week given to another group asks its leaders anew.
      const key = `${week}:pick:${slot.serviceGroupId}`;
      if (!(await this.claim(cong.id, 'cleaning_weekly_pick', key))) continue;
      const words = (l: SupportedLanguage) => weekWords(week, l);
      await this.notifications.notify({
        tenantId: cong.id,
        userIds: users,
        text: (l) => ({
          title: STR[l].pickTitle,
          body: STR[l].pickBody(words(l)),
        }),
        kind: 'cleaning_weekly_pick',
        data: { type: 'cleaning_weekly_pick', weekStart: week },
        emailFallback: true,
      });
    }
  }

  /**
   * Thursday 18:00 before the week and still no day: the leaders and the
   * coordinator hear it once (cleaning R-03).
   */
  private async warnNoDay(
    cong: Congregation,
    p: LocalParts,
    weekStart: string,
    covered: Map<string, unknown>,
  ): Promise<void> {
    if (covered.has(addDays(weekStart, 7))) return;
    if (p.isoDow !== NO_DAY_DOW) return;
    if (!CleaningRemindersService.hits(NO_DAY_HOUR * 60, p.minutesOfDay))
      return;
    const week = addDays(weekStart, 7);
    const slot = (
      await this.cleaningRepo.find({
        where: {
          congregationId: cong.id,
          weekStartDate: week,
          slotType: CleaningSlotType.THOROUGH,
        },
      })
    ).find((a) => a.slotType === CleaningSlotType.THOROUGH);
    if (!slot?.serviceGroupId || slot.thoroughPlannedAt) return;
    const coordinators = (
      await this.responsibilityRepo.find({
        where: {
          congregationId: cong.id,
          type: ResponsibilityType.CLEANING_COORDINATOR,
        },
      })
    )
      .map((r) => r.userId)
      .filter((id): id is string => !!id);
    const users = [
      ...new Set([
        ...(await this.leaderUserIds(cong.id, slot.serviceGroupId)),
        ...coordinators,
      ]),
    ];
    if (users.length === 0) return;
    if (!(await this.claim(cong.id, 'cleaning_weekly_no_day', `${week}:noday`)))
      return;
    await this.notifications.notify({
      tenantId: cong.id,
      userIds: users,
      text: (l) => ({
        title: STR[l].noDayTitle,
        body: STR[l].noDayBody(weekWords(week, l)),
      }),
      kind: 'cleaning_weekly_no_day',
      data: { type: 'cleaning_weekly_no_day', weekStart: week },
    });
  }

  /**
   * The group's week turned out to be a general cleaning (R-11): its day,
   * if chosen, is taken off, and the group is told once.
   */
  private async tellCovered(
    cong: Congregation,
    week: string,
    slot: CleaningAssignment,
    now: Date,
  ): Promise<void> {
    const group = slot.serviceGroupId as string;
    // Done already, or its day gone: that is history, not news (review).
    if (slot.doneAt) return;
    if (
      slot.thoroughPlannedAt &&
      new Date(slot.thoroughPlannedAt).getTime() < now.getTime()
    )
      return;
    if (
      !(await this.claim(
        cong.id,
        'cleaning_weekly_covered',
        `${week}:covered:${group}`,
      ))
    )
      return;
    // Covered again after «yours again»: the next disappearance is news too.
    await this.logRepo.delete({
      congregationId: cong.id,
      kind: 'cleaning_weekly_back',
      key: `${week}:back:${group}`,
    });
    if (slot.thoroughPlannedAt) {
      const before = new Date(slot.thoroughPlannedAt).toISOString();
      slot.thoroughPlannedAt = null;
      await this.cleaningRepo.save(slot);
      await this.auditLog.logUpdate({
        tenantId: cong.id,
        entityType: 'cleaning',
        entityId: slot.id,
        before: { thoroughPlannedAt: before },
        after: { thoroughPlannedAt: null },
        fields: ['thoroughPlannedAt'],
        system: true,
      });
    }
    const users = await this.userIdsForGroup(cong.id, group);
    await this.notifications.notify({
      tenantId: cong.id,
      userIds: users,
      text: (l) => ({
        title: STR[l].coveredTitle,
        body: STR[l].coveredBody(weekWords(week, l)),
      }),
      kind: 'cleaning_weekly_covered',
      data: { type: 'cleaning_weekly_covered', weekStart: week },
      emailFallback: true,
    });
  }

  /**
   * The general cleaning that covered the week is gone (removed, moved):
   * the group that was told «not needed» hears «yours again», once. True
   * when it spoke — the leaders' «choose the day» follows at the next tick.
   */
  private async tellBack(
    cong: Congregation,
    week: string,
    slot: CleaningAssignment,
    todayDate: string,
  ): Promise<boolean> {
    const group = slot.serviceGroupId as string;
    // Only while a day can still be chosen in that week (review).
    if (todayDate > addDays(week, 5)) return false;
    const told = await this.logRepo.findOne({
      where: {
        congregationId: cong.id,
        kind: 'cleaning_weekly_covered',
        key: `${week}:covered:${group}`,
      },
    });
    if (!told) return false;
    if (
      !(await this.claim(
        cong.id,
        'cleaning_weekly_back',
        `${week}:back:${group}`,
      ))
    )
      return false;
    // Covered once more later: told once more.
    await this.logRepo.delete({
      congregationId: cong.id,
      kind: 'cleaning_weekly_covered',
      key: `${week}:covered:${group}`,
    });
    const users = await this.userIdsForGroup(cong.id, group);
    await this.notifications.notify({
      tenantId: cong.id,
      userIds: users,
      text: (l) => ({
        title: STR[l].backTitle,
        body: STR[l].backBody(weekWords(week, l)),
      }),
      kind: 'cleaning_weekly_back',
      data: { type: 'cleaning_weekly_back', weekStart: week },
      emailFallback: true,
    });
    return true;
  }

  /** The overseer's and the assistant's accounts, those that exist. */
  private async leaderUserIds(
    congregationId: string,
    serviceGroupId: string,
  ): Promise<string[]> {
    const group = await this.groupRepo.findOne({
      where: { id: serviceGroupId, congregationId },
    });
    const ids = [
      group?.overseerPublisherId,
      group?.assistantPublisherId,
    ].filter((x): x is string => !!x);
    if (ids.length === 0) return [];
    const people = await this.publisherRepo.find({
      where: ids.map((id) => ({ id, congregationId })),
    });
    return people.map((m) => m.userId).filter((id): id is string => !!id);
  }

  /** Housekeeping: drop ledger rows older than 60 days. */
  async cleanupOldLog(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
    const res = await this.logRepo
      .createQueryBuilder()
      .delete()
      .where('sent_at < :cutoff', { cutoff })
      .execute();
    return res.affected ?? 0;
  }
}

/** dateStr + n days, staying a calendar date. */
function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** «7–13 декабря» — the week, in the reader's language. */
function weekWords(weekStart: string, lang: SupportedLanguage): string {
  const locale = lang === 'ru' ? 'ru-RU' : lang === 'de' ? 'de-DE' : 'en-GB';
  const a = new Date(`${weekStart}T12:00:00Z`);
  const b = new Date(`${addDays(weekStart, 6)}T12:00:00Z`);
  const day = (d: Date) =>
    d.toLocaleDateString(locale, { timeZone: 'UTC', day: 'numeric' });
  const full = (d: Date) =>
    d.toLocaleDateString(locale, {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'long',
    });
  return a.getUTCMonth() === b.getUTCMonth()
    ? `${day(a)}–${full(b)}`
    : `${full(a)} – ${full(b)}`;
}
