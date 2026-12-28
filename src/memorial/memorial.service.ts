import { noteLine } from '../special-events/event-messages';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { assertAssignable } from '../common/inactive';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, IsNull, Not, Repository } from 'typeorm';
import { MemorialItem } from '../entities/memorial-item.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { Duty } from '../entities/duty.entity';
import { Publisher } from '../entities/publisher.entity';
import { User } from '../entities/user.entity';
import { EventType } from '../common/enums/event-type.enum';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CongregationClock } from '../common/congregation-clock.service';
import { NotificationsService } from '../notifications/notifications.service';
import { mondayOf } from '../common/week';
import { minutesOfDayIn, todayIn } from '../common/congregation-clock';
import { formatDay, PUSH_STRINGS } from '../common/i18n/push-strings';
import {
  coerceLanguage,
  DEFAULT_LANGUAGE,
} from '../common/i18n/supported-languages';
import {
  MEMORIAL_DEFAULT_THEME,
  MEMORIAL_SECTION,
  MEMORIAL_TEMPLATE,
  SPECIAL_PART,
  SPECIAL_TEMPLATE,
} from './memorial-template';
import { SPECIAL_MEETING_TYPE } from '../common/week-rules';
import { Congregation } from '../entities/congregation.entity';
import type { SupportedLanguage } from '../common/i18n/supported-languages';
import { refusal } from '../common/errors/refusal';

export interface MemorialSheet {
  event: {
    id: string;
    /** 'memorial' or 'special_meeting' (R-12) — one machinery for both. */
    type: string;
    date: string;
    time: string | null;
    address: string | null;
    /** Held elsewhere; with no address yet «место уточняется». */
    elsewhere: boolean;
    theme: string | null;
    themeUrl: string | null;
    publishedAt: string | null;
    // A special meeting only (R-12); null / empty for the Memorial.
    parentEventId: string | null;
    replacesKind: string | null;
    translateTo: string | null;
    invitedCongregations: string[];
    cleaningAfter: boolean;
    note: string | null;
  };
  items: MemorialItem[];
  /** False once the evening has passed: read it, do not rewrite it. */
  editable: boolean;
  /**
   * True when the programme is still a draft and the reader does not plan it:
   * then `items` is empty and the theme withheld, and the app says «the
   * programme is being prepared» (decided 24 September).
   */
  preparing: boolean;
}

/** The evening-before reminder goes out after this hour, local time. */
const EVENING_BEFORE_HOUR = 19;

@Injectable()
export class MemorialService {
  private readonly logger = new Logger(MemorialService.name);

  constructor(
    @InjectRepository(MemorialItem)
    private readonly repo: Repository<MemorialItem>,
    @InjectRepository(SpecialEvent)
    private readonly eventsRepo: Repository<SpecialEvent>,
    @InjectRepository(Duty)
    private readonly dutiesRepo: Repository<Duty>,
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
    private readonly auditLog: AuditLogService,
    private readonly clock: CongregationClock,
    private readonly notifications: NotificationsService,
  ) {}

  private async getEvent(
    congregationId: string,
    specialEventId: string,
  ): Promise<SpecialEvent> {
    const event = await this.eventsRepo.findOne({
      where: {
        id: specialEventId,
        congregationId,
        type: In(['memorial', SPECIAL_MEETING_TYPE]),
      },
    });
    if (!event) throw new NotFoundException('Memorial not found');
    return event;
  }

  /** The kind of meeting the sheet's duties are kept under. */
  private static dutyKindOf(event: SpecialEvent): EventType {
    return event.type === SPECIAL_MEETING_TYPE
      ? EventType.SPECIAL
      : EventType.MEMORIAL;
  }

  private static eventView(
    event: SpecialEvent,
    withTheme: boolean,
  ): MemorialSheet['event'] {
    return {
      id: event.id,
      type: event.type ?? 'memorial',
      date: event.date,
      time: event.time ?? null,
      address: event.address ?? null,
      elsewhere: event.elsewhere ?? false,
      theme: withTheme ? event.memorialTheme : null,
      themeUrl: withTheme ? event.memorialThemeUrl : null,
      publishedAt: withTheme
        ? (event.memorialPublishedAt?.toISOString() ?? null)
        : null,
      parentEventId: event.parentEventId ?? null,
      replacesKind: event.replacesKind ?? null,
      translateTo: event.translateTo ?? null,
      invitedCongregations: event.invitedCongregations ?? [],
      cleaningAfter: event.cleaningAfter ?? true,
      note: event.type === SPECIAL_MEETING_TYPE ? (event.note ?? null) : null,
    };
  }

