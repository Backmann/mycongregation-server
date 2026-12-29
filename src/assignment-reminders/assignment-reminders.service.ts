import { wifeComes } from '../co-visit-items/co-visit-wife';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Between,
  In,
  IsNull,
  LessThan,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
import {
  merge as cartMerge,
  minus as cartMinus,
  overlaps as cartOverlaps,
} from '../cart-weeks/cart-time';
import { Absence } from '../entities/absence.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { generalWeeks } from '../cleaning/general-cover';
import { CoVisitItem } from '../entities/co-visit-item.entity';
import { AuxiliaryPioneer } from '../entities/auxiliary-pioneer.entity';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { isActivePermanentPioneer } from '../common/pioneer-status';
import {
  isActiveInMonth,
  monthKeyOf,
} from '../auxiliary-pioneers/auxiliary-pioneer-hours';
import {
  type CoNoticeLine,
  linesByPerson,
} from '../co-visit-items/co-visit-notice';
import { Assignment } from '../entities/assignment.entity';
import { CleaningAssignment } from '../entities/cleaning-assignment.entity';
import { ExternalCongregation } from '../entities/external-congregation.entity';
import { TalkExchange } from '../entities/talk-exchange.entity';
import { CleaningSlotType } from '../common/enums/cleaning-slot-type.enum';
import {
  TalkExchangeDirection,
  TalkExchangeStatus,
} from '../common/enums/talk-exchange.enum';
import { AssignmentNotice } from '../entities/assignment-notice.entity';
import { Congregation } from '../entities/congregation.entity';
import { MeetingAnnouncement } from '../entities/meeting-announcement.entity';
import { chairmanPart } from '../announcements/announcement-rights';
import { Duty } from '../entities/duty.entity';
import { FieldServiceMeeting } from '../entities/field-service-meeting.entity';
import { Publisher } from '../entities/publisher.entity';
import { PushToken } from '../entities/push-token.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { User } from '../entities/user.entity';
import { WebPushSubscription } from '../entities/web-push-subscription.entity';
import { AssignmentStatus } from '../common/enums/assignment-status.enum';
import { EventType } from '../common/enums/event-type.enum';
import { UserRole } from '../common/enums/user-role.enum';
import {
  DEFAULT_CONGREGATION_TIMEZONE,
  minutesOfDayIn,
  todayIn,
} from '../common/congregation-clock';
import { EVENT_TYPE_RESPONSIBILITY } from '../common/guards/assignment-section.guard';
import {
  coerceLanguage,
  SupportedLanguage,
} from '../common/i18n/supported-languages';
import { MEETING_NAMES, PART_NAMES } from '../common/i18n/push-strings';
import {
  CLOSING_PRAYER_PART,
  SECOND_PRAYER_LABEL,
  closingPrayers,
  partLabelKey,
} from '../common/closing-prayer';
import { addDaysISO } from '../common/week-rules';
import { WeekRulesService } from '../common/week-rules.service';
import { mondayOf } from '../common/week';
import { weekSongs } from '../talk-exchange/week-songs';
import { NotificationsService } from '../notifications/notifications.service';
import { ReadinessService } from '../readiness/readiness.service';
import {
  daysBetween,
  isRecallOnly,
  labelOf,
  Ladder,
  MeetingKindOf,
  planDigest,
  ReminderItem,
  ReminderMark,
  shortDay,
  stepsFor,
  writeDigest,
} from './digest';

/** The digest goes out in the evening: after 18:00, before the quiet hours. */
const FROM_MINUTES = 18 * 60;
const UNTIL_MINUTES = 21 * 60;

/** How far ahead the ladder reaches, in days. */
const HORIZON_DAYS = 21;

/** A mark may sit on a meeting far ahead; a year of weeks is the ceiling. */
const MAX_WEEKS = 53;

/** How long a coordinator must have stopped editing before duties are said. */
const DUTY_SETTLE_MS = 5 * 60 * 1000;

/** Only duties changed this recently are announced on their own. */
const DUTY_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** When the body responsible for a meeting hears what it still lacks. */
const GAP_STEPS = [7, 3];

const GAP_WORDS: Record<
  SupportedLanguage,
  {
    title: (day: string) => string;
    missing: string;
    absent: string;
  }
> = {
  ru: {
    title: (day) => `${day}: не всё готово`,
    missing: 'Без человека',
    absent: 'Отсутствует в этот день',
  },
  en: {
    title: (day) => `${day}: not everything is ready`,
    missing: 'Nobody assigned',
    absent: 'Away that day',
  },
  de: {
    title: (day) => `${day}: noch nicht alles bereit`,
    missing: 'Nicht besetzt',
    absent: 'An dem Tag abwesend',
  },
};

/** One person who is to hear about a change to a published meeting. */
export interface PendingNoticeRow {
  publisherId: string;
  displayName: string;
  tone: 'assigned' | 'removed';
  label: string;
  /** push — a device takes it; email — a letter; none — no way at all. */
  reach: 'push' | 'email' | 'none';
  /**
   * The evening on which the ladder would say it by itself, were nothing sent
   * now. Null when no evening is left before the meeting.
   */
  nextWord: string | null;
}

export interface PendingNotice {
  meetingDate: string | null;
  rows: PendingNoticeRow[];
  /** False when somebody would otherwise not hear before the meeting. */
  canWait: boolean;
  /** The first evening the ladder speaks of any of it, when waiting. */
  nextWord: string | null;
}

function ladderOf(user: Pick<User, 'reminderLadder'> | undefined): Ladder {
  return user?.reminderLadder === 'short' ? 'short' : 'full';
}

function toMark(n: AssignmentNotice): ReminderMark {
  return {
    type: n.itemType,
    id: n.itemId,
    date: String(n.meetingDate).slice(0, 10),
    kind: n.meetingKind,
    labelKey: n.labelKey,
    labelTitle: n.labelTitle,
    assistant: n.assistant,
    slot: n.slot,
    partnerId: n.partnerPublisherId ?? null,
    partnerKnown: !!n.partnerKnown,
  };
}

/**
 * The evening digest of a person's own assignments, and what hangs off it:
 * the record of what they were told, the word when an assignment is taken
 * away, and the note to whoever is responsible for a meeting that still has
 * a part without a person.
 *
 * The rules themselves live in digest.ts and are pure. This class fetches,
 * asks them, sends, and remembers.
 */
@Injectable()
export class AssignmentRemindersService {
  private readonly logger = new Logger(AssignmentRemindersService.name);

  constructor(
    @InjectRepository(Assignment)
    private readonly assignments: Repository<Assignment>,
    @InjectRepository(Duty)
    private readonly duties: Repository<Duty>,
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(AssignmentNotice)
    private readonly notices: Repository<AssignmentNotice>,
    @InjectRepository(Congregation)
    private readonly congregations: Repository<Congregation>,
    @InjectRepository(Absence)
    private readonly absences: Repository<Absence>,
    @InjectRepository(Responsibility)
    private readonly responsibilities: Repository<Responsibility>,
    @InjectRepository(PushToken)
    private readonly tokens: Repository<PushToken>,
    @InjectRepository(WebPushSubscription)
    private readonly subs: Repository<WebPushSubscription>,
    private readonly weekRules: WeekRulesService,
    private readonly readiness: ReadinessService,
    private readonly notifications: NotificationsService,
    @InjectRepository(FieldServiceMeeting)
    private readonly serviceMeetings: Repository<FieldServiceMeeting>,
    @InjectRepository(CleaningAssignment)
    private readonly cleaning: Repository<CleaningAssignment>,
    @InjectRepository(TalkExchange)
    private readonly talks: Repository<TalkExchange>,
    @InjectRepository(ExternalCongregation)
    private readonly hosts: Repository<ExternalCongregation>,
    @InjectRepository(MeetingAnnouncement)
    private readonly announcements: Repository<MeetingAnnouncement>,
  ) {}

