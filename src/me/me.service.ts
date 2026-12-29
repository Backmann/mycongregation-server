import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  SECOND_PRAYER_LABEL,
  TALK_AND_PRAYER_LABEL,
  closingPrayers,
  guestStays,
  partLabelKey,
} from '../common/closing-prayer';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, Between, Brackets } from 'typeorm';
import { Publisher } from '../entities/publisher.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { AuditLogService } from '../audit-log/audit-log.service';
import { Assignment } from '../entities/assignment.entity';
import { Duty } from '../entities/duty.entity';
import { CleaningAssignment } from '../entities/cleaning-assignment.entity';
import { generalWeeks } from '../cleaning/general-cover';
import { FieldServiceMeeting } from '../entities/field-service-meeting.entity';
import { TalkExchange } from '../entities/talk-exchange.entity';
import { ExternalCongregation } from '../entities/external-congregation.entity';
import { PublicTalk } from '../entities/public-talk.entity';
import { CartAssignment } from '../entities/cart-assignment.entity';
import { minus as cartMinus } from '../cart-weeks/cart-time';
import { CoVisitItem } from '../entities/co-visit-item.entity';
import { MemorialItem } from '../entities/memorial-item.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { PioneerMeeting } from '../entities/pioneer-meeting.entity';
import { PioneerSchoolDuty } from '../entities/pioneer-school-duty.entity';
import { PioneerSpell } from '../entities/pioneer-spell.entity';
import {
  conductorIdsOf,
  conductorsOf,
  invitedOn,
} from '../pioneer-meetings/pioneer-meeting-rules';
import { CongregationClock } from '../common/congregation-clock.service';
import { mondayOf } from '../common/week';
import { memorialTakesKind, SPECIAL_MEETING_TYPE } from '../common/week-rules';
import { EventType } from '../common/enums/event-type.enum';

export type MyAssignmentKind =
  | 'meeting'
  | 'duty'
  | 'cleaning'
  | 'cart'
  | 'field_service'
  | 'outgoing_talk'
  | 'co_lunch'
  | 'guest_lunch'
  // The annual meeting of the elders with the pioneers: invited, or the
  // elder who conducts it (label «invited» | «conduct»).
  | 'pioneer_meeting'
  // A school day where he serves (microphone, audio/video…): one item per
  // day, every duty of the day in `schoolDuties` (19 November 2026).
  | 'pioneer_school';

export interface MyAssignmentItem {
  /**
   * The same row's id in the agenda (agenda.types.ts), or its first part —
   * `part:<id>` stands for `part:<id>:assistant` too, `cart:<day>` for the
   * day's shifts. Home ties «изменено» to its rows by it (9 November 2026).
   */
  agendaId?: string;
  kind: MyAssignmentKind;
  /** Best-known calendar date (exact for cart/field service; Monday otherwise). */
  sortDate: string;
  weekStartDate?: string;
  dayOfWeek?: number;
  date?: string;
  eventType?: string;
  time?: string;
  endTime?: string;
  label: string;
  /** Cleaning: hall-plan window numbers for the weekly thorough slot. */
  windows?: number[];
  /** Cleaning: ISO datetime the group agreed to do the thorough cleaning. */
  thoroughPlannedAt?: string;
  /**
   * The weekly cleaning marked «Убрано» (cleaning R-14): when. Every place
   * that shows the cleaning shows it done (12 December 2026 — it stood as
   * still to come on Home and in «my assignments» after it was marked).
   */
  doneAt?: string;
  /** Duty slot number (microphones are numbered 1..n on screen). */
  slotIndex?: number;
  /** Part key for meeting items (lets the client tailor display). */
  partKey?: string;
  /**
   * The weekend's closing prayer (R-87): «second» — it is his only if the
   * guest speaker does not stay; «free» — the guest stays; «too» — he gives the talk and prays after.
   */
  closingPrayer?: 'second' | 'free' | 'too';
  /**
   * The part's whole text from the workbook, when its title is the import's
   * own and keeps only the beginning of it (23 November 2026).
   */
  text?: string;
  /** Program order of the part within the meeting (for sorting). */
  partOrder?: number;
  location?: string;
  /** Outgoing public talk: link to the host hall on a map. */
  mapUrl?: string;
  /** Outgoing public talk: host congregation name. */
  congregationName?: string;
  asAssistant?: boolean;
  /**
   * The other person in a pair, by name.
   *
   * A brother told only «you have Оттачиваем навыки» cannot tell whether he
   * leads it or helps, still less with whom — and the pair is half the
   * assignment. The flag alone was not enough.
   */
  partnerName?: string;
  /**
   * The same people one by one, where there may be more than one — the two
   * who conduct the meeting with the pioneers (9 November 2026).
   */
  partnerNames?: string[];
  /** Field-service visit: he comes as the service overseer's assistant. */
  asOverseerAssistant?: boolean;
  /** Field-service visit: whose group is being visited. */
  groupName?: string;
  /**
   * This field-service meeting IS the service overseer's visit.
   *
   * Needed on its own: the overseer coming without an assistant had no way to
   * be told apart from an ordinary meeting he happens to conduct, and the two
   * read very differently to the man going.
   */
  serviceOverseerVisit?: boolean;
  /**
   * Field-service visit: the OTHER man of the pair, by name.
   *
   * The overseer is told whom he is taking; the assistant is told whom he is
   * going with. Neither should have to ask somebody else who else is coming.
   */
  visitWithName?: string;
  /** The meeting's notice for everyone — «зал на ремонте…». */
  notice?: string | null;
  /** CO-visit lunch: organizer note shown as a task instruction. */
  note?: string;
  /**
   * Pioneer school: his duties of the day, the client names them (its own
   * words for `av`, `microphone`, `ventilation`; `label` for a custom one).
   * `slot` is 1-based and given only where the school has more than one
   * microphone.
   */
  schoolDuties?: { type: string; slot?: number; label?: string }[];
}