  /**
   * An evening already past is a record, not a plan.
   *
   * The same rule the circuit visit and the duties of a past meeting follow,
   * in the same words: the day comes from the congregation, and the refusal is
   * written to the journal — a rejection that leaves no trace answers nothing
   * when somebody later asks who tried to change last year's programme.
   */
  private async assertEditable(
    congregationId: string,
    event: SpecialEvent,
  ): Promise<void> {
    const over = event.endDate ?? event.date;
    if (over >= (await this.clock.todayFor(congregationId))) return;

    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'memorial_item',
      entityId: event.id,
      action: 'DENY',
      detail: { reason: 'past_memorial_frozen', memorialDate: over },
    });
    throw new ConflictException(
      refusal(
        'MEMORIAL_PAST_LOCKED',
        'This Memorial has already taken place; its programme is part of the record and can no longer be changed.',
        { date: over },
      ),
    );
  }

  /**
   * The whole sheet for one Memorial, in the order it is read.
   *
   * A DRAFT is for those who prepare it. Reading is open to the whole
   * congregation — but only once it is published: before that a publisher
   * met, in the Programme tab, a sheet of dashes under «Черновик — никто ещё
   * не оповещён», which is the preparers' note to themselves, not news for
   * him. The draft is withheld HERE, not hidden in the app, so it never
   * leaves the server for someone who is not to read it. `planner` is the
   * caller's word that the reader is an elder or an admin — those who may
   * write the sheet (see the controller); left out, as by tests and internal
   * callers, the sheet is whole.
   */
  async sheet(
    congregationId: string,
    specialEventId: string,
    planner = true,
  ): Promise<MemorialSheet> {
    const event = await this.getEvent(congregationId, specialEventId);
    const over = event.endDate ?? event.date;
    if (!event.memorialPublishedAt && !planner) {
      return {
        event: MemorialService.eventView(event, false),
        items: [],
        editable: false,
        preparing: true,
      };
    }
    const items = await this.repo.find({
      where: { congregationId, specialEventId },
      order: { section: 'ASC', sortOrder: 'ASC' },
    });
    return {
      event: MemorialService.eventView(event, true),
      items,
      editable: over >= (await this.clock.todayFor(congregationId)),
      preparing: false,
    };
  }

  /**
   * Fill an empty Memorial — from LAST YEAR'S, and only from the template when
   * there is no last year.
   *
   * This is what keeps the theme and the songs out of the code. They change
   * when the yearly letter changes; typed once, they carry forward on their
   * own, and so do the zone names a congregation invented for its hall. Names
   * are deliberately NOT carried: who says the prayer is decided afresh.
   */
  async prepare(
    congregationId: string,
    specialEventId: string,
  ): Promise<MemorialSheet> {
    const event = await this.getEvent(congregationId, specialEventId);
    await this.assertEditable(congregationId, event);

    const existing = await this.repo.count({
      where: { congregationId, specialEventId },
    });
    if (existing > 0) return this.sheet(congregationId, specialEventId);

    // A special meeting starts from its own sheet (R-12): there is no «last
    // year's» to carry, each visit's talk is its own.
    if (event.type === SPECIAL_MEETING_TYPE) {
      const lang = await this.languageOf(congregationId);
      const rows = SPECIAL_TEMPLATE.filter(
        (l) => l.partKey !== SPECIAL_PART.INTERPRETER || !!event.translateTo,
      ).map((l, i) => ({
        section: MEMORIAL_SECTION.PROGRAMME,
        partKey: l.partKey,
        label: l.label[lang],
        sortOrder: i,
        durationMinutes: l.minutes,
        congregationId,
        specialEventId,
      }));
      await this.repo.save(rows.map((r) => this.repo.create(r)));
      await this.auditLog.logCreate({
        tenantId: congregationId,
        entityType: 'memorial_item',
        entityId: specialEventId,
        after: { from: 'special_template', lines: rows.length },
      });
      return this.sheet(congregationId, specialEventId);
    }

    const previous = await this.findPreviousMemorial(congregationId, event);
    const rows = previous
      ? await this.linesFromPrevious(congregationId, previous)
      : this.linesFromTemplate();

    await this.repo.save(
      rows.map((r) =>
        this.repo.create({ ...r, congregationId, specialEventId }),
      ),
    );

    // The theme travels with the sheet, for the same reason.
    if (!event.memorialTheme) {
      event.memorialTheme = previous?.memorialTheme ?? MEMORIAL_DEFAULT_THEME;
      event.memorialThemeUrl = previous?.memorialThemeUrl ?? null;
      await this.eventsRepo.save(event);
    }

    await this.auditLog.logCreate({
      tenantId: congregationId,
      entityType: 'memorial_item',
      entityId: specialEventId,
      after: {
        from: previous ? 'previous_memorial' : 'template',
        lines: rows.length,
      },
    });

    return this.sheet(congregationId, specialEventId);
  }

  /** The congregation's own language, for the first sheet's words. */
  private async languageOf(congregationId: string): Promise<SupportedLanguage> {
    const c = await this.repo.manager.findOne(Congregation, {
      where: { id: congregationId },
      select: { id: true, language: true },
    });
    return coerceLanguage(c?.language);
  }

  /** The most recent Memorial before this one that actually has a programme. */
  private async findPreviousMemorial(
    congregationId: string,
    event: SpecialEvent,
  ): Promise<SpecialEvent | null> {
    const earlier = await this.eventsRepo.find({
      where: { congregationId, type: 'memorial' },
      order: { date: 'DESC' },
    });
    for (const candidate of earlier) {
      if (candidate.id === event.id || candidate.date >= event.date) continue;
      const has = await this.repo.count({
        where: { congregationId, specialEventId: candidate.id },
      });
      if (has > 0) return candidate;
    }
    return null;
  }

  private linesFromTemplate(): Partial<MemorialItem>[] {
    const rows: Partial<MemorialItem>[] = MEMORIAL_TEMPLATE.map((line, i) => ({
      section: MEMORIAL_SECTION.PROGRAMME,
      partKey: line.partKey,
      label: line.label,
      sortOrder: i,
      songNumber: line.songNumber ?? null,
    }));

    // The places and the duties are NOT laid out here any more: they are
    // ordinary duties of a third kind of meeting now, and `generateWeek` puts
    // them out with all the others. What is left here is the order of the
    // evening, which a duty cannot express.
    return rows;
  }

  /** Labels, order and songs — never the people. */
  private async linesFromPrevious(
    congregationId: string,
    previous: SpecialEvent,
  ): Promise<Partial<MemorialItem>[]> {
    const rows = await this.repo.find({
      where: { congregationId, specialEventId: previous.id },
      order: { section: 'ASC', sortOrder: 'ASC' },
    });
    return rows.map((r) => ({
      section: r.section,
      partKey: r.partKey,
      label: r.label,
      sortOrder: r.sortOrder,
      songNumber: r.songNumber,
      // Notes carry over: «светоотражающие жилетки» is true every year.
      note: r.note,
      publisherId: null,
      personText: null,
    }));
  }

  async addLine(
    congregationId: string,
    specialEventId: string,
    input: {
      section: string;
      label: string;
      partKey?: string | null;
      note?: string | null;
      durationMinutes?: number | null;
    },
    actorUserId?: string,
  ): Promise<MemorialItem> {
    const event = await this.getEvent(congregationId, specialEventId);
    await this.assertEditable(congregationId, event);

    const last = await this.repo.findOne({
      where: { congregationId, specialEventId, section: input.section },
      order: { sortOrder: 'DESC' },
    });
    const entity = this.repo.create({
      congregationId,
      specialEventId,
      section: input.section,
      partKey: input.partKey ?? null,
      label: input.label,
      note: input.note ?? null,
      durationMinutes: input.durationMinutes ?? null,
      sortOrder: (last?.sortOrder ?? -1) + 1,
    });
    const saved = await this.repo.save(entity);
    await this.auditLog.logCreate({
      tenantId: congregationId,
      entityType: 'memorial_item',
      entityId: saved.id,
      actorUserId,
      after: { section: saved.section, label: saved.label },
    });
    return saved;
  }

  async updateLine(
    congregationId: string,
    id: string,
    input: {
      label?: string;
      publisherId?: string | null;
      personText?: string | null;
      songNumber?: number | null;
      note?: string | null;
      durationMinutes?: number | null;
    },
    actorUserId?: string,
  ): Promise<MemorialItem> {
    const item = await this.repo.findOne({ where: { id, congregationId } });
    if (!item) throw new NotFoundException('Line not found');
    const event = await this.getEvent(congregationId, item.specialEventId);
    await this.assertEditable(congregationId, event);

    await assertAssignable(
      this.repo.manager,
      congregationId,
      [input.publisherId],
      [item.publisherId],
    );
    const before = { ...item };
    if (input.label !== undefined) item.label = input.label;
    if (input.publisherId !== undefined) item.publisherId = input.publisherId;
    if (input.personText !== undefined) item.personText = input.personText;
    if (input.songNumber !== undefined) item.songNumber = input.songNumber;
    if (input.note !== undefined) item.note = input.note;
    if (input.durationMinutes !== undefined)
      item.durationMinutes = input.durationMinutes;

    const saved = await this.repo.save(item);
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'memorial_item',
      entityId: id,
      actorUserId,
      before,
      after: saved,
      fields: [
        'label',
        'publisherId',
        'personText',
        'songNumber',
        'note',
        'durationMinutes',
      ],
    });
    if ((before.publisherId ?? null) !== (saved.publisherId ?? null)) {
      await this.tellChange(
        congregationId,
        mondayOf(event.date),
        {
          added: saved.publisherId ?? null,
          removed: before.publisherId ?? null,
          label: saved.label,
        },
        MemorialService.dutyKindOf(event),
      );
    }
    return saved;
  }

  /**
   * Move a line up or down within its own group.
   *
   * By hand, because no automatic order knows any of it: the prayers fall
   * inside the talk, and the rows of a hall read the way the hall is laid out.
   */
  async reorder(
    congregationId: string,
    specialEventId: string,
    section: string,
    orderedIds: string[],
  ): Promise<MemorialItem[]> {
    const event = await this.getEvent(congregationId, specialEventId);
    await this.assertEditable(congregationId, event);

    const rows = await this.repo.find({
      where: { congregationId, specialEventId, section },
    });
    const known = new Set(rows.map((r) => r.id));
    const unknown = orderedIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new NotFoundException(
        'Some of those lines are not part of this Memorial',
      );
    }
    // Anything the caller left out keeps its place at the end, in the order it
    // already had: a partial list must not silently drop lines.
    const rest = rows
      .filter((r) => !orderedIds.includes(r.id))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((r) => r.id);

    const finalOrder = [...orderedIds, ...rest];
    await Promise.all(
      finalOrder.map((id, i) =>
        this.repo.update({ id, congregationId }, { sortOrder: i }),
      ),
    );
    return this.repo.find({
      where: { congregationId, specialEventId, section },
      order: { sortOrder: 'ASC' },
    });
  }

  async removeLine(
    congregationId: string,
    id: string,
    actorUserId?: string,
  ): Promise<void> {
    const item = await this.repo.findOne({ where: { id, congregationId } });
    if (!item) throw new NotFoundException('Line not found');
    const event = await this.getEvent(congregationId, item.specialEventId);
    await this.assertEditable(congregationId, event);

    await this.repo.softDelete({ id, congregationId });
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'memorial_item',
      entityId: id,
      action: 'DELETE',
      actorUserId,
      detail: { section: item.section, label: item.label },
    });
  }

  /** Put a removed line back where it was. */
  async restoreLine(congregationId: string, id: string): Promise<void> {
    const item = await this.repo.findOne({
      where: { id, congregationId },
      withDeleted: true,
    });
    if (!item) throw new NotFoundException('Line not found');
    if (!item.deletedAt) return;
    const event = await this.getEvent(congregationId, item.specialEventId);
    await this.assertEditable(congregationId, event);
    await this.repo.restore({ id, congregationId });
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'memorial_item',
      entityId: id,
      action: 'RESTORE',
      detail: { section: item.section, label: item.label },
    });
  }

  async setTheme(
    congregationId: string,
    specialEventId: string,
    theme: string | null,
    themeUrl: string | null,
  ): Promise<MemorialSheet> {
    const event = await this.getEvent(congregationId, specialEventId);
    await this.assertEditable(congregationId, event);
    const before = {
      memorialTheme: event.memorialTheme ?? null,
      memorialThemeUrl: event.memorialThemeUrl ?? null,
    };
    event.memorialTheme = theme;
    event.memorialThemeUrl = themeUrl;
    await this.eventsRepo.save(event);
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'special_event',
      entityId: event.id,
      before,
      after: { memorialTheme: theme, memorialThemeUrl: themeUrl },
      fields: ['memorialTheme', 'memorialThemeUrl'],
    });
    return this.sheet(congregationId, specialEventId);
  }

  /**
   * Say the sheet is ready.
   *
   * Until this moment the programme is a draft and nobody is told anything:
   * a Memorial is filled in over months, and a brother should not hear he is
   * saying a prayer while half the lines are still empty. Publishing is the
   * one moment everyone learns at once.
   */
  async publish(
    congregationId: string,
    specialEventId: string,
    actorUserId?: string,
  ): Promise<MemorialSheet> {
    const event = await this.getEvent(congregationId, specialEventId);
    await this.assertEditable(congregationId, event);
    if (!event.memorialPublishedAt) {
      event.memorialPublishedAt = new Date();
      await this.eventsRepo.save(event);
      // The journal has no PUBLISH action, and inventing one would mean a
      // word the rest of the journal does not speak. It is an update to the
      // evening — which is exactly what it is.
      await this.auditLog.logUpdate({
        tenantId: congregationId,
        entityType: 'special_event',
        entityId: specialEventId,
        actorUserId,
        before: { memorialPublishedAt: null },
        after: { memorialPublishedAt: event.memorialPublishedAt },
        fields: ['memorialPublishedAt'],
      });
      // Fire-and-forget, as with the schedule: a push that fails must not
      // undo a publication that succeeded.
      void this.tell(congregationId, event, 'published');
    }
    return this.sheet(congregationId, specialEventId);
  }

  /**
   * Everybody written on the evening's sheet, and what each of them has.
   *
   * The programme and the places are ONE sheet to the congregation — the
   * printed page carries both — so they are gathered together here rather
   * than by whichever table they happen to live in. A place is an ordinary
   * duty of the third kind of meeting, which is exactly why it can be asked
   * for by week.
   */
  /**
   * The accounts of everyone with something to do at this Memorial — they
   * hear about it personally the evening before (19:00), with their part, so
   * the congregation-wide «Tomorrow — the Memorial» at 18:00 leaves them out:
   * two messages about the same evening, an hour apart, was one too many
   * (Lionel, 27 September).
   */
  async assigneeUserIds(event: SpecialEvent): Promise<string[]> {
    const byPublisher = await this.sheetAssignees(event.congregationId, event);
    if (byPublisher.size === 0) return [];
    const publishers = await this.publishersRepo.find({
      where: {
        congregationId: event.congregationId,
        id: In([...byPublisher.keys()]),
      },
      select: { id: true, userId: true },
    });
    return publishers.map((p) => p.userId).filter((id): id is string => !!id);
  }

  private async sheetAssignees(
    congregationId: string,
    event: SpecialEvent,
  ): Promise<Map<string, string[]>> {
    const byPublisher = new Map<string, string[]>();
    const add = (publisherId: string | null, label: string) => {
      if (!publisherId) return;
      const list = byPublisher.get(publisherId) ?? [];
      list.push(label);
      byPublisher.set(publisherId, list);
    };

    const lines = await this.repo.find({
      where: { congregationId, specialEventId: event.id },
      order: { sortOrder: 'ASC' },
    });
    for (const line of lines) add(line.publisherId, line.label);

    const duties = await this.dutiesRepo.find({
      where: {
        congregationId,
        weekStartDate: mondayOf(event.date),
        eventType: MemorialService.dutyKindOf(event),
      },
      order: { sortOrder: 'ASC' },
    });
    for (const duty of duties) {
      add(duty.publisherId, duty.customLabel || duty.dutyType);
    }

    return byPublisher;
  }

  /**
   * Tell the people on the sheet, and nobody else.
   *
   * Decided on 2 September: publishing does NOT announce the Memorial to the
   * congregation. Whoever has something to do hears what it is; whoever has
   * nothing hears nothing, which is the same rule the meeting programme
   * follows and the reason these notifications are worth leaving switched on.
   */
  private async tell(
    congregationId: string,
    event: SpecialEvent,
    moment: 'published' | 'tomorrow',
  ): Promise<void> {
    const special = event.type === SPECIAL_MEETING_TYPE;
    // A special meeting still a draft tells nobody anything (R-12): its
    // people learn of it when it is published.
    if (special && !event.memorialPublishedAt) return;
    const kind = special
      ? moment === 'published'
        ? 'specialPublished'
        : 'specialTomorrow'
      : moment === 'published'
        ? 'memorialPublished'
        : 'memorialTomorrow';
    try {
      const byPublisher = await this.sheetAssignees(congregationId, event);
      if (byPublisher.size === 0) return;

      const publishers = await this.publishersRepo.find({
        where: { congregationId, id: In([...byPublisher.keys()]) },
        select: { id: true, userId: true },
      });
      const userIds = publishers
        .map((p) => p.userId)
        .filter((id): id is string => !!id);
      if (userIds.length === 0) return;

      const users = await this.repo.manager.find(User, {
        where: { id: In(userIds) },
        select: { id: true, uiLanguage: true },
      });
      const langByUserId = new Map(
        users.map((u) => [u.id, coerceLanguage(u.uiLanguage)]),
      );

      for (const publisher of publishers) {
        if (!publisher.userId) continue;
        const mine = byPublisher.get(publisher.id) ?? [];
        if (mine.length === 0) continue;
        const lang = langByUserId.get(publisher.userId) ?? DEFAULT_LANGUAGE;
        const strings = PUSH_STRINGS[lang][kind];
        await this.notifications.notify({
          tenantId: congregationId,
          userIds: [publisher.userId],
          title: strings.title,
          body: [
            strings.body({
              day: formatDay(event.date, lang),
              parts: mine.join(', '),
            }),
            // Everybody else gets the note with the general reminder, which
            // leaves out those with a part.
            kind === 'memorialTomorrow' ? noteLine(event.note) : null,
          ]
            .filter(Boolean)
            .join(' '),
          kind: 'memorial',
          key: `memorial:${event.id}:${kind}:${publisher.userId}`,
          data: {
            type: `${special ? 'special' : 'memorial'}_${moment}`,
            weekStartDate: mondayOf(event.date),
            specialEventId: event.id,
          },
        });
      }
    } catch (err: any) {
      this.logger.warn(
        `memorial notify failed for tenant=${congregationId}: ${
          err?.message ?? err
        }`,
      );
    }
  }

  /**
   * The Memorial (or a visit's special meeting) moved to another week: its
   * places go with it, brothers and all (sync audit M4).
   *
   * Places already standing in the new week can only be left over from a
   * removed meeting of the same kind: a second Memorial in a service year
   * (EVENT_MEMORIAL_TAKEN) and a second special meeting in a week
   * (SPECIAL_MEETING_WEEK_TAKEN) are refused. They give way, and a filled
   * one is written in the journal with the brother it named. Until
   * 17 December 2026 a filled leftover stopped the move without a word: the
   * moved meeting's brothers lost their places from every list, and the
   * removed meeting's brother appeared at the real one.
   */
  async moveDuties(
    congregationId: string,
    fromWeek: string,
    toWeek: string,
    opts: {
      eventType?: EventType;
      /** The meeting being moved: it already stands in the new week. */
      movedEventId?: string;
    } = {},
  ): Promise<number> {
    if (fromWeek === toWeek) return 0;
    return this.takeWeek(congregationId, fromWeek, toWeek, opts);
  }

  /**
   * A NEW Memorial or special meeting in a week — created, or another
   * event turned into one — starts with empty places (Lionel, 17 December
   * 2026, after the second review of R-44): the places a removed meeting
   * of the kind left there give way and are journaled, as on a move.
   * Before, the new meeting showed the removed one's brothers as its own.
   */
  async clearLeftovers(
    congregationId: string,
    week: string,
    opts: { eventType?: EventType; newEventId: string },
  ): Promise<void> {
    // A side step of a create: if it fails, the meeting stands and keeps
    // what is in its week; the create itself must not fail for it (third
    // review, 17 December 2026).
    try {
      await this.takeWeek(congregationId, null, week, {
        eventType: opts.eventType,
        movedEventId: opts.newEventId,
      });
    } catch (err) {
      this.logger.warn(
        `leftovers of ${week} not cleared for tenant=${congregationId}: ${
          (err as Error)?.message ?? String(err)
        }`,
      );
    }
  }

  /**
   * The new week cleared of a removed meeting's places; the old one's moved
   * in (a move) — or, for a new meeting, only the places proven a removed
   * meeting's.
   *
   * A move takes the whole week, as R-44 shipped (#311): a second live
   * meeting of the kind in a week is refused, so what stands there is a
   * removed meeting's. A new meeting is stricter (four reviews, 17 December
   * 2026): a week may hold its own places from before (a Memorial turned
   * into another kind and back), and a past meeting's places are frozen
   * history. So a place gives way to a new meeting only if it was made
   * while a removed meeting of the kind in that week stood (between its
   * creation and its removal), and that removed meeting's day is not past.
   */
  private async takeWeek(
    congregationId: string,
    fromWeek: string | null,
    toWeek: string,
    opts: { eventType?: EventType; movedEventId?: string },
  ): Promise<number> {
    const eventType = opts.eventType ?? EventType.MEMORIAL;
    // Another LIVE meeting of the kind in the week owns its places: nothing
    // of it is touched, and the moved meeting's places stay where they are.
    const kind =
      eventType === EventType.SPECIAL ? SPECIAL_MEETING_TYPE : 'memorial';
    const live = await this.eventsRepo.find({
      where: {
        congregationId,
        type: kind,
        ...(opts.movedEventId ? { id: Not(opts.movedEventId) } : {}),
      },
      select: { id: true, date: true },
    });
    if (live.some((e) => mondayOf(String(e.date)) === toWeek)) {
      this.logger.warn(
        `${eventType} ${congregationId}: ${toWeek} holds another live meeting of the kind; its places were left as they are`,
      );
      return 0;
    }
    // For a new meeting: the lifetimes of the removed meetings of this week
    // whose places may still give way (their day not yet past). A place is
    // a leftover only if it was made while one of them stood — between its
    // creation and its removal (fifth review: a week-wide «removed after the
    // place was made» still let a live Memorial's places go after a type
    // round trip with another Memorial made and removed in between).
    let lifetimes: { from: Date; to: Date }[] | null = null;
    if (!fromWeek) {
      const today = await this.clock.todayFor(congregationId);
      const removed = await this.eventsRepo.find({
        where: { congregationId, type: kind, deletedAt: Not(IsNull()) },
        withDeleted: true,
        select: { id: true, date: true, createdAt: true, deletedAt: true },
      });
      lifetimes = removed
        .filter(
          (r) =>
            mondayOf(String(r.date)) === toWeek &&
            String(r.date) >= today &&
            !!r.deletedAt &&
            !!r.createdAt,
        )
        .map((r) => ({ from: r.createdAt, to: r.deletedAt! }));
      if (lifetimes.length === 0) return 0;
    }
    // Take the places, move the old week's in and write the journal in one
    // transaction: a sheet filled in between cannot meet them on a slot,
    // and no place goes without its line.
    return this.dutiesRepo.manager.transaction(async (m) => {
      const repo = m.getRepository(Duty);
      const there = await repo.find({
        where: { congregationId, weekStartDate: toWeek, eventType },
      });
      const going = lifetimes
        ? there.filter((d) =>
            lifetimes!.some(
              (l) => l.from <= d.createdAt && d.createdAt <= l.to,
            ),
          )
        : there;
      // Read before the removal: TypeORM clears the ids of removed rows.
      const taken = going
        .filter((d) => d.publisherId)
        .map((d) => ({
          id: d.id,
          weekStartDate: d.weekStartDate,
          eventType: d.eventType,
          dutyType: d.dutyType,
          slotIndex: d.slotIndex,
          sortOrder: d.sortOrder,
          customLabel: d.customLabel ?? null,
          publisherId: d.publisherId ?? null,
          notes: d.notes ?? null,
        }));
      if (going.length > 0) await repo.remove(going);
      let moved = 0;
      if (fromWeek) {
        const res = await repo.update(
          { congregationId, weekStartDate: fromWeek, eventType },
          { weekStartDate: toWeek },
        );
        moved = res.affected ?? 0;
      }
      // The journal names each brother a leftover held: the application's
      // own step (who moved or made the meeting is in the meeting's line),
      // not an «undo-able» deletion — putting the row back would set a
      // removed meeting's brother into this one. The row is kept to look at.
      for (const d of taken) {
        await this.auditLog.logEvent({
          tenantId: congregationId,
          entityType: 'duty',
          entityId: d.id,
          action: 'DELETE',
          system: true,
          subjectId: d.publisherId,
          detail: {
            weekStartDate: toWeek,
            eventType,
            label: d.customLabel,
            reason: 'left_by_removed_meeting',
            cause: fromWeek ? 'moved' : 'new',
          },
          kept: { rows: [d], whole: false },
          manager: m,
        });
      }
      if (taken.length > 0) {
        this.logger.log(
          `${eventType} ${congregationId}: ${taken.length} filled place(s) of a removed meeting in ${toWeek} gave way to ${fromWeek ? `the meeting moved from ${fromWeek}` : 'a new meeting'}`,
        );
      }
      return moved;
    });
  }

  /**
   * A change to the Memorial's sheet after it was published, told to whom it
   * concerns (sync audit M5, Lionel 24 October 2026): the brother given a
   * line or a place hears what it is, the one taken off hears that. Before
   * publishing, nobody is told anything — the publication says it all.
   */
  async tellChange(
    congregationId: string,
    weekStartDate: string,
    change: {
      added: string | null;
      removed: string | null;
      label: string;
    },
    meeting: EventType = EventType.MEMORIAL,
  ): Promise<void> {
    try {
      if (change.added === change.removed) return;
      const special = meeting === EventType.SPECIAL;
      const events = await this.eventsRepo.find({
        where: {
          congregationId,
          type: special ? SPECIAL_MEETING_TYPE : 'memorial',
        },
      });
      const event = events.find((e) => mondayOf(e.date) === weekStartDate);
      if (!event?.memorialPublishedAt) return;
      if (event.date < (await this.clock.todayFor(congregationId))) return;
      const ids = [change.added, change.removed].filter(
        (x): x is string => !!x,
      );
      const cards = await this.publishersRepo.find({
        where: { congregationId, id: In(ids) },
        select: { id: true, userId: true },
      });
      const userOf = new Map(cards.map((c) => [c.id, c.userId]));
      const stamp = Math.floor(Date.now() / 10_000).toString(36);
      for (const [publisherId, kind] of [
        [change.added, special ? 'specialAssigned' : 'memorialAssigned'],
        [change.removed, special ? 'specialRemoved' : 'memorialRemoved'],
      ] as const) {
        const userId = publisherId ? userOf.get(publisherId) : null;
        if (!userId) continue;
        const user = await this.repo.manager.findOne(User, {
          where: { id: userId },
          select: { id: true, uiLanguage: true },
        });
        const lang = coerceLanguage(user?.uiLanguage);
        const strings = PUSH_STRINGS[lang][kind];
        await this.notifications.notify({
          tenantId: congregationId,
          userIds: [userId],
          title: strings.title,
          body: strings.body({
            day: formatDay(event.date, lang),
            parts: change.label,
          }),
          kind: 'memorial',
          key: `memorial:${event.id}:${kind.endsWith('Assigned') ? 'add' : 'off'}:${stamp}:${userId}`,
          data: {
            type: special ? 'special_published' : 'memorial_published',
            weekStartDate: mondayOf(event.date),
            specialEventId: event.id,
          },
        });
      }
    } catch (err: any) {
      this.logger.warn(
        `memorial change notice failed for tenant=${congregationId}: ${
          err?.message ?? err
        }`,
      );
    }
  }

  /**
   * «The Memorial is tomorrow», to the people who have something to do at it.
   *
   * Runs on every pass of the scheduler and sends after seven in the evening
   * LOCAL TIME — the evening before, when a brother can still put a shirt out
   * and read his line. The day boundary is the congregation's own: a second
   * congregation in another zone would otherwise be reminded on the wrong
   * evening, and nothing about the message would look wrong.
   *
   * Sending twice is impossible by the key, not by the window: a pass missed
   * at 19:00 still sends at 19:15, and a pass repeated sends nothing.
   */
  async remindEveningBefore(now: Date = new Date()): Promise<number> {
    const from = todayIn(new Date(now.getTime() - 86400000), 'UTC');
    const to = todayIn(new Date(now.getTime() + 2 * 86400000), 'UTC');
    const upcoming = await this.eventsRepo.find({
      where: {
        type: In(['memorial', SPECIAL_MEETING_TYPE]),
        date: Between(from, to),
      },
    });

    let sent = 0;
    for (const event of upcoming) {
      const timezone = await this.clock.timezoneOf(event.congregationId);
      const tomorrow = todayIn(new Date(now.getTime() + 86400000), timezone);
      if (event.date !== tomorrow) continue;
      if (minutesOfDayIn(now, timezone) < EVENING_BEFORE_HOUR * 60) continue;
      await this.tell(event.congregationId, event, 'tomorrow');
      sent += 1;
    }
    if (sent > 0) this.logger.log(`memorial reminders: ${sent}`);
    return sent;
  }

  /** Every Memorial the congregation has recorded, newest first. */
  async list(congregationId: string): Promise<SpecialEvent[]> {
    return this.eventsRepo.find({
      where: { congregationId, type: 'memorial' },
      order: { date: 'DESC' },
    });
  }

  /** Memorials whose programme has been published — for readers. */
  async listPublished(congregationId: string): Promise<SpecialEvent[]> {
    return this.eventsRepo.find({
      where: {
        congregationId,
        type: 'memorial',
        memorialPublishedAt: Not(IsNull()),
      },
      order: { date: 'DESC' },
    });
  }
}