  // -------------------------------------------------------------------------
  // The evening tick
  // -------------------------------------------------------------------------

  /**
   * Every quarter of an hour; speaks only in the evening of each
   * congregation's own clock. A repeated tick says nothing new: the digest
   * carries the day in its key.
   */
  async tick(now = new Date()): Promise<void> {
    const all = await this.congregations.find({
      select: { id: true, timezone: true },
    });
    for (const c of all) {
      const tz = c.timezone || DEFAULT_CONGREGATION_TIMEZONE;
      const minutes = minutesOfDayIn(now, tz);
      if (minutes < FROM_MINUTES || minutes >= UNTIL_MINUTES) continue;
      const today = todayIn(now, tz);
      try {
        await this.sendDigests(c.id, today);
        await this.sendGaps(c.id, today);
      } catch (err: any) {
        this.logger.error(
          `evening reminders failed for tenant=${c.id}`,
          err?.stack ?? err?.message ?? String(err),
        );
      }
    }
  }

  /** The meetings of a span of weeks, by `week|eventType`. */
  private async meetingDays(
    congregationId: string,
    fromWeek: string,
    weeks: number,
  ): Promise<Map<string, string>> {
    const starts: string[] = [];
    for (let i = 0; i < Math.min(weeks, MAX_WEEKS); i++) {
      starts.push(addDaysISO(fromWeek, i * 7));
    }
    const rules = await this.weekRules.forWeeks(congregationId, starts);
    const out = new Map<string, string>();
    for (const w of starts) {
      // Only the meetings actually HELD: a convention week has none, and the
      // Memorial takes one — its own notices speak for it.
      for (const m of rules.get(w)?.meetings ?? []) {
        out.set(`${w}|${m.kind}`, m.date);
      }
    }
    return out;
  }

  /**
   * How many announcements wait to be read at each meeting of this week and
   * the next, by «week|kind» — not read yet, not let go. Counted, never
   * decrypted: the reminder carries the number only.
   */
  private async announcementsToRead(
    congregationId: string,
    fromWeek: string,
  ): Promise<Map<string, number>> {
    const rows = await this.announcements
      .createQueryBuilder('a')
      .select("to_char(a.week_start_date, 'YYYY-MM-DD')", 'week')
      .addSelect('a.event_type', 'kind')
      .addSelect('COUNT(*)::int', 'n')
      .where('a.congregation_id = :congregationId', { congregationId })
      .andWhere('a.week_start_date IN (:...weeks)', {
        weeks: [fromWeek, addDaysISO(fromWeek, 7)],
      })
      .andWhere('a.read_at IS NULL')
      .andWhere('a.dismissed_at IS NULL')
      .groupBy('a.week_start_date')
      .addGroupBy('a.event_type')
      .getRawMany<{ week: string; kind: string; n: number }>();
    return new Map(rows.map((r) => [`${r.week}|${r.kind}`, Number(r.n)]));
  }