/** The fields a publisher may change in their own card. */
export interface MyContactsInput {
  mobilePhone?: string | null;
  email?: string | null;
  address?: string | null;
  homeOffMap?: boolean;
}

export interface MyPublisherResponse {
  publisher: {
    id: string;
    displayName: string;
    firstName: string;
    lastName: string;
    pioneerType: string | null;
    appointment: string | null;
    /** Own — the application's words say «спланировал» or «спланировала». */
    gender: string | null;
    serviceGroupId: string | null;
    /** Own contacts — the publisher keeps these up to date themselves. */
    mobilePhone: string | null;
    email: string | null;
    address: string | null;
    /** Own wish: the home is not on the map «where people live» (R-75). */
    homeOffMap: boolean;
    /** Yearly check: when the contacts were last confirmed, and by whom. */
    contactsConfirmedAt: string | null;
    contactsConfirmedByUserId: string | null;
    /** Congregation name of whoever last confirmed — "checked by" needs a who. */
    contactsConfirmedByName: string | null;
  } | null;
}

export interface MyAssignmentsResponse {
  publisherId: string | null;
  items: MyAssignmentItem[];
}

/**
 * What the signed-in publisher has on a given week, used by the schedule's week
 * drawer to mark weeks at a glance. Meeting parts and duties are per meeting;
 * cleaning belongs to the whole week (their service group is on duty).
 */
export interface MyWeekMarks {
  weekStartDate: string;
  midweekParts: boolean;
  midweekDuties: boolean;
  weekendParts: boolean;
  weekendDuties: boolean;
  cleaning: boolean;
  fieldService: boolean;
}

function fmtISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDaysISO(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return fmtISO(d);
}

// A year ahead. Public talks in other congregations are arranged months in
// advance, and the home screen's «Дальше» zone is meant to answer "what is
// coming that I must prepare for" — an eight-week cut silently hid those.
// The volume is trivial: a few dozen rows per person per year.
const HORIZON_DAYS = 365;

@Injectable()
export class MeService {
  constructor(
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
    @InjectRepository(ServiceGroup)
    private readonly serviceGroupsRepo: Repository<ServiceGroup>,
    private readonly auditLogService: AuditLogService,
    @InjectRepository(Assignment)
    private readonly assignmentsRepo: Repository<Assignment>,
    @InjectRepository(Duty)
    private readonly dutiesRepo: Repository<Duty>,
    @InjectRepository(CleaningAssignment)
    private readonly cleaningRepo: Repository<CleaningAssignment>,
    @InjectRepository(FieldServiceMeeting)
    private readonly fieldRepo: Repository<FieldServiceMeeting>,
    @InjectRepository(CartAssignment)
    private readonly cartAssignmentsRepo: Repository<CartAssignment>,
    @InjectRepository(TalkExchange)
    private readonly talkExchangeRepo: Repository<TalkExchange>,
    @InjectRepository(ExternalCongregation)
    private readonly externalCongregationsRepo: Repository<ExternalCongregation>,
    @InjectRepository(PublicTalk)
    private readonly publicTalksRepo: Repository<PublicTalk>,
    @InjectRepository(CoVisitItem)
    private readonly coVisitItemsRepo: Repository<CoVisitItem>,
    @InjectRepository(MemorialItem)
    private readonly memorialItemsRepo: Repository<MemorialItem>,
    @InjectRepository(SpecialEvent)
    private readonly specialEventsRepo: Repository<SpecialEvent>,
    private readonly clock: CongregationClock,
    // The annual meeting with the pioneers — read here, not through its
    // service: that one sends notifications, and Home only needs the rows.
    @Optional()
    @InjectRepository(PioneerMeeting)
    private readonly pioneerMeetingsRepo?: Repository<PioneerMeeting>,
    @Optional()
    @InjectRepository(PioneerSpell)
    private readonly pioneerSpellsRepo?: Repository<PioneerSpell>,
    // His duties at the pioneer school — the same query as the agenda's.
    @Optional()
    @InjectRepository(PioneerSchoolDuty)
    private readonly schoolDutiesRepo?: Repository<PioneerSchoolDuty>,
  ) {}

