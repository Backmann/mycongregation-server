import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Congregation } from '../entities/congregation.entity';
import { Duty } from '../entities/duty.entity';
import { Publisher } from '../entities/publisher.entity';
import {
  DEFAULT_CONGREGATION_TIMEZONE,
  minutesOfDayIn,
  todayIn,
} from '../common/congregation-clock';
import { WeekRulesService } from '../common/week-rules.service';
import { mondayOf } from '../common/week';
import { conductKind } from '../common/conduct-kind';
import { timekeeperOf } from '../common/timekeeper';
import type { SupportedLanguage } from '../common/i18n/supported-languages';
import { NotificationsService } from '../notifications/notifications.service';

/** This long before the meeting its timekeeper is told. */
export const REMIND_BEFORE_MIN = 15;

/** The words, in the reader's own language — pure, in one place. */
export function timekeeperText(
  time: string,
  reserve: boolean,
  lang: SupportedLanguage,
): { title: string; body: string } {
  const T = {
    ru: {
      title: `Встреча в ${time}: время ведёте вы`,
      named: 'Откройте экран до начала. Встреча начнётся на нём сама.',
      reserve:
        'Ведущий времени не назначен, а вы на Zoom, поэтому это вы. Откройте экран до начала: встреча начнётся сама.',
    },
    en: {
      title: `Meeting at ${time}: you keep the time`,
      named: 'Open the screen before the start. The meeting begins by itself.',
      reserve:
        'No timekeeper is assigned and you are on Zoom, so it is you. Open the screen before the start: the meeting begins by itself.',
    },
    de: {
      title: `Zusammenkunft um ${time}: Sie führen die Zeit`,
      named:
        'Öffnen Sie den Bildschirm vor Beginn. Die Zusammenkunft beginnt von selbst.',
      reserve:
        'Es ist kein Zeitnehmer eingeteilt und Sie sind an Zoom, daher sind Sie es. Öffnen Sie den Bildschirm vor Beginn: Die Zusammenkunft beginnt von selbst.',
    },
  };
  const t = T[lang] ?? T.ru;
  return { title: t.title, body: reserve ? t.reserve : t.named };
}

const minutesOf = (hhmm: string | null | undefined): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * «Встреча в 19:00: время ведёте вы» — a quarter of an hour before (R-86).
 *
 * The reminders of one's assignments come the evening before; by the meeting
 * itself brothers forgot to open the screen. ONE person is told: whoever
 * keeps the time at that meeting (common/timekeeper.ts), and that he stands
 * in, if he does. The meeting's day and hour are the week rules' — moved,
 * a circuit visit, not held. Said once: the key carries the meeting. Never by
 * letter: a quarter of an hour before, nobody reads one.
 */
@Injectable()
export class TimekeeperReminderService {
  private readonly logger = new Logger(TimekeeperReminderService.name);

  constructor(
    @InjectRepository(Congregation)
    private readonly congregations: Repository<Congregation>,
    @InjectRepository(Duty)
    private readonly duties: Repository<Duty>,
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    private readonly weekRules: WeekRulesService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Run every few minutes; acts in the last quarter of an hour. */
  async run(now: Date = new Date()): Promise<number> {
    const congs = await this.congregations.find({
      select: { id: true, timezone: true },
    });
    let told = 0;
    for (const c of congs) {
      try {
        told += await this.remindFor(
          c.id,
          c.timezone || DEFAULT_CONGREGATION_TIMEZONE,
          now,
        );
      } catch (e) {
        // One congregation's trouble is not the next one's.
        this.logger.error(`timekeeper reminder: ${(e as Error).message}`);
      }
    }
    return told;
  }

  private async remindFor(
    congregationId: string,
    zone: string,
    now: Date,
  ): Promise<number> {
    const today = todayIn(now, zone);
    const minute = minutesOfDayIn(now, zone);
    const week = mondayOf(today);
    const ctx = await this.weekRules.contextOf(congregationId);
    if (!ctx.versions.length) return 0;
    const rules = this.weekRules.rulesFrom(ctx, week);
    let told = 0;
    for (const m of rules.meetings) {
      if (m.date !== today) continue;
      const time = rules.timeOf(m.kind);
      const start = minutesOf(time);
      if (start === null || minute < start - REMIND_BEFORE_MIN) continue;
      if (minute >= start) continue;
      const kind = conductKind(m.kind);
      const keeper = await timekeeperOf(
        this.duties,
        this.publishers,
        congregationId,
        week,
        kind,
      );
      if (!keeper?.userId) continue;
      await this.notifications.notify({
        tenantId: congregationId,
        userIds: [keeper.userId],
        text: (lang) =>
          timekeeperText((time ?? '').slice(0, 5), keeper.reserve, lang),
        kind: 'timekeeper_soon',
        // The hour too: a meeting put off after the word was given is said again.
        key: `timekeeper-soon:${today}:${kind}:${(time ?? '').slice(0, 5)}`,
        data: { type: 'timekeeper_soon', week, kind },
        // Tomorrow morning it would say nothing true.
        urgent: true,
        emailFallback: false,
      });
      told += 1;
    }
    return told;
  }
}