  /**
   * Everything each person holds from today on, within the given weeks —
   * keyed by PUBLISHER, because that is what an assignment names.
   */
  private async itemsByPublisher(
    congregationId: string,
    today: string,
    weeks: number,
  ): Promise<Map<string, ReminderItem[]>> {
    const fromWeek = mondayOf(today);
    const lastWeek = addDaysISO(fromWeek, (Math.min(weeks, MAX_WEEKS) - 1) * 7);
    const [days, parts, duties, service, cleaning, weekly, talks, toRead] =
      await Promise.all([
        this.meetingDays(congregationId, fromWeek, weeks),
        this.assignments.find({
          where: {
            congregationId,
            status: AssignmentStatus.PUBLISHED,
            deletedAt: IsNull(),
            weekStartDate: Between(fromWeek, lastWeek),
          },
        }),
        this.duties.find({
          where: {
            congregationId,
            publisherId: Not(IsNull()),
            weekStartDate: Between(fromWeek, lastWeek),
          },
        }),
        // Only the next two weeks: a field-service meeting is recalled the
        // evening before and at no other time.
        this.serviceMeetings.find({
          where: {
            congregationId,
            // Nobody is reminded of a draft he was never told about, nor of a
            // meeting called off.
            publishedAt: Not(IsNull()),
            cancelledAt: IsNull(),
            weekStartDate: Between(fromWeek, addDaysISO(fromWeek, 7)),
          },
        }),
        // The hall after a meeting — recalled the evening before, so the next
        // two weeks are all that can matter.
        this.cleaning.find({
          where: {
            congregationId,
            slotType: CleaningSlotType.AFTER_MEETING,
            serviceGroupId: Not(IsNull()),
            weekStartDate: Between(fromWeek, addDaysISO(fromWeek, 7)),
          },
        }),
        // The weekly cleaning, once the group has chosen its day: recalled
        // the evening before too (cleaning R-03, 5 December 2026).
        this.cleaning.find({
          where: {
            congregationId,
            slotType: CleaningSlotType.THOROUGH,
            serviceGroupId: Not(IsNull()),
            thoroughPlannedAt: Not(IsNull()),
            weekStartDate: Between(fromWeek, addDaysISO(fromWeek, 7)),
          },
        }),
        // Talks our own brothers give elsewhere: a week before and the evening
        // before.
        this.talks.find({
          where: {
            congregationId,
            direction: TalkExchangeDirection.OUTGOING,
            publisherId: Not(IsNull()),
            date: Between(today, addDaysISO(today, 8)),
          },
        }),
        // The chairman is told the evening before how many announcements he
        // reads (announcements R-09 step 5): this week and the next suffice.
        this.announcementsToRead(congregationId, fromWeek),
      ]);

    const out = new Map<string, ReminderItem[]>();
    const add = (publisherId: string | null, item: ReminderItem) => {
      if (!publisherId || item.date < today) return;
      out.set(publisherId, [...(out.get(publisherId) ?? []), item]);
    };

    // The other half of each pair, by name: each is told whom he works with.
    const pairIds = [
      ...new Set(
        parts
          .filter((a) => a.publisherId && a.assistantPublisherId)
          .flatMap((a) => [a.publisherId, a.assistantPublisherId])
          .filter((x): x is string => !!x),
      ),
    ];
    const pairCards = pairIds.length
      ? await this.publishers.find({
          where: { congregationId, id: In(pairIds) },
        })
      : [];
    const pairName = new Map(
      pairCards.map((p) => [
        p.id,
        `${p.lastName ?? ''} ${p.firstName ?? ''}`.trim(),
      ]),
    );
    const withOf = (id: string | null): string[] => {
      const n = id ? pairName.get(id) : undefined;
      return n ? [n] : [];
    };

    // The closing prayer behind a guest, and the talk of a brother who prays.
    const closing = await closingPrayers(
      this.assignments,
      congregationId,
      parts.map((a) => a.weekStartDate),
    );

    for (const a of parts) {
      const kind = String(a.eventType);
      if (kind !== 'midweek' && kind !== 'weekend') continue;
      const date = days.get(`${a.weekStartDate}|${kind}`);
      if (!date) continue;
      const base = {
        type: 'part' as const,
        id: a.id,
        date,
        kind: kind as MeetingKindOf,
        labelKey: partLabelKey(a, closing),
        labelTitle: a.partTitle,
        slot: null,
        order: a.partOrder,
        lesson: a.lesson ?? null,
        setting: a.setting ?? null,
      };
      add(a.publisherId, {
        ...base,
        // Only the chairman reads them; his assistant, if any, does not.
        ...(a.partKey === chairmanPart(kind)
          ? { announcements: toRead.get(`${a.weekStartDate}|${kind}`) ?? 0 }
          : {}),
        assistant: false,
        partnerId: a.assistantPublisherId ?? null,
        with: withOf(a.assistantPublisherId),
      });
      add(a.assistantPublisherId, {
        ...base,
        assistant: true,
        partnerId: a.publisherId ?? null,
        with: withOf(a.publisherId),
      });
    }

    for (const m of service) {
      const item: ReminderItem = {
        type: 'service',
        id: m.id,
        date: addDaysISO(m.weekStartDate, m.dayOfWeek - 1),
        kind: 'service',
        labelKey: 'service',
        labelTitle: null,
        assistant: false,
        slot: null,
        time: m.startTime,
        place: m.address,
      };
      add(m.conductorPublisherId, item);
      // The service overseer's assistant goes to that group like the man
      // conducting, and is told of it the same way.
      if (
        m.serviceOverseerVisit &&
        m.serviceOverseerAssistantId !== m.conductorPublisherId
      ) {
        add(m.serviceOverseerAssistantId, item);
      }
    }

    for (const [publisherId, item] of await this.cartShifts(
      congregationId,
      today,
    )) {
      add(publisherId, item);
    }

    for (const [publisherId, item] of await this.coVisitLines(
      congregationId,
      today,
    )) {
      add(publisherId, item);
    }

    const going = talks.filter(
      (t) => t.status !== TalkExchangeStatus.DID_NOT_HAPPEN,
    );
    if (going.length > 0) {
      const hostIds = [
        ...new Set(
          going
            .map((t) => t.hostCongregationId)
            .filter((x): x is string => !!x),
        ),
      ];
      const hosts = hostIds.length
        ? await this.hosts.find({ where: { congregationId, id: In(hostIds) } })
        : [];
      const hostById = new Map(hosts.map((h) => [h.id, h]));
      // The study is the same everywhere that weekend: our own programme
      // knows its songs once the Watchtower is imported.
      const songsOf = await weekSongs(
        this.assignments,
        congregationId,
        going.map((t) => mondayOf(String(t.date))),
      );
      for (const t of going) {
        const host = t.hostCongregationId
          ? hostById.get(t.hostCongregationId)
          : undefined;
        add(t.publisherId, {
          type: 'talk',
          id: t.id,
          date: String(t.date).slice(0, 10),
          kind: 'away',
          labelKey: 'talk',
          labelTitle: null,
          assistant: false,
          slot: null,
          time: host?.meetingTime ?? null,
          place: host?.name ?? null,
          avoidSongs: songsOf.get(mondayOf(String(t.date)))?.study ?? [],
        });
      }
    }

    if (cleaning.length > 0) {
      const groupIds = [
        ...new Set(
          cleaning.map((c) => c.serviceGroupId).filter((x): x is string => !!x),
        ),
      ];
      const members = await this.publishers.find({
        where: { congregationId, serviceGroupId: In(groupIds) },
        select: { id: true, serviceGroupId: true },
      });
      for (const c of cleaning) {
        for (const kind of ['midweek', 'weekend'] as const) {
          // Only after a meeting that is HELD that week: a convention week
          // has none to clean up after.
          const date = days.get(`${c.weekStartDate}|${kind}`);
          if (!date) continue;
          for (const m of members) {
            if (m.serviceGroupId !== c.serviceGroupId) continue;
            add(m.id, {
              type: 'cleaning',
              id: `${c.id}:${kind}`,
              date,
              kind,
              labelKey: 'cleaning',
              labelTitle: null,
              assistant: false,
              slot: null,
            });
          }
        }
      }
    }

    // The query asks for exactly these; the filter keeps the rule in the
    // code, not only in a WHERE that a mock or a refactor can lose.
    const chosen = weekly.filter(
      (c) =>
        c.slotType === CleaningSlotType.THOROUGH &&
        !!c.serviceGroupId &&
        !!c.thoroughPlannedAt &&
        // Marked «Убрано» before its day: nothing left to remind of
        // (12 December 2026).
        !c.doneAt,
    );
    // A week a general cleaning covers has no weekly cleaning (R-11).
    const covered = chosen.length
      ? await generalWeeks(
          this.publishers.manager.getRepository(SpecialEvent),
          congregationId,
          fromWeek,
          addDaysISO(fromWeek, 7),
        )
      : new Map();
    if (chosen.length > 0) {
      const cong = await this.congregations.findOne({
        where: { id: congregationId },
        select: { id: true, timezone: true },
      });
      const tz = cong?.timezone || DEFAULT_CONGREGATION_TIMEZONE;
      const members = await this.publishers.find({
        where: {
          congregationId,
          serviceGroupId: In(chosen.map((c) => c.serviceGroupId as string)),
        },
        select: { id: true, serviceGroupId: true },
      });
      for (const c of chosen) {
        if (covered.has(c.weekStartDate)) continue;
        const at = new Date(c.thoroughPlannedAt as Date);
        const date = todayIn(at, tz);
        if (date < today) continue;
        const min = minutesOfDayIn(at, tz);
        const time = `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
        for (const m of members) {
          if (m.serviceGroupId !== c.serviceGroupId) continue;
          add(m.id, {
            type: 'cleaning',
            id: `${c.id}:hall`,
            date,
            kind: 'hall',
            labelKey: 'cleaningWeekly',
            labelTitle: null,
            assistant: false,
            slot: null,
            time,
          });
        }
      }
    }

    // How many microphones a meeting has decides whether one is numbered.
    const mics = new Map<string, number>();
    for (const d of duties) {
      if (String(d.dutyType) !== 'microphone') continue;
      const k = `${d.weekStartDate}|${d.eventType}`;
      mics.set(k, (mics.get(k) ?? 0) + 1);
    }
    for (const d of duties) {
      const kind = String(d.eventType);
      if (kind !== 'midweek' && kind !== 'weekend') continue;
      const date = days.get(`${d.weekStartDate}|${kind}`);
      if (!date) continue;
      const type = String(d.dutyType);
      add(d.publisherId, {
        type: 'duty',
        id: d.id,
        date,
        kind: kind as MeetingKindOf,
        labelKey: type,
        labelTitle: d.customLabel,
        assistant: false,
        slot:
          type === 'microphone' &&
          (mics.get(`${d.weekStartDate}|${d.eventType}`) ?? 0) > 1
            ? d.slotIndex + 1
            : null,
      });
    }
    return out;
  }

  /** How many weeks must be read so that every mark's meeting is in view. */
  private weeksToCover(today: string, marks: AssignmentNotice[]): number {
    let last = addDaysISO(today, HORIZON_DAYS);
    for (const m of marks) {
      const d = String(m.meetingDate).slice(0, 10);
      if (d > last) last = d;
    }
    return Math.floor(daysBetween(mondayOf(today), mondayOf(last)) / 7) + 1;
  }

  /**
   * Shifts at the stand in the coming week of PUBLISHED weeks, not called
   * off — each with who else stands in it. Recalled the evening before.
   */
  private async cartShifts(
    congregationId: string,
    today: string,
  ): Promise<[string, ReminderItem][]> {
    // Specs that build this service by hand give it a repository without a
    // manager; a real one always has it.
    const manager = (this.publishers as { manager?: { query?: unknown } })
      .manager;
    if (typeof manager?.query !== 'function') return [];
    const rows: {
      day_id: string;
      publisher_id: string | null;
      external_name: string | null;
      date: string;
      start_time: string;
      end_time: string;
      place: string;
      kind: string;
    }[] = await this.publishers.manager.query(
      `SELECT a.day_id, a.publisher_id, a.external_name,
              d.date::text AS date, a.start_time, a.end_time,
              l.name AS place, l.kind
         FROM cart_assignments a
         JOIN cart_days d ON d.id = a.day_id
         JOIN cart_weeks w ON w.id = d.week_id
         -- deleted_at: a place is deleted only when no day uses it
         JOIN cart_locations l ON l.id = d.location_id
        WHERE a.congregation_id = $1 AND w.status = 'published'
          AND d.date BETWEEN $2 AND $3
        ORDER BY a.start_time, a.created_at`,
      [congregationId, today, addDaysISO(today, 8)],
    );
    if (rows.length === 0) return [];
    const offs: { day_id: string; start_time: string; end_time: string }[] =
      await this.publishers.manager.query(
        `SELECT day_id, start_time, end_time FROM cart_cancellations
          WHERE day_id = ANY($1::uuid[])`,
        [[...new Set(rows.map((r) => r.day_id))]],
      );
    const ids = [
      ...new Set(
        rows.map((r) => r.publisher_id).filter((x): x is string => !!x),
      ),
    ];
    // Names through the entity: a card's name is not read in raw SQL.
    const cards = ids.length
      ? await this.publishers.find({ where: { congregationId, id: In(ids) } })
      : [];
    const nameOf = new Map(
      cards.map((p) => [p.id, `${p.lastName} ${p.firstName}`.trim()]),
    );
    const span = (r: { start_time: string; end_time: string }) => ({
      startTime: String(r.start_time).slice(0, 5),
      endTime: String(r.end_time).slice(0, 5),
    });
    const out: [string, ReminderItem][] = [];
    // One line per person, day and joined span — the called-off parts out.
    const byPersonDay = new Map<string, typeof rows>();
    for (const r of rows) {
      if (!r.publisher_id) continue;
      const k = `${r.publisher_id}|${r.day_id}`;
      byPersonDay.set(k, [...(byPersonDay.get(k) ?? []), r]);
    }
    for (const [k, own] of byPersonDay) {
      const [pid, dayId] = k.split('|');
      const off = offs.filter((o) => o.day_id === dayId).map(span);
      const spans = cartMerge(own.flatMap((r) => cartMinus(span(r), off)));
      for (const s of spans) {
        const others = rows
          .filter(
            (o) =>
              o.day_id === dayId &&
              o.publisher_id !== pid &&
              cartOverlaps(span(o), s),
          )
          .map((o) => {
            const name = o.publisher_id
              ? (nameOf.get(o.publisher_id) ?? '')
              : (o.external_name ?? '');
            const os = span(o);
            return os.startTime === s.startTime && os.endTime === s.endTime
              ? name
              : `${name} (${os.startTime}–${os.endTime})`;
          })
          .filter(Boolean);
        out.push([
          pid,
          {
            type: 'cart',
            id: `${dayId}:${s.startTime}`,
            date: own[0].date,
            kind: 'cart',
            labelKey: 'cart',
            labelTitle: null,
            assistant: false,
            slot: null,
            time: s.startTime,
            endTime: s.endTime,
            place: own[0].place,
            equipmentKind: own[0].kind,
            with: others,
          },
        ]);
      }
    }
    return out;
  }

  /**
   * What is each person's at a PUBLISHED circuit overseer's visit in the
   * coming week — his own lines, and the meeting of his group: the pioneers'
   * for every pioneer, the elders' for every elder and ministerial servant.
   * Recalled a week before and the evening before (18 November 2026).
   */
  private async coVisitLines(
    congregationId: string,
    today: string,
  ): Promise<[string, ReminderItem][]> {
    const manager = (this.publishers as { manager?: { query?: unknown } })
      .manager;
    if (typeof manager?.query !== 'function') return [];
    const until = addDaysISO(today, 8);
    const visits = (
      await this.publishers.manager.getRepository(SpecialEvent).find({
        where: {
          congregationId,
          type: 'circuit_overseer_visit',
          coPublishedAt: Not(IsNull()),
        },
      })
    ).filter((v) => (v.endDate ?? v.date) >= today && v.date <= until);
    if (visits.length === 0) return [];
    let items = await this.publishers.manager.getRepository(CoVisitItem).find({
      where: {
        congregationId,
        specialEventId: In(visits.map((v) => v.id)),
        itemDate: Between(today, until),
      },
      relations: { cartLocation: true },
    });
    if (items.length === 0) return [];
    const visitOf = new Map(visits.map((v) => [v.id, v]));
    // Her rows only when the overseer's wife comes (co-visit-wife.ts).
    items = items.filter(
      (i) => wifeComes(visitOf.get(i.specialEventId)!) || !i.forWife,
    );
    for (const i of items)
      if (i.withWife && !wifeComes(visitOf.get(i.specialEventId)!))
        i.withWife = false;
    const out: [string, ReminderItem][] = [];
    const itemOf = (
      it: CoVisitItem,
      line: CoNoticeLine | null,
    ): ReminderItem => {
      const v = visitOf.get(it.specialEventId)!;
      return {
        type: 'co',
        id: it.id,
        date: it.itemDate,
        kind: 'co',
        labelKey: it.kind,
        labelTitle: null,
        assistant: false,
        slot: null,
        time: it.startTime ? it.startTime.slice(0, 5) : null,
        place: line?.place ?? null,
        co: {
          side: line?.side ?? null,
          withWife: it.withWife,
          name: [v.coFirstName, v.coLastName].filter(Boolean).join(' ').trim(),
          wife: v.coWifeName?.trim() ?? '',
          note: line?.note ?? null,
        },
      };
    };
    const own = linesByPerson(
      items.map((i) => ({
        ...i,
        cartLocationName: i.cartLocation?.name ?? null,
      })),
    );
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const [pid, lines] of own)
      for (const l of lines) out.push([pid, itemOf(byId.get(l.id)!, l)]);

    // The meetings of a group: everybody in it, unless the line is his own.
    const groupItems = items.filter(
      (i) => i.kind === 'pioneers' || i.kind === 'elders',
    );
    if (groupItems.length > 0) {
      const cards = await this.publishers.find({
        where: { congregationId, isActive: true },
      });
      const auxRows = await this.publishers.manager
        .getRepository(AuxiliaryPioneer)
        .find({ where: { congregationId } });
      for (const it of groupItems) {
        const month = monthKeyOf(it.itemDate);
        const line = linesByPerson([
          {
            ...it,
            assigneePublisherId: 'x',
            cartLocationName: it.cartLocation?.name ?? null,
          },
        ]).get('x')![0];
        for (const p of cards) {
          if (it.assigneePublisherId === p.id) continue;
          const member =
            it.kind === 'elders'
              ? p.appointment === PublisherAppointment.ELDER ||
                p.appointment === PublisherAppointment.MINISTERIAL_SERVANT
              : isActivePermanentPioneer(
                  p.pioneerType,
                  p.pioneerSince,
                  it.itemDate,
                ) ||
                auxRows.some(
                  (a) =>
                    a.publisherId === p.id &&
                    isActiveInMonth(
                      {
                        startMonth: a.startMonth,
                        endMonth: a.endMonth,
                        untilCancelled: a.untilCancelled,
                      },
                      month,
                    ),
                );
          if (member) out.push([p.id, itemOf(it, line)]);
        }
      }
    }
    return out;
  }

  private async saveMarks(
    congregationId: string,
    userId: string,
    items: ReminderItem[],
  ): Promise<void> {
    // What is only recalled is never marked: see RECALL_ONLY in digest.ts.
    const marked = items.filter((i) => !isRecallOnly(i.type));
    if (marked.length === 0) return;
    await this.notices.upsert(
      marked.map((i) => ({
        congregationId,
        userId,
        itemType: i.type as 'part' | 'duty',
        itemId: i.id,
        meetingDate: i.date,
        meetingKind: i.kind as 'midweek' | 'weekend',
        labelKey: i.labelKey,
        labelTitle: i.labelTitle,
        assistant: i.assistant,
        slot: i.slot,
        // A part says whom it is done with; anything else keeps no pair.
        partnerPublisherId: i.type === 'part' ? (i.partnerId ?? null) : null,
        partnerKnown: i.type === 'part' && i.partnerId !== undefined,
      })),
      { conflictPaths: ['userId', 'itemType', 'itemId'] },
    );
  }

  private async dropMarks(userId: string, marks: ReminderMark[]) {
    for (const m of marks) {
      if (isRecallOnly(m.type)) continue;
      await this.notices.delete({
        userId,
        itemType: m.type as 'part' | 'duty',
        itemId: m.id,
      });
    }
  }

  /** One evening's digests for one congregation. */
  async sendDigests(congregationId: string, today: string): Promise<number> {
    // History first: a mark whose meeting has passed has nothing left to say.
    await this.notices.delete({
      congregationId,
      meetingDate: LessThan(today),
    });
    const marks = await this.notices.find({ where: { congregationId } });
    const items = await this.itemsByPublisher(
      congregationId,
      today,
      this.weeksToCover(today, marks),
    );

    const cards = await this.publishers.find({
      where: { congregationId, userId: Not(IsNull()) },
      select: { id: true, userId: true },
    });
    const itemsByUser = new Map<string, ReminderItem[]>();
    for (const c of cards) {
      const mine = items.get(c.id);
      if (!mine || !c.userId) continue;
      itemsByUser.set(c.userId, [
        ...(itemsByUser.get(c.userId) ?? []),
        ...mine,
      ]);
    }
    const marksByUser = new Map<string, ReminderMark[]>();
    for (const m of marks) {
      marksByUser.set(m.userId, [
        ...(marksByUser.get(m.userId) ?? []),
        toMark(m),
      ]);
    }

    const userIds = [
      ...new Set([...itemsByUser.keys(), ...marksByUser.keys()]),
    ];
    if (userIds.length === 0) return 0;
    const users = await this.users.find({
      where: { id: In(userIds), isActive: true },
      select: { id: true, uiLanguage: true, reminderLadder: true },
    });

    // One's group's cleaning is always on (notifications R-37): the digest
    // carries it for everybody whose group it is.
    let sent = 0;
    for (const user of users) {
      const mine = itemsByUser.get(user.id) ?? [];
      const plan = planDigest({
        today,
        ladder: ladderOf(user),
        items: mine,
        marks: marksByUser.get(user.id) ?? [],
      });
      const lang = coerceLanguage(user.uiLanguage);
      const digest = writeDigest(plan.lines, lang);
      const text = digest;
      // A letter is for what must not be missed. «Your group cleans after the
      // meeting tomorrow» alone is not that: twice a week, a mailbox filling
      // with it would be a complaint of its own. The weekly cleaning is: it
      // comes round once in several weeks, on a day the group chose, and
      // without the app a letter is the only way to hear of it (cleaning
      // R-03, 5 December 2026).
      const worthALetter = plan.lines.some(
        (l) => l.item.type !== 'cleaning' || l.item.kind === 'hall',
      );
      if (text) {
        await this.notifications.notify({
          tenantId: congregationId,
          userIds: [user.id],
          title: text.title,
          body: text.body,
          kind: 'assignment_reminder',
          // One digest a person an evening, whatever falls due and however
          // many ticks pass.
          key: `digest:${today}:${user.id}`,
          data: { type: 'assignment_reminder' },
          emailFallback: worthALetter,
        });
        sent += 1;
      }
      await this.saveMarks(congregationId, user.id, plan.mark);
      await this.dropMarks(user.id, plan.forget);
    }
    return sent;
  }

  // -------------------------------------------------------------------------
  // Duties: said soon after they are given
  // -------------------------------------------------------------------------

  /**
   * A duty has no «опубликовать» and no «сообщить»: it is simply written in.
   * Until 3 October 2026 nothing told the person at all — and after the
   * ladder was built, only a week before and the evening before.
   *
   * So a duty is announced by itself, a few minutes after the coordinator has
   * stopped editing. The pause is the point: somebody filling in a month of
   * microphones saves forty times, and each brother should get ONE message
   * with all of his, not one per save. The same pass tells whoever was told
   * of a duty and no longer has it.
   *
   * Only what changed in the last day is announced this way. Everything older
   * that nobody was told about is left to the evening ladder — otherwise the
   * first run would announce every duty of the coming months to everybody.
   */
  async announceDuties(now = new Date()): Promise<number> {
    const settled = new Date(now.getTime() - DUTY_SETTLE_MS);
    const since = new Date(now.getTime() - DUTY_LOOKBACK_MS);
    const recent = await this.duties.find({
      where: { updatedAt: MoreThanOrEqual(since) },
    });
    const byCongregation = new Map<string, Duty[]>();
    for (const d of recent) {
      byCongregation.set(d.congregationId, [
        ...(byCongregation.get(d.congregationId) ?? []),
        d,
      ]);
    }
    // A removal leaves a mark behind and may leave no row at all, so every
    // congregation holding duty marks is looked at too.
    const marked = await this.notices.find({ where: { itemType: 'duty' } });
    for (const m of marked) {
      if (!byCongregation.has(m.congregationId)) {
        byCongregation.set(m.congregationId, []);
      }
    }

    let sent = 0;
    for (const [congregationId, rows] of byCongregation) {
      try {
        // Somebody is still editing: wait, and say it all at once.
        if (rows.some((d) => d.updatedAt > settled)) continue;
        sent += await this.announceDutiesOf(
          congregationId,
          rows,
          marked.filter((m) => m.congregationId === congregationId),
          now,
        );
      } catch (err: any) {
        this.logger.error(
          `duty notices failed for tenant=${congregationId}`,
          err?.stack ?? err?.message ?? String(err),
        );
      }
    }
    return sent;
  }

  private async announceDutiesOf(
    congregationId: string,
    recent: Duty[],
    marks: AssignmentNotice[],
    now: Date,
  ): Promise<number> {
    const c = await this.congregations.findOne({
      where: { id: congregationId },
      select: { id: true, timezone: true },
    });
    const today = todayIn(now, c?.timezone || DEFAULT_CONGREGATION_TIMEZONE);

    // The duties the marks point at, as they are now.
    const markedRows = marks.length
      ? await this.duties.find({
          where: { congregationId, id: In(marks.map((m) => m.itemId)) },
        })
      : [];
    const rowById = new Map(
      [...markedRows, ...recent].map((d) => [d.id, d] as const),
    );

    const people = [
      ...new Set(
        [...rowById.values()]
          .map((d) => d.publisherId)
          .filter((x): x is string => !!x),
      ),
    ];
    // Nothing to ask about — and an empty OR would match every card there is.
    if (people.length === 0 && marks.length === 0) return 0;
    const cards = await this.publishers.find({
      where: [
        ...(people.length ? [{ congregationId, id: In(people) }] : []),
        ...(marks.length
          ? [{ congregationId, userId: In(marks.map((m) => m.userId)) }]
          : []),
      ],
      select: { id: true, userId: true },
    });
    const userOfCard = new Map(cards.map((p) => [p.id, p.userId]));
    const cardOfUser = new Map(cards.map((p) => [p.userId, p.id]));
    const told = new Set(marks.map((m) => `${m.userId}|${m.itemId}`));

    // Newly given: changed lately, held by somebody with a login who has not
    // been told, at a meeting that is still ahead.
    const fresh = recent.filter((d) => {
      const userId = d.publisherId ? userOfCard.get(d.publisherId) : null;
      return !!userId && !told.has(`${userId}|${d.id}`);
    });
    const weeks = [...new Set(fresh.map((d) => d.weekStartDate))].sort();
    const days = new Map<string, string>();
    if (weeks.length > 0) {
      const rules = await this.weekRules.forWeeks(congregationId, weeks);
      for (const w of weeks) {
        for (const m of rules.get(w)?.meetings ?? []) {
          days.set(`${w}|${m.kind}`, m.date);
        }
      }
    }
    // Whether a microphone is numbered depends on how many the meeting has.
    const micWeeks = fresh.filter((d) => String(d.dutyType) === 'microphone');
    const mics = new Map<string, number>();
    if (micWeeks.length > 0) {
      const all = await this.duties.find({
        where: {
          congregationId,
          weekStartDate: In([...new Set(micWeeks.map((d) => d.weekStartDate))]),
        },
      });
      for (const d of all) {
        if (String(d.dutyType) !== 'microphone') continue;
        const k = `${d.weekStartDate}|${d.eventType}`;
        mics.set(k, (mics.get(k) ?? 0) + 1);
      }
    }

    const newByUser = new Map<string, ReminderItem[]>();
    for (const d of fresh) {
      const kind = String(d.eventType);
      if (kind !== 'midweek' && kind !== 'weekend') continue;
      const date = days.get(`${d.weekStartDate}|${kind}`);
      if (!date || date < today) continue;
      const userId = userOfCard.get(d.publisherId!)!;
      const type = String(d.dutyType);
      newByUser.set(userId, [
        ...(newByUser.get(userId) ?? []),
        {
          type: 'duty',
          id: d.id,
          date,
          kind: kind as MeetingKindOf,
          labelKey: type,
          labelTitle: d.customLabel,
          assistant: false,
          slot:
            type === 'microphone' &&
            (mics.get(`${d.weekStartDate}|${d.eventType}`) ?? 0) > 1
              ? d.slotIndex + 1
              : null,
        },
      ]);
    }

    // Taken away: told of it, and the duty is gone or is somebody else's now.
    const goneByUser = new Map<string, AssignmentNotice[]>();
    for (const m of marks) {
      const row = rowById.get(m.itemId);
      const card = cardOfUser.get(m.userId);
      if (row && card && row.publisherId === card) continue;
      goneByUser.set(m.userId, [...(goneByUser.get(m.userId) ?? []), m]);
    }

    const userIds = [...new Set([...newByUser.keys(), ...goneByUser.keys()])];
    if (userIds.length === 0) return 0;
    const users = await this.users.find({
      where: { id: In(userIds), isActive: true },
      select: { id: true, uiLanguage: true },
    });
    // A press of nothing: the stamp only keeps two overlapping passes from
    // saying the same thing twice. The marks are what prevents a repeat.
    const stamp = Math.floor(now.getTime() / 10_000).toString(36);

    let sent = 0;
    for (const u of users) {
      const given = newByUser.get(u.id) ?? [];
      const gone = (goneByUser.get(u.id) ?? []).map(toMark);
      const lines = [
        ...given.map((item) => ({
          tone: 'new' as const,
          item,
          daysLeft: daysBetween(today, item.date),
        })),
        ...gone
          .filter((m) => m.date >= today)
          .map((item) => ({
            tone: 'cancelled' as const,
            item,
            daysLeft: daysBetween(today, item.date),
          })),
      ].sort((a, b) => a.item.date.localeCompare(b.item.date));
      const text = writeDigest(lines, coerceLanguage(u.uiLanguage));
      if (text) {
        await this.notifications.notify({
          tenantId: congregationId,
          userIds: [u.id],
          title: text.title,
          body: text.body,
          kind: 'assignment_reminder',
          key: `duties:${stamp}:${u.id}`,
          data: { type: 'assignment_reminder' },
          emailFallback: true,
        });
        sent += 1;
      }
      await this.saveMarks(congregationId, u.id, given);
      await this.dropMarks(u.id, gone);
    }
    return sent;
  }

  // -------------------------------------------------------------------------
  // Said at once: a meeting published or changed with «сообщить сейчас»
  // -------------------------------------------------------------------------

  /** The calendar day of one meeting, or null when it is not held. */
  private async dayOf(
    congregationId: string,
    weekStartDate: string,
    kind: MeetingKindOf,
  ): Promise<string | null> {
    const rules = await this.weekRules.forWeek(congregationId, weekStartDate);
    return rules.meetings.find((m) => m.kind === kind)?.date ?? null;
  }

  /**
   * These rows have just been announced to their assignees: remember it, so
   * the ladder recalls them instead of announcing them a second time.
   */
  async markTold(
    congregationId: string,
    weekStartDate: string,
    kind: MeetingKindOf,
    rows: Assignment[],
  ): Promise<void> {
    try {
      const date = await this.dayOf(congregationId, weekStartDate, kind);
      if (!date) return;
      const ids = [
        ...new Set(
          rows
            .flatMap((r) => [r.publisherId, r.assistantPublisherId])
            .filter((x): x is string => !!x),
        ),
      ];
      if (ids.length === 0) return;
      const cards = await this.publishers.find({
        where: { congregationId, id: In(ids) },
        select: { id: true, userId: true },
      });
      const userOf = new Map(cards.map((c) => [c.id, c.userId]));
      for (const r of rows) {
        for (const [publisherId, assistant] of [
          [r.publisherId, false],
          [r.assistantPublisherId, true],
        ] as const) {
          const userId = publisherId ? userOf.get(publisherId) : null;
          if (!userId) continue;
          await this.saveMarks(congregationId, userId, [
            {
              type: 'part',
              id: r.id,
              date,
              kind,
              labelKey: r.partKey,
              labelTitle: r.partTitle,
              assistant,
              slot: null,
              // He was told whom he works with: the other half, or nobody.
              partnerId:
                (assistant ? r.publisherId : r.assistantPublisherId) ?? null,
            },
          ]);
        }
      }
    } catch (err: any) {
      this.logger.warn(`markTold failed: ${err?.message ?? err}`);
    }
  }

  /**
   * Which of these parts each of these people has already been told of, and
   * whom they were told they work with on it — keyed `userId|assignmentId`.
   */
  async toldParts(
    congregationId: string,
    userIds: string[],
    assignmentIds: string[],
  ): Promise<Map<string, Pick<ReminderMark, 'partnerId' | 'partnerKnown'>>> {
    if (userIds.length === 0 || assignmentIds.length === 0) return new Map();
    const marks = await this.notices.find({
      where: {
        congregationId,
        itemType: 'part',
        userId: In(userIds),
        itemId: In(assignmentIds),
      },
      select: {
        userId: true,
        itemId: true,
        partnerPublisherId: true,
        partnerKnown: true,
      },
    });
    return new Map(
      marks.map((m) => [
        `${m.userId}|${m.itemId}`,
        {
          partnerId: m.partnerPublisherId ?? null,
          partnerKnown: !!m.partnerKnown,
        },
      ]),
    );
  }

  /**
   * Days from the congregation's today to this meeting's own day — null when
   * it is not held. A word said this close should say how close it is.
   */
  async daysUntil(
    congregationId: string,
    weekStartDate: string,
    kind: MeetingKindOf,
  ): Promise<number | null> {
    const date = await this.dayOf(congregationId, weekStartDate, kind);
    if (!date) return null;
    return daysBetween(await this.todayOf(congregationId), date);
  }

  /** Marks on this meeting whose item is no longer that person's. */
  private async staleMarks(
    congregationId: string,
    weekStartDate: string,
    kind: MeetingKindOf,
  ): Promise<AssignmentNotice[]> {
    const eventType =
      kind === 'midweek' ? EventType.MIDWEEK : EventType.WEEKEND;
    const rows = await this.assignments.find({
      where: { congregationId, weekStartDate, eventType },
      withDeleted: true,
    });
    if (rows.length === 0) return [];
    const marks = await this.notices.find({
      where: {
        congregationId,
        itemType: 'part',
        itemId: In(rows.map((r) => r.id)),
      },
    });
    if (marks.length === 0) return [];
    const cards = await this.publishers.find({
      where: { congregationId, userId: In(marks.map((m) => m.userId)) },
      select: { id: true, userId: true },
    });
    const cardOf = new Map(cards.map((c) => [c.userId, c.id]));
    const rowById = new Map(rows.map((r) => [r.id, r]));
    return marks.filter((m) => {
      const r = rowById.get(m.itemId);
      const card = cardOf.get(m.userId);
      if (!r || !card) return true;
      if (r.deletedAt || r.status !== AssignmentStatus.PUBLISHED) return true;
      return m.assistant
        ? r.assistantPublisherId !== card
        : r.publisherId !== card;
    });
  }

  /**
   * Whoever was told of a part on this meeting and no longer has it hears so
   * NOW — the «сообщить сейчас» half of a change. Left alone, the evening
   * digest says the same thing tonight.
   */
  async announceRemovals(
    congregationId: string,
    weekStartDate: string,
    kind: MeetingKindOf,
  ): Promise<number> {
    try {
      const today = await this.todayOf(congregationId);
      const stale = await this.staleMarks(congregationId, weekStartDate, kind);
      const byUser = new Map<string, AssignmentNotice[]>();
      for (const m of stale) {
        byUser.set(m.userId, [...(byUser.get(m.userId) ?? []), m]);
      }
      if (byUser.size === 0) return 0;
      const users = await this.users.find({
        where: { id: In([...byUser.keys()]) },
        select: { id: true, uiLanguage: true },
      });
      const langOf = new Map(
        users.map((u) => [u.id, coerceLanguage(u.uiLanguage)]),
      );
      for (const [userId, mine] of byUser) {
        const lines = mine
          .map(toMark)
          .map((item) => ({
            tone: 'cancelled' as const,
            item,
            daysLeft: daysBetween(today, item.date),
          }))
          .filter((l) => l.daysLeft >= 0);
        const text = writeDigest(lines, langOf.get(userId) ?? 'ru');
        if (text) {
          await this.notifications.notify({
            tenantId: congregationId,
            userIds: [userId],
            title: text.title,
            body: text.body,
            kind: 'schedule',
            // A press, not a day: taken away twice on one day is said
            // twice. The marks are dropped below, so it cannot repeat itself.
            key: `schedule:${weekStartDate}:${kind}:removed:${Math.floor(
              Date.now() / 10_000,
            ).toString(36)}:${userId}`,
            data: { type: 'schedule_changed', eventType: kind, weekStartDate },
            emailFallback: true,
          });
        }
        await this.dropMarks(userId, mine.map(toMark));
      }
      return byUser.size;
    } catch (err: any) {
      this.logger.warn(`announceRemovals failed: ${err?.message ?? err}`);
      return 0;
    }
  }

  private async todayOf(congregationId: string): Promise<string> {
    const c = await this.congregations.findOne({
      where: { id: congregationId },
      select: { id: true, timezone: true },
    });
    return todayIn(new Date(), c?.timezone || DEFAULT_CONGREGATION_TIMEZONE);
  }

  // -------------------------------------------------------------------------
  // What the window after an edit shows: who would hear, and when otherwise
  // -------------------------------------------------------------------------

  /**
   * The evening on which the ladder first speaks of an item heard of by
   * nobody — tonight if it is a step and the digest has not gone yet,
   * otherwise the next step down. Null when none is left.
   */
  static nextWord(input: {
    today: string;
    /** Minutes into the congregation's day. */
    minutes: number;
    meetingDate: string;
    steps: readonly number[];
  }): string | null {
    const left = daysBetween(input.today, input.meetingDate);
    for (const step of [...input.steps].sort((a, b) => b - a)) {
      if (step > left) continue;
      if (step === left && input.minutes >= FROM_MINUTES) continue;
      return addDaysISO(input.meetingDate, -step);
    }
    return null;
  }

  async pendingNotice(
    congregationId: string,
    weekStartDate: string,
    kind: MeetingKindOf,
    now = new Date(),
  ): Promise<PendingNotice> {
    const eventType =
      kind === 'midweek' ? EventType.MIDWEEK : EventType.WEEKEND;
    const c = await this.congregations.findOne({
      where: { id: congregationId },
      select: { id: true, timezone: true, language: true },
    });
    const tz = c?.timezone || DEFAULT_CONGREGATION_TIMEZONE;
    const lang = coerceLanguage(c?.language);
    const today = todayIn(now, tz);
    const minutes = minutesOfDayIn(now, tz);
    const meetingDate = await this.dayOf(congregationId, weekStartDate, kind);

    const [changed, stale] = await Promise.all([
      this.assignments.find({
        where: {
          congregationId,
          weekStartDate,
          eventType,
          changedSincePublish: true,
        },
        order: { partOrder: 'ASC' },
      }),
      this.staleMarks(congregationId, weekStartDate, kind),
    ]);

    type Draft = Omit<PendingNoticeRow, 'displayName' | 'reach'> & {
      userId: string | null;
    };
    const drafts: Draft[] = [];
    const closing = await closingPrayers(this.assignments, congregationId, [
      weekStartDate,
    ]);
    for (const a of changed) {
      for (const [publisherId, assistant] of [
        [a.publisherId, false],
        [a.assistantPublisherId, true],
      ] as const) {
        if (!publisherId) continue;
        drafts.push({
          publisherId,
          userId: null,
          tone: 'assigned',
          label: labelOf(
            {
              type: 'part',
              labelKey: partLabelKey(a, closing),
              labelTitle: a.partTitle,
              assistant,
              slot: null,
            },
            lang,
          ),
          nextWord: null,
        });
      }
    }

    const staleCards = stale.length
      ? await this.publishers.find({
          where: { congregationId, userId: In(stale.map((m) => m.userId)) },
          select: { id: true, userId: true },
        })
      : [];
    const cardOfUser = new Map(staleCards.map((p) => [p.userId, p.id]));
    for (const m of stale) {
      const publisherId = cardOfUser.get(m.userId);
      if (!publisherId) continue;
      drafts.push({
        publisherId,
        userId: m.userId,
        tone: 'removed',
        label: labelOf(toMark(m), lang),
        nextWord: null,
      });
    }

    const cards = drafts.length
      ? await this.publishers.find({
          where: {
            congregationId,
            id: In([...new Set(drafts.map((d) => d.publisherId))]),
          },
          select: { id: true, userId: true, displayName: true },
        })
      : [];
    const cardById = new Map(cards.map((p) => [p.id, p]));
    const userIds = cards.map((p) => p.userId).filter((x): x is string => !!x);
    const [users, tokens, subs] = userIds.length
      ? await Promise.all([
          this.users.find({
            where: { id: In(userIds), isActive: true },
            select: { id: true, email: true, reminderLadder: true },
          }),
          this.tokens.find({
            where: { userId: In(userIds) },
            select: { userId: true },
          }),
          this.subs.find({
            where: { userId: In(userIds) },
            select: { userId: true },
          }),
        ])
      : [[], [], []];
    const userById = new Map(users.map((u) => [u.id, u]));
    const hasDevice = new Set([
      ...tokens.map((t) => t.userId),
      ...subs.map((s) => s.userId),
    ]);

    const rows: PendingNoticeRow[] = drafts.map((d) => {
      const card = cardById.get(d.publisherId);
      const user = card?.userId ? userById.get(card.userId) : undefined;
      const reach: PendingNoticeRow['reach'] = !user
        ? 'none'
        : hasDevice.has(user.id)
          ? 'push'
          : user.email
            ? 'email'
            : 'none';
      let nextWord: string | null = null;
      if (meetingDate) {
        nextWord =
          d.tone === 'removed'
            ? // A cancellation waits for no step: tonight, or tomorrow evening
              // if tonight's digest has gone — while the meeting is still ahead.
              (() => {
                const evening =
                  minutes < FROM_MINUTES ? today : addDaysISO(today, 1);
                return evening < meetingDate ? evening : null;
              })()
            : AssignmentRemindersService.nextWord({
                today,
                minutes,
                meetingDate,
                steps: stepsFor('part', ladderOf(user)),
              });
      }
      return {
        publisherId: d.publisherId,
        displayName: card?.displayName ?? '',
        tone: d.tone,
        label: d.label,
        reach,
        nextWord,
      };
    });

    // Waiting is honest only if every person WHO CAN BE REACHED would still
    // hear before the meeting. Somebody with no login hears from nobody either
    // way, and must not hold the others to «сейчас».
    const reachable = rows.filter((r) => r.reach !== 'none');
    const canWait = reachable.every((r) => r.nextWord !== null);
    const dates = reachable
      .map((r) => r.nextWord)
      .filter((x): x is string => !!x)
      .sort();
    return { meetingDate, rows, canWait, nextWord: dates[0] ?? null };
  }

  // -------------------------------------------------------------------------
  // To whoever is responsible for a meeting: what it still lacks
  // -------------------------------------------------------------------------

  /**
   * Seven and three days before a meeting, one message to those responsible
   * for it — if a part has no person, or the person is away that day.
   *
   * The programme is JUDGED and the duties only counted (see readiness): an
   * empty duty may simply not be wanted that evening, so it is not reported.
   */
  async sendGaps(congregationId: string, today: string): Promise<number> {
    const from = mondayOf(today);
    const weeks = await this.readiness.forRange(
      congregationId,
      from,
      addDaysISO(from, 14),
    );
    let sent = 0;
    for (const w of weeks) {
      for (const m of w.meetings) {
        const left = daysBetween(today, m.date);
        if (!GAP_STEPS.includes(left)) continue;
        if (!m.programme.loaded) continue;
        const eventType =
          m.kind === 'midweek' ? EventType.MIDWEEK : EventType.WEEKEND;

        const held = await this.assignments.find({
          where: {
            congregationId,
            weekStartDate: w.weekStart,
            eventType,
            deletedAt: IsNull(),
            status: Not(AssignmentStatus.CANCELLED),
          },
        });
        const people = [
          ...new Set(
            held
              .flatMap((a) => [a.publisherId, a.assistantPublisherId])
              .filter((x): x is string => !!x),
          ),
        ];
        const away = people.length
          ? await this.absences.find({
              where: { congregationId, publisherId: In(people) },
            })
          : [];
        const awayIds = new Set(
          away
            .filter(
              (a) =>
                a.startDate <= m.date && (a.endDate ?? a.startDate) >= m.date,
            )
            .map((a) => a.publisherId),
        );
        if (m.programme.missing.length === 0 && awayIds.size === 0) continue;

        const names = awayIds.size
          ? await this.publishers.find({
              where: { congregationId, id: In([...awayIds]) },
              select: { id: true, displayName: true },
            })
          : [];
        const nameOf = new Map(names.map((p) => [p.id, p.displayName]));

        const holders = await this.responsibilities.find({
          where: {
            congregationId,
            type: In(EVENT_TYPE_RESPONSIBILITY[eventType]),
          },
        });
        let recipients = [...new Set(holders.map((h) => h.userId))].filter(
          Boolean,
        );
        if (recipients.length === 0) {
          // Nobody holds the responsibility: the administrators hear instead,
          // as they do for the report reminders. A gap nobody is told of is
          // the very thing this message exists to prevent.
          const admins = await this.users.find({
            where: { congregationId, role: UserRole.ADMIN, isActive: true },
            select: { id: true },
          });
          recipients = admins.map((a) => a.id);
        }
        if (recipients.length === 0) continue;
        const users = await this.users.find({
          where: { id: In(recipients), isActive: true },
          select: { id: true, uiLanguage: true },
        });

        for (const u of users) {
          const lang = coerceLanguage(u.uiLanguage);
          const words = GAP_WORDS[lang];
          const lines: string[] = [];
          if (m.programme.missing.length > 0) {
            lines.push(
              `${words.missing}: ${m.programme.missing
                .map((k) =>
                  k === CLOSING_PRAYER_PART && m.programme.secondPrayer
                    ? SECOND_PRAYER_LABEL
                    : k,
                )
                .map((k) => PART_NAMES[lang][k] ?? k)
                .join(', ')}`,
            );
          }
          if (awayIds.size > 0) {
            const who = held
              .flatMap((a) => [
                [a.publisherId, a] as const,
                [a.assistantPublisherId, a] as const,
              ])
              .filter(([id]) => id && awayIds.has(id))
              .map(
                ([id, a]) =>
                  `${nameOf.get(id!) ?? ''} (${
                    a.partTitle?.trim() || PART_NAMES[lang][a.partKey] || ''
                  })`,
              );
            lines.push(`${words.absent}: ${[...new Set(who)].join(', ')}`);
          }
          await this.notifications.notify({
            tenantId: congregationId,
            userIds: [u.id],
            title: words.title(
              `${shortDay(m.date, lang)}, ${MEETING_NAMES[m.kind][lang]}`,
            ),
            body: lines.join('\n'),
            kind: 'meeting_gaps',
            key: `gaps:${m.date}:${m.kind}:${left}`,
            data: {
              type: 'meeting_gaps',
              eventType: m.kind,
              weekStartDate: w.weekStart,
            },
          });
          sent += 1;
        }
      }
    }
    return sent;
  }
}