  /**
   * Light identity of the publisher linked to the signed-in user.
   * Deliberately returns only non-sensitive fields; private/encrypted
   * publisher data stays behind the publishers module guards.
   */
  async myPublisher(
    tenantId: string,
    userId: string,
  ): Promise<MyPublisherResponse> {
    const me = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
    });
    if (!me) return { publisher: null };
    return {
      publisher: {
        id: me.id,
        displayName: me.displayName,
        firstName: me.firstName,
        lastName: me.lastName,
        pioneerType: me.pioneerType ?? null,
        // Not private: every publisher already sees this in the roster. It is
        // here so a man can be told his own standing on his own screen without
        // fetching the whole roster to find himself in it.
        appointment: me.appointment ?? null,
        gender: me.gender ?? null,
        serviceGroupId: me.serviceGroupId ?? null,
        // Own contacts: the publisher edits these themselves.
        mobilePhone: me.mobilePhone ?? null,
        email: me.email ?? null,
        address: me.address ?? null,
        homeOffMap: me.homeOffMap,
        contactsConfirmedAt: me.contactsConfirmedAt
          ? me.contactsConfirmedAt.toISOString()
          : null,
        contactsConfirmedByUserId: me.contactsConfirmedByUserId ?? null,
        contactsConfirmedByName: await this.resolveActorName(
          tenantId,
          me.contactsConfirmedByUserId,
        ),
      },
    };
  }

  /**
   * A publisher changing their own contacts. Only phone, e-mail and address —
   * the name identifies them across schedules, reports and printed sheets, so
   * it stays with the administrators. Saving also counts as confirming the
   * contacts are current, and the change is written to the audit log, which is
   * what makes "changed by whom and when" visible afterwards.
   */
  /**
   * Turn the user id kept with the contact check into the name the congregation
   * knows, so the card can say who vouched for the data — themselves, or the
   * secretary. Falls back to null when that account has no publisher card.
   */
  private async resolveActorName(
    tenantId: string,
    userId: string | null | undefined,
  ): Promise<string | null> {
    if (!userId) return null;
    const actor = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
      select: { id: true, displayName: true },
    });
    return actor?.displayName ?? null;
  }

  async updateMyContacts(
    tenantId: string,
    userId: string,
    dto: MyContactsInput,
  ): Promise<MyPublisherResponse> {
    const me = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
    });
    if (!me) throw new NotFoundException('No publisher card for this account');

    const before = {
      mobilePhone: me.mobilePhone ?? null,
      email: me.email ?? null,
      address: me.address ?? null,
    };
    if (dto.mobilePhone !== undefined) me.mobilePhone = dto.mobilePhone || null;
    if (dto.email !== undefined) me.email = dto.email || null;
    if (dto.address !== undefined) me.address = dto.address || null;
    const offMapBefore = me.homeOffMap;
    if (dto.homeOffMap !== undefined) me.homeOffMap = dto.homeOffMap;
    me.contactsConfirmedAt = new Date();
    me.contactsConfirmedByUserId = userId;
    await this.publishersRepo.save(me);

    // Field names only — no old number, no new one. The journal has to answer
    // "who changed my phone and when", and it can do that without becoming a
    // permanent second copy of everyone's contact history.
    const changed = (['mobilePhone', 'email', 'address'] as const).filter(
      (f) => (before as Record<string, unknown>)[f] !== (me[f] ?? null),
    );

    await this.auditLogService.logFieldsChanged({
      tenantId,
      entityType: 'publisher',
      entityId: me.id,
      actorUserId: userId,
      subjectId: me.userId ?? null,
      fields: [...changed],
    });
    // The wish is journaled with its values, as on the card (R-75): which way
    // it went is the whole of what there is to know.
    await this.auditLogService.logUpdate({
      tenantId,
      entityType: 'publisher',
      entityId: me.id,
      actorUserId: userId,
      subjectId: me.userId ?? null,
      before: { homeOffMap: offMapBefore },
      after: { homeOffMap: me.homeOffMap },
      fields: ['homeOffMap'],
    });

    return this.myPublisher(tenantId, userId);
  }

  /** "My contacts are still correct" — stamps the yearly check without edits. */
  async confirmMyContacts(
    tenantId: string,
    userId: string,
  ): Promise<MyPublisherResponse> {
    const me = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
    });
    if (!me) throw new NotFoundException('No publisher card for this account');
    me.contactsConfirmedAt = new Date();
    me.contactsConfirmedByUserId = userId;
    await this.publishersRepo.save(me);
    await this.auditLogService.logFact({
      tenantId,
      entityType: 'publisher',
      entityId: me.id,
      action: 'UPDATE',
      actorUserId: userId,
      subjectId: me.id,
      detail: { contactsConfirmed: true },
    });
    return this.myPublisher(tenantId, userId);
  }

  /**
   * Weeks where the signed-in publisher has something on: a meeting part (own
   * or as assistant), a duty, their service group's cleaning, or a field
   * service meeting they conduct. Covers every
   * week, not just the 8-week horizon of myAssignments, because the week drawer
   * lists the whole published range.
   */
  async myWeeks(tenantId: string, userId: string): Promise<MyWeekMarks[]> {
    const me = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
    });
    if (!me) return [];
    const pid = me.id;
    const groupId = me.serviceGroupId ?? null;

    const byWeek = new Map<string, MyWeekMarks>();
    const mark = (week: string): MyWeekMarks => {
      let m = byWeek.get(week);
      if (!m) {
        m = {
          weekStartDate: week,
          midweekParts: false,
          midweekDuties: false,
          weekendParts: false,
          weekendDuties: false,
          cleaning: false,
          fieldService: false,
        };
        byWeek.set(week, m);
      }
      return m;
    };

    const parts = await this.assignmentsRepo
      .createQueryBuilder('a')
      .select('a.week_start_date', 'week')
      .addSelect('a.event_type', 'eventType')
      .where('a.congregation_id = :tenantId', { tenantId })
      .andWhere("a.status = 'published'")
      .andWhere('(a.publisher_id = :pid OR a.assistant_publisher_id = :pid)', {
        pid,
      })
      .groupBy('a.week_start_date')
      .addGroupBy('a.event_type')
      .getRawMany<{ week: string; eventType: string }>();
    for (const r of parts) {
      const m = mark(fmtISO(new Date(r.week)));
      if (r.eventType === 'midweek') m.midweekParts = true;
      if (r.eventType === 'weekend') m.weekendParts = true;
    }

    const duties = await this.dutiesRepo
      .createQueryBuilder('d')
      .select('d.week_start_date', 'week')
      .addSelect('d.event_type', 'eventType')
      .where('d.congregation_id = :tenantId', { tenantId })
      .andWhere('d.publisher_id = :pid', { pid })
      .groupBy('d.week_start_date')
      .addGroupBy('d.event_type')
      .getRawMany<{ week: string; eventType: string }>();
    // The Memorial is a third kind, and the drawer has only two tabs — so its
    // marks go on the kind it TOOK. Without this a brother could open the week
    // (the list now offers it) and find no sign that anything there was his.
    // A visit's special meeting (R-12) the same way: on the kind it takes,
    // or, an extra one, on the kind its day falls on.
    const memorialWeeks = new Map<string, SpecialEvent>();
    const memorialEvents = await this.specialEventsRepo.find({
      where: {
        congregationId: tenantId,
        type: In(['memorial', SPECIAL_MEETING_TYPE]),
      },
    });
    for (const event of memorialEvents) {
      memorialWeeks.set(`${event.type}:${mondayOf(event.date)}`, event);
    }
    const memorialMark = (
      week: string,
      what: 'parts' | 'duties',
      type: string = 'memorial',
    ): void => {
      const event = memorialWeeks.get(`${type}:${week}`);
      if (!event) return;
      const m = mark(week);
      const kind =
        event.replacesKind === 'midweek' || event.replacesKind === 'weekend'
          ? event.replacesKind
          : memorialTakesKind(event.date);
      if (what === 'duties') {
        if (kind === 'midweek') m.midweekDuties = true;
        else m.weekendDuties = true;
      } else {
        if (kind === 'midweek') m.midweekParts = true;
        else m.weekendParts = true;
      }
    };

    for (const r of duties) {
      const week = fmtISO(new Date(r.week));
      if (r.eventType === 'memorial' || r.eventType === EventType.SPECIAL) {
        memorialMark(
          week,
          'duties',
          r.eventType === 'memorial' ? 'memorial' : SPECIAL_MEETING_TYPE,
        );
        continue;
      }
      const m = mark(week);
      if (r.eventType === 'midweek') m.midweekDuties = true;
      if (r.eventType === 'weekend') m.weekendDuties = true;
    }

    // A programme line of a PUBLISHED Memorial — the same bar the personal
    // list uses, since an unfinished sheet is nobody's assignment yet.
    const publishedMemorials = memorialEvents.filter(
      (e) => !!e.memorialPublishedAt,
    );
    if (publishedMemorials.length > 0) {
      const lines = await this.memorialItemsRepo.find({
        where: {
          congregationId: tenantId,
          specialEventId: In(publishedMemorials.map((e) => e.id)),
          publisherId: pid,
        },
      });
      const eventById = new Map(publishedMemorials.map((e) => [e.id, e]));
      for (const line of lines) {
        const event = eventById.get(line.specialEventId);
        if (!event) continue;
        memorialMark(mondayOf(event.date), 'parts', event.type ?? 'memorial');
      }
    }

    if (groupId) {
      const cleaning = await this.cleaningRepo
        .createQueryBuilder('c')
        .select('c.week_start_date', 'week')
        .where('c.congregation_id = :tenantId', { tenantId })
        .andWhere('c.service_group_id = :groupId', { groupId })
        .andWhere(
          // The weekly one in a week a general cleaning covers is no
          // cleaning of the group's (R-11).
          `NOT (c.slot_type = 'thorough' AND EXISTS (
            SELECT 1 FROM special_events e
             WHERE e.congregation_id = c.congregation_id
               AND e.type = 'general_cleaning' AND e.deleted_at IS NULL
               AND date_trunc('week', e.date) <= c.week_start_date
               AND date_trunc('week', COALESCE(e.end_date, e.date)) >= c.week_start_date))`,
        )
        .groupBy('c.week_start_date')
        .getRawMany<{ week: string }>();
      for (const r of cleaning) {
        mark(fmtISO(new Date(r.week))).cleaning = true;
      }
    }

    const field = await this.fieldRepo
      .createQueryBuilder('f')
      .select('f.week_start_date', 'week')
      .where('f.congregation_id = :tenantId', { tenantId })
      .andWhere('f.published_at IS NOT NULL')
      // A meeting called off was nobody's week of service.
      .andWhere('f.cancelled_at IS NULL')
      // The visit belongs to the assistant as much as to the man conducting:
      // he goes to that group, on that day, and until now nothing told him so.
      .andWhere(
        '(f.conductor_publisher_id = :pid OR f.service_overseer_publisher_id = :pid OR f.service_overseer_assistant_id = :pid)',
        { pid },
      )
      .groupBy('f.week_start_date')
      .getRawMany<{ week: string }>();
    for (const r of field) {
      mark(fmtISO(new Date(r.week))).fieldService = true;
    }

    return [...byWeek.values()].sort((a, b) =>
      a.weekStartDate < b.weekStartDate ? 1 : -1,
    );
  }

  async myAssignments(
    tenantId: string,
    userId: string,
  ): Promise<MyAssignmentsResponse> {
    const me = await this.publishersRepo.findOne({
      where: { congregationId: tenantId, userId },
    });
    if (!me) {
      return { publisherId: null, items: [] };
    }
    const pid = me.id;
    const today = await this.clock.todayFor(tenantId);
    const weekFloor = mondayOf(today);
    const horizon = addDaysISO(today, HORIZON_DAYS);

    const items: MyAssignmentItem[] = [];

    // ---- Meeting assignments (incl. assistant parts) ----
    const meetings = await this.assignmentsRepo
      .createQueryBuilder('a')
      .where('a.congregation_id = :tenantId', { tenantId })
      .andWhere('a.week_start_date BETWEEN :ws AND :we', {
        ws: weekFloor,
        we: horizon,
      })
      .andWhere("a.status = 'published'")
      .andWhere('(a.publisher_id = :pid OR a.assistant_publisher_id = :pid)', {
        pid,
      })
      .orderBy('a.week_start_date', 'ASC')
      .getMany();
    // Names of the other halves of the pairs, fetched once for all of them.
    const partnerIds = new Set<string>();
    for (const a of meetings) {
      const other =
        a.assistantPublisherId === pid ? a.publisherId : a.assistantPublisherId;
      if (other) partnerIds.add(other);
    }
    const partners = partnerIds.size
      ? await this.publishersRepo.find({
          where: { congregationId: tenantId, id: In([...partnerIds]) },
        })
      : [];
    const partnerName = new Map(
      partners.map((p) => [p.id, `${p.lastName} ${p.firstName}`.trim()]),
    );

    const closing = await closingPrayers(
      this.assignmentsRepo,
      tenantId,
      meetings.map((a) => a.weekStartDate),
    );

    for (const a of meetings) {
      const said = partLabelKey(a, closing);
      const otherId =
        a.assistantPublisherId === pid ? a.publisherId : a.assistantPublisherId;
      items.push({
        agendaId: `part:${a.id}`,
        kind: 'meeting',
        sortDate: a.weekStartDate,
        weekStartDate: a.weekStartDate,
        eventType: a.eventType,
        label: a.partTitle || a.partKey,
        partKey: a.partKey,
        // A title someone changed by hand is his: the file's text is not shown over it.
        ...(a.partText && a.partTitle && a.partTitle === a.importedTitle
          ? { text: a.partText }
          : {}),
        ...(said === SECOND_PRAYER_LABEL
          ? {
              closingPrayer: guestStays(closing, a.weekStartDate)
                ? ('free' as const)
                : ('second' as const),
            }
          : said === TALK_AND_PRAYER_LABEL
            ? { closingPrayer: 'too' as const }
            : {}),
        partOrder: a.partOrder,
        asAssistant: a.assistantPublisherId === pid,
        partnerName: otherId ? partnerName.get(otherId) : undefined,
      });
    }

    // ---- The Memorial: the evening brings its own day ----
    //
    // Everything else on this list is dated from the week's settings, and the
    // Memorial is in neither of them: it is a third kind of meeting, held on
    // a day of its own, at an hour of its own, sometimes in a rented room.
    // The event knows all three, so it is asked once here and used twice
    // below — for its places, and for its programme.
    // A visit's special meeting (R-12) is the same: its own day and hour.
    const memorials = await this.specialEventsRepo.find({
      where: {
        congregationId: tenantId,
        type: In(['memorial', SPECIAL_MEETING_TYPE]),
        // To the end of the horizon's week: a place of that week is read
        // below, and its evening may fall after the horizon itself.
        date: Between(weekFloor, addDaysISO(mondayOf(horizon), 6)),
      },
    });
    const memorialByWeek = new Map<string, SpecialEvent>();
    for (const event of memorials) {
      const kind =
        event.type === SPECIAL_MEETING_TYPE ? EventType.SPECIAL : 'memorial';
      memorialByWeek.set(`${kind}:${mondayOf(event.date)}`, event);
    }

    // ---- Meeting duties ----
    const duties = await this.dutiesRepo
      .createQueryBuilder('d')
      .where('d.congregation_id = :tenantId', { tenantId })
      .andWhere('d.week_start_date BETWEEN :ws AND :we', {
        ws: weekFloor,
        we: horizon,
      })
      .andWhere('d.publisher_id = :pid', { pid })
      .orderBy('d.week_start_date', 'ASC')
      .getMany();
    for (const d of duties) {
      // A place at the Memorial used to arrive with a week and nothing else,
      // so a brother on the parking saw «the week of 30 March» where everyone
      // else saw a day and an hour.
      const event =
        d.eventType === 'memorial' || d.eventType === EventType.SPECIAL
          ? memorialByWeek.get(`${d.eventType}:${d.weekStartDate}`)
          : undefined;
      // A place of a Memorial or a special meeting that is not there — the
      // meeting was removed — is kept for its way back, but is nobody's task
      // meanwhile: it used to stay on his list with a week and no day
      // (review of R-12, 11 December 2026). Home already left it out.
      if (
        (d.eventType === 'memorial' || d.eventType === EventType.SPECIAL) &&
        !event
      ) {
        continue;
      }
      items.push({
        agendaId: `duty:${d.id}`,
        kind: 'duty',
        sortDate: event?.date ?? d.weekStartDate,
        weekStartDate: d.weekStartDate,
        date: event?.date,
        eventType: d.eventType,
        time: event?.time ?? undefined,
        location: event?.address ?? undefined,
        label: d.customLabel || d.dutyType,
        slotIndex: d.slotIndex,
      });
    }

    // ---- The Memorial programme ----
    //
    // It lives in `memorial_items`, not in `assignments`, so nothing above
    // reaches it: the brother saying the prayer for the bread had no line
    // anywhere on his own list. Only a PUBLISHED evening counts — an unfinished
    // sheet is the reason publishing exists at all, exactly as a draft
    // programme stays out of this list for the other two meetings.
    const publishedMemorials = memorials.filter((e) => !!e.memorialPublishedAt);
    if (publishedMemorials.length > 0) {
      const lines = await this.memorialItemsRepo.find({
        where: {
          congregationId: tenantId,
          specialEventId: In(publishedMemorials.map((e) => e.id)),
          publisherId: pid,
        },
        order: { sortOrder: 'ASC' },
      });
      const eventById = new Map(publishedMemorials.map((e) => [e.id, e]));
      for (const line of lines) {
        const event = eventById.get(line.specialEventId);
        if (!event) continue;
        items.push({
          agendaId: `memorial_part:${line.id}`,
          kind: 'meeting',
          sortDate: event.date,
          weekStartDate: mondayOf(event.date),
          date: event.date,
          eventType:
            event.type === SPECIAL_MEETING_TYPE
              ? EventType.SPECIAL
              : 'memorial',
          time: event.time ?? undefined,
          location: event.address ?? undefined,
          label: line.label,
          partKey: line.partKey ?? undefined,
          partOrder: line.sortOrder,
        });
      }
    }

    // ---- Cleaning (assigned to my service group) ----
    if (me.serviceGroupId) {
      const cleanings = await this.cleaningRepo
        .createQueryBuilder('c')
        .where('c.congregation_id = :tenantId', { tenantId })
        .andWhere('c.week_start_date BETWEEN :ws AND :we', {
          ws: weekFloor,
          we: horizon,
        })
        .andWhere('c.service_group_id = :gid', { gid: me.serviceGroupId })
        .orderBy('c.week_start_date', 'ASC')
        .getMany();
      // A week a general cleaning covers has no weekly cleaning (R-11).
      const covered = cleanings.some((c) => c.slotType === 'thorough')
        ? await generalWeeks(
            this.cleaningRepo.manager.getRepository(SpecialEvent),
            tenantId,
            weekFloor,
            horizon,
          )
        : new Map();
      for (const c of cleanings) {
        if (c.slotType === 'thorough' && covered.has(c.weekStartDate)) continue;
        items.push({
          agendaId: `cleaning:${c.id}`,
          kind: 'cleaning',
          sortDate: c.weekStartDate,
          weekStartDate: c.weekStartDate,
          label: c.slotType,
          ...(c.slotType === 'thorough' && c.windows?.length
            ? { windows: c.windows }
            : {}),
          ...(c.slotType === 'thorough' && c.thoroughPlannedAt
            ? { thoroughPlannedAt: c.thoroughPlannedAt.toISOString() }
            : {}),
          ...(c.doneAt ? { doneAt: new Date(c.doneAt).toISOString() } : {}),
        });
      }
    }

    // The general cleaning was listed here for everybody until 25 November
    // 2026; it is an event since (special-events R-09), shown with the
    // congregation's events.

    // ---- Field service meetings (as conductor) ----
    // ---- Public witnessing (cart) assignments ----
    const cartAssignments = await this.cartAssignmentsRepo
      .createQueryBuilder('a')
      .innerJoinAndSelect('a.day', 'd')
      .innerJoinAndSelect('d.week', 'w')
      .leftJoinAndSelect('d.location', 'loc')
      .where('a.publisher_id = :pid', { pid })
      .andWhere('a.congregation_id = :tenantId', { tenantId })
      .andWhere("w.status = 'published'")
      .andWhere('d.date BETWEEN :today AND :horizon', { today, horizon })
      .orderBy('d.date', 'ASC')
      .getMany();
    // A part called off is no longer anyone's time at the stand.
    const offRows: { day_id: string; start_time: string; end_time: string }[] =
      cartAssignments.length
        ? await this.cartAssignmentsRepo.query(
            `SELECT day_id, start_time, end_time FROM cart_cancellations WHERE day_id = ANY($1::uuid[])`,
            [[...new Set(cartAssignments.map((a) => a.dayId))]],
          )
        : [];
    for (const a of cartAssignments) {
      const off = offRows
        .filter((o) => o.day_id === a.dayId)
        .map((o) => ({ startTime: o.start_time, endTime: o.end_time }));
      for (const s of cartMinus(a, off)) {
        items.push({
          agendaId: `cart:${a.dayId}`,
          kind: 'cart',
          sortDate: a.day.date,
          date: a.day.date,
          time: s.startTime,
          endTime: s.endTime,
          label: a.day.location?.name ?? '',
          location: a.day.location?.name ?? '',
        });
      }
    }

    const fieldMeetings = await this.fieldRepo
      .createQueryBuilder('f')
      .where('f.congregation_id = :tenantId', { tenantId })
      // A draft is nobody's assignment yet; a cancelled one is nobody's
      // any more — he was told so, with the reason.
      .andWhere('f.published_at IS NOT NULL')
      .andWhere('f.cancelled_at IS NULL')
      .andWhere('f.week_start_date BETWEEN :ws AND :we', {
        ws: weekFloor,
        we: horizon,
      })
      // The overseer and his assistant go to a visit whoever conducts it.
      // Asking for the conductor alone left the assistant with no such item
      // at all (and the overseer, when his assistant conducts), although
      // everything below was written to describe exactly that pair.
      .andWhere(
        new Brackets((w) =>
          w
            .where('f.conductor_publisher_id = :pid', { pid })
            .orWhere(
              new Brackets((v) =>
                v
                  .where('f.service_overseer_visit = true')
                  .andWhere(
                    '(f.service_overseer_publisher_id = :pid OR f.service_overseer_assistant_id = :pid)',
                    { pid },
                  ),
              ),
            ),
        ),
      )
      .orderBy('f.week_start_date', 'ASC')
      .getMany();
    // Group names and the other man of each pair, fetched once for all of the
    // visits rather than one query per row.
    const visitGroupIds = new Set<string>();
    const visitPeerIds = new Set<string>();
    for (const f of fieldMeetings) {
      if (f.serviceGroupId) visitGroupIds.add(f.serviceGroupId);
      if (!f.serviceOverseerVisit) continue;
      const peer =
        f.serviceOverseerAssistantId === pid
          ? f.serviceOverseerPublisherId
          : f.serviceOverseerAssistantId;
      if (peer) visitPeerIds.add(peer);
    }
    const visitGroups = visitGroupIds.size
      ? await this.serviceGroupsRepo.find({
          where: { congregationId: tenantId, id: In([...visitGroupIds]) },
        })
      : [];
    const groupNameById = new Map(visitGroups.map((g) => [g.id, g.name]));
    const visitPeers = visitPeerIds.size
      ? await this.publishersRepo.find({
          where: { congregationId: tenantId, id: In([...visitPeerIds]) },
        })
      : [];
    const peerNameById = new Map(
      visitPeers.map((p) => [p.id, `${p.lastName} ${p.firstName}`.trim()]),
    );

    for (const f of fieldMeetings) {
      const exact = addDaysISO(f.weekStartDate, (f.dayOfWeek ?? 1) - 1);
      if (exact < today) continue;
      const peerId = f.serviceOverseerVisit
        ? f.serviceOverseerAssistantId === pid
          ? f.serviceOverseerPublisherId
          : f.serviceOverseerAssistantId
        : null;
      items.push({
        agendaId: `field_service:${f.id}`,
        kind: 'field_service',
        sortDate: exact,
        weekStartDate: f.weekStartDate,
        dayOfWeek: f.dayOfWeek,
        time: f.startTime,
        label: f.address,
        location: f.address,
        serviceOverseerVisit: !!f.serviceOverseerVisit,
        asOverseerAssistant:
          f.serviceOverseerVisit && f.serviceOverseerAssistantId === pid,
        groupName: f.serviceGroupId
          ? groupNameById.get(f.serviceGroupId)
          : undefined,
        visitWithName: peerId ? peerNameById.get(peerId) : undefined,
        notice: f.notice ?? null,
      });
    }

    // ---- Outgoing public talks (our brother speaks at another congregation) ----
    const outgoing = await this.talkExchangeRepo
      .createQueryBuilder('te')
      .where('te.congregation_id = :tenantId', { tenantId })
      .andWhere("te.direction = 'outgoing'")
      .andWhere('te.publisher_id = :pid', { pid })
      .andWhere('te.date BETWEEN :today AND :horizon', { today, horizon })
      .orderBy('te.date', 'ASC')
      .getMany();
    for (const e of outgoing) {
      const host = e.hostCongregationId
        ? await this.externalCongregationsRepo.findOne({
            where: { id: e.hostCongregationId, congregationId: tenantId },
          })
        : null;
      const talk = e.publicTalkId
        ? await this.publicTalksRepo.findOne({ where: { id: e.publicTalkId } })
        : null;
      items.push({
        agendaId: `outgoing_talk:${e.id}`,
        kind: 'outgoing_talk',
        sortDate: e.date,
        date: e.date,
        time: host?.meetingTime ?? undefined,
        // A special talk has a theme of its own and no number; before 22
        // October 2026 it fell back to the hall's name, so Home said the
        // congregation twice and the theme nowhere.
        label: talk
          ? `№${talk.number}. ${talk.title}`
          : e.specialTheme?.trim() || (host?.name ?? ''),
        location: host?.address ?? undefined,
        mapUrl: host?.mapUrl ?? undefined,
        congregationName: host?.name ?? undefined,
      });
    }

    // ---- CO-visit lunches the publisher organizes (note = instruction) ----
    const coLunches = await this.coVisitItemsRepo
      .createQueryBuilder('c')
      // A draft week is the planner's alone (18 November 2026).
      .innerJoin(
        'special_events',
        'ev',
        'ev.id = c.special_event_id AND ev.co_published_at IS NOT NULL',
      )
      .where('c.congregation_id = :tenantId', { tenantId })
      .andWhere("c.kind IN ('lunch', 'lunch_box')")
      // The old empty copies of a lunch for the overseer's wife are nobody's:
      // the lunch is the overseer's row (18 November 2026).
      .andWhere('c.for_wife = false')
      .andWhere('c.assignee_publisher_id = :pid', { pid })
      .andWhere('c.item_date BETWEEN :today AND :horizon', { today, horizon })
      .orderBy('c.item_date', 'ASC')
      .getMany();
    for (const c of coLunches) {
      if (c.itemDate < today) continue;
      items.push({
        agendaId: `co_visit:${c.id}`,
        kind: 'co_lunch',
        sortDate: c.itemDate,
        date: c.itemDate,
        time: c.startTime ?? undefined,
        label: c.kind,
        note: c.note ?? undefined,
      });
    }

    // ---- The guest speaker's lunch bag she brings (26 October 2026) ----
    // Until now she heard of it only by the Friday evening's notice; the
    // task stands among her own from the day she is chosen. The meeting's
    // hour is the app's to add, from the settings it already holds.
    const lunches = await this.talkExchangeRepo
      .createQueryBuilder('te')
      .leftJoinAndSelect('te.visitingSpeaker', 'vs')
      .leftJoinAndSelect('vs.externalCongregation', 'vc')
      .where('te.congregation_id = :tenantId', { tenantId })
      .andWhere("te.direction = 'incoming'")
      .andWhere("te.status <> 'did_not_happen'")
      .andWhere('te.meeting_cancelled = false')
      .andWhere('te.hospitality_publisher_id = :pid', { pid })
      .andWhere('te.date BETWEEN :today AND :horizon', { today, horizon })
      .orderBy('te.date', 'ASC')
      .getMany();
    for (const e of lunches) {
      const card = e.visitingSpeaker;
      const name = card
        ? [card.firstName, card.lastName].filter(Boolean).join(' ')
        : (e.speakerName?.trim() ?? '');
      const cong =
        card?.externalCongregation?.name ?? e.speakerCongregation ?? undefined;
      items.push({
        agendaId: `guest_lunch:${e.id}`,
        kind: 'guest_lunch',
        sortDate: String(e.date).slice(0, 10),
        date: String(e.date).slice(0, 10),
        label: name,
        congregationName: cong?.trim() || undefined,
      });
    }

    // ---- The annual meeting with the pioneers (S-211) ----
    // Invited while he pioneers on its day; the elder who conducts it too.
    if (this.pioneerMeetingsRepo && this.pioneerSpellsRepo) {
      const meetings = await this.pioneerMeetingsRepo.find({
        where: { congregationId: tenantId, date: Between(today, horizon) },
        order: { date: 'ASC' },
      });
      const mySpells = meetings.length
        ? await this.pioneerSpellsRepo.find({
            where: { congregationId: tenantId, publisherId: pid },
          })
        : [];
      const cards = new Map(
        (meetings.length
          ? await this.publishersRepo.find({
              where: {
                congregationId: tenantId,
                id: In([
                  ...new Set(meetings.flatMap((m) => conductorIdsOf(m))),
                ]),
              },
              withDeleted: true,
            })
          : []
        ).map((c) => [c.id, c]),
      );
      for (const m of meetings) {
        const day = String(m.date).slice(0, 10);
        // One or two conduct it, by card or by a written name (9 November
        // 2026); conducting it is his invitation.
        const places = conductorsOf(m);
        const conducts = places.some((c) => c.publisherId === pid);
        if (!conducts && !invitedOn(mySpells, day).includes(pid)) continue;
        const others = places
          .filter((c) => !conducts || c.publisherId !== pid)
          .map((c) => {
            const card = c.publisherId ? cards.get(c.publisherId) : undefined;
            return card
              ? [card.lastName, card.firstName].filter(Boolean).join(' ')
              : (c.name ?? '');
          })
          .filter(Boolean);
        items.push({
          agendaId: `pioneer_meeting:${m.id}`,
          kind: 'pioneer_meeting',
          sortDate: day,
          date: day,
          time: m.timeStart ?? undefined,
          endTime: m.timeEnd ?? undefined,
          label: conducts ? 'conduct' : 'invited',
          location: m.place ?? undefined,
          // For the invited: who conducts it; for a conductor: the other one.
          partnerName: others.length ? others.join(', ') : undefined,
          partnerNames: others.length ? others : undefined,
        });
      }
    }

    // ---- Pioneer school: the days he serves there ----
    // Home showed the school's own absence («В отъезде») and nothing of the
    // duty (review, 18 November 2026). One item per school day, as the
    // agenda has it (agenda.service.ts).
    if (this.schoolDutiesRepo) {
      const duties = await this.schoolDutiesRepo
        .createQueryBuilder('d')
        .innerJoinAndSelect('d.day', 'y')
        .innerJoinAndSelect('y.school', 's')
        .innerJoin('d.helper', 'h')
        .where('d.congregation_id = :tenantId', { tenantId })
        .andWhere('h.publisher_id = :pid', { pid })
        .andWhere('h.deleted_at IS NULL')
        .andWhere('s.deleted_at IS NULL')
        .andWhere('y.date BETWEEN :from AND :to', { from: today, to: horizon })
        .getMany();
      const byDay = new Map<string, PioneerSchoolDuty[]>();
      for (const d of duties) {
        const key = `${d.day.schoolId}|${String(d.day.date).slice(0, 10)}`;
        byDay.set(key, [...(byDay.get(key) ?? []), d]);
      }
      for (const [key, list] of byDay) {
        const [schoolId, day] = key.split('|');
        const first = list[0];
        const s = first.day.school;
        const hhmm = (t: string | null | undefined) =>
          t ? t.slice(0, 5) : undefined;
        list.sort(
          (a, b) =>
            String(a.dutyType).localeCompare(String(b.dutyType)) ||
            a.slotIndex - b.slotIndex,
        );
        items.push({
          agendaId: `pioneer_school:${schoolId}:${day}`,
          kind: 'pioneer_school',
          sortDate: day,
          date: day,
          time: hhmm(first.day.startTime) ?? hhmm(s.startTime),
          endTime: hhmm(first.day.endTime) ?? hhmm(s.endTime),
          label: s.title,
          location:
            [s.hallName?.trim(), s.hallAddress?.trim()]
              .filter(Boolean)
              .join(', ') || undefined,
          schoolDuties: list.map((d) => ({
            type: String(d.dutyType),
            ...(String(d.dutyType) === 'microphone' && s.microphoneSlots > 1
              ? { slot: d.slotIndex + 1 }
              : {}),
            ...(d.customLabel?.trim() ? { label: d.customLabel.trim() } : {}),
          })),
        });
      }
    }

    items.sort((x, y) => x.sortDate.localeCompare(y.sortDate));
    return { publisherId: pid, items };
  }
}
