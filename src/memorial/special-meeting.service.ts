import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, IsNull, Not, Repository } from 'typeorm';
import { SpecialEvent } from '../entities/special-event.entity';
import { MemorialItem } from '../entities/memorial-item.entity';
import { Duty } from '../entities/duty.entity';
import { Congregation } from '../entities/congregation.entity';
import { MeetingSettings } from '../entities/meeting-settings.entity';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CongregationClock } from '../common/congregation-clock.service';
import { EventType } from '../common/enums/event-type.enum';
import { mondayOf } from '../common/week';
import {
  addDaysISO,
  SPECIAL_MEETING_TYPE,
  type MeetingKind,
} from '../common/week-rules';
import {
  loadWeekRulesContext,
  rulesFromContext,
} from '../common/week-rules.service';
import { coerceLanguage } from '../common/i18n/supported-languages';
import { refusal } from '../common/errors/refusal';
import { MemorialService, type MemorialSheet } from './memorial.service';
import { SPECIAL_PART, SPECIAL_TEMPLATE } from './memorial-template';

/** The visit a special meeting may be held in (R-12). */
export const SPECIAL_MEETING_PARENTS = ['branch_representative_visit'];

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface SpecialMeetingInput {
  date?: string;
  time?: string;
  elsewhere?: boolean;
  address?: string | null;
  replacesKind?: MeetingKind | null;
  translateTo?: string | null;
  invitedCongregations?: string[] | null;
  cleaningAfter?: boolean;
  note?: string | null;
  theme?: string | null;
}

const TITLE = {
  ru: 'Специальная встреча собрания',
  en: 'Special meeting of the congregation',
  de: 'Sonderzusammenkunft der Versammlung',
};

/**
 * A special meeting of the congregation inside a branch representative's
 * visit (special-events R-12, Lionel 10 December 2026).
 *
 * It is an event of its own, `special_meeting`, hung on the visit, and a
 * meeting of its own kind (`EventType.SPECIAL`): the programme is the sheet
 * the Memorial already has (chairman, songs, prayers, the talk with its
 * length, the interpreter), the duties are an ordinary meeting's, the after-
 * meeting group cleans after it, and its attendance is kept apart from the
 * S-3 — unless it stands in for one of the week's meetings, when it IS that
 * meeting.
 *
 * Kept here, not in the events' own service: an event saved there is
 * announced to the whole congregation and judged by rules that are not this
 * meeting's. Here nobody is told anything until the programme is published.
 */
@Injectable()
export class SpecialMeetingService {
  constructor(
    @InjectRepository(SpecialEvent)
    private readonly events: Repository<SpecialEvent>,
    @InjectRepository(MemorialItem)
    private readonly items: Repository<MemorialItem>,
    @InjectRepository(Duty)
    private readonly duties: Repository<Duty>,
    private readonly memorial: MemorialService,
    private readonly auditLog: AuditLogService,
    private readonly clock: CongregationClock,
  ) {}

  /** The special meeting of a visit, or null. */
  async ofVisit(
    congregationId: string,
    visitId: string,
  ): Promise<SpecialEvent | null> {
    return this.events.findOne({
      where: {
        congregationId,
        parentEventId: visitId,
        type: SPECIAL_MEETING_TYPE,
      },
    });
  }

  private async visit(
    congregationId: string,
    visitId: string,
    withDeleted = false,
  ): Promise<SpecialEvent> {
    const visit = await this.events.findOne({
      where: { id: visitId, congregationId },
      withDeleted,
    });
    if (!visit) throw new NotFoundException('Special event not found');
    if (!SPECIAL_MEETING_PARENTS.includes(visit.type ?? '')) {
      throw new BadRequestException(
        refusal(
          'SPECIAL_MEETING_PARENT',
          'A special meeting belongs to a branch representative visit.',
        ),
      );
    }
    return visit;
  }

  private async meeting(
    congregationId: string,
    id: string,
  ): Promise<SpecialEvent> {
    const m = await this.events.findOne({
      where: { id, congregationId, type: SPECIAL_MEETING_TYPE },
    });
    if (!m) throw new NotFoundException('Special meeting not found');
    return m;
  }

  /** Everything that must hold for the meeting as it would be saved. */
  private async assertShape(
    congregationId: string,
    visit: SpecialEvent,
    next: {
      id?: string;
      date: string;
      time: string | null;
      elsewhere: boolean;
      address: string | null;
      replacesKind: MeetingKind | null;
      translateTo: string | null;
      invitedCongregations: string[] | null;
    },
  ): Promise<void> {
    const first = visit.date;
    const last = visit.endDate ?? visit.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next.date)) {
      throw new BadRequestException(
        refusal('INVALID_FIELD', 'date must be YYYY-MM-DD.', {
          fields: [{ field: 'date', rules: ['format'] }],
        }),
      );
    }
    if (next.date < first || next.date > last) {
      throw new BadRequestException(
        refusal(
          'SPECIAL_MEETING_OUTSIDE_VISIT',
          'The meeting is held on one of the days of the visit.',
          { from: first, to: last },
        ),
      );
    }
    if (!next.time || !HM.test(next.time)) {
      throw new BadRequestException(
        refusal('EVENT_TIME_INVALID', 'The time is written as HH:mm'),
      );
    }
    if (next.elsewhere && !next.address?.trim()) {
      throw new BadRequestException(
        refusal(
          'SPECIAL_MEETING_ADDRESS',
          'A meeting held elsewhere needs its address.',
        ),
      );
    }
    if ((next.translateTo ?? '').length > 40) {
      throw new BadRequestException(
        refusal('INVALID_FIELD', 'translateTo is at most 40 characters.', {
          fields: [{ field: 'translateTo', rules: ['maxLength'] }],
        }),
      );
    }
    if (
      next.invitedCongregations &&
      (next.invitedCongregations.length > 10 ||
        next.invitedCongregations.some(
          (x) => typeof x !== 'string' || x.length > 80,
        ))
    ) {
      throw new BadRequestException(
        refusal(
          'INVALID_FIELD',
          'invitedCongregations: at most 10 names of 80 characters.',
          {
            fields: [{ field: 'invitedCongregations', rules: ['maxLength'] }],
          },
        ),
      );
    }
    // One special meeting a week: its duties and its attendance are kept by
    // the week and the kind, as the Memorial's are.
    const week = mondayOf(next.date);
    const others = await this.events.find({
      where: {
        congregationId,
        type: SPECIAL_MEETING_TYPE,
        ...(next.id ? { id: Not(next.id) } : {}),
      },
      select: { id: true, date: true },
    });
    if (others.some((o) => mondayOf(String(o.date)) === week)) {
      throw new ConflictException(
        refusal(
          'SPECIAL_MEETING_WEEK_TAKEN',
          'This week already has a special meeting.',
        ),
      );
    }
    // Standing in for a meeting the week does not hold makes no sense: the
    // week must hold it (not a convention week, not taken by the Memorial).
    if (next.replacesKind) {
      const m = this.events.manager;
      if (typeof m?.getRepository === 'function') {
        const ctx = await loadWeekRulesContext(
          m.getRepository(MeetingSettings),
          this.events,
          congregationId,
        );
        const rules = rulesFromContext(
          {
            ...ctx,
            specials: (ctx.specials ?? []).filter((s) => s.id !== next.id),
          },
          week,
        );
        if (!rules.meetings.some((x) => x.kind === next.replacesKind)) {
          throw new ConflictException(
            refusal(
              'SPECIAL_MEETING_NOTHING_TO_REPLACE',
              'That meeting is not held this week, so nothing is replaced.',
              { kind: next.replacesKind },
            ),
          );
        }
      }
    }
  }

  async create(
    congregationId: string,
    visitId: string,
    input: SpecialMeetingInput,
    actorUserId?: string,
    isAdmin = false,
  ): Promise<MemorialSheet> {
    const visit = await this.visit(congregationId, visitId);
    if (await this.ofVisit(congregationId, visitId)) {
      throw new ConflictException(
        refusal(
          'SPECIAL_MEETING_EXISTS',
          'This visit already has its special meeting.',
        ),
      );
    }
    const today = await this.clock.todayFor(congregationId);
    const next = {
      date: input.date ?? visit.date,
      time: input.time ?? null,
      elsewhere: input.elsewhere === true,
      address: input.elsewhere ? (input.address?.trim() ?? null) : null,
      replacesKind: input.replacesKind ?? null,
      translateTo: input.translateTo?.trim() || null,
      invitedCongregations: cleanList(input.invitedCongregations),
    };
    // Entered after it was held (to keep its attendance): history, so the
    // administrator only — as with removing an event that is over.
    if (next.date < today && !isAdmin) {
      throw new BadRequestException(
        refusal(
          'SPECIAL_MEETING_LATE',
          'The meeting is over; only an administrator can enter it afterwards',
        ),
      );
    }
    await this.assertShape(congregationId, visit, next);
    const lang = coerceLanguage(
      (
        await this.events.manager.findOne(Congregation, {
          where: { id: congregationId },
          select: { id: true, language: true },
        })
      )?.language,
    );
    const saved = await this.events.save(
      this.events.create({
        congregationId,
        type: SPECIAL_MEETING_TYPE,
        title: TITLE[lang],
        parentEventId: visit.id,
        date: next.date,
        endDate: null,
        time: next.time,
        elsewhere: next.elsewhere,
        address: next.address,
        replacesKind: next.replacesKind,
        translateTo: next.translateTo,
        invitedCongregations: next.invitedCongregations,
        cleaningAfter: input.cleaningAfter ?? !next.elsewhere,
        note: input.note?.trim() || null,
        memorialTheme: input.theme?.trim() || null,
        meetingMode: 'usual',
        replacesMeeting: false,
      }),
    );
    await this.auditLog.logCreate({
      tenantId: congregationId,
      entityType: 'special_event',
      entityId: saved.id,
      actorUserId,
      after: journalOf(saved),
    });
    // The first sheet, at once: whoever opens the meeting sees its order.
    // Entered after it was held, its programme is history already (frozen
    // past, no exception): the meeting is there for its attendance only.
    if (saved.date < today)
      return this.memorial.sheet(congregationId, saved.id);
    return this.memorial.prepare(congregationId, saved.id);
  }

  async update(
    congregationId: string,
    id: string,
    input: SpecialMeetingInput,
    actorUserId?: string,
  ): Promise<MemorialSheet> {
    const meeting = await this.meeting(congregationId, id);
    const visit = await this.visit(congregationId, meeting.parentEventId!);
    const today = await this.clock.todayFor(congregationId);
    const next = {
      id: meeting.id,
      date: input.date ?? meeting.date,
      time: input.time !== undefined ? input.time : meeting.time,
      elsewhere:
        input.elsewhere !== undefined ? input.elsewhere : meeting.elsewhere,
      address:
        input.address !== undefined
          ? input.address?.trim() || null
          : meeting.address,
      replacesKind:
        input.replacesKind !== undefined
          ? input.replacesKind
          : meeting.replacesKind,
      translateTo:
        input.translateTo !== undefined
          ? input.translateTo?.trim() || null
          : meeting.translateTo,
      invitedCongregations:
        input.invitedCongregations !== undefined
          ? cleanList(input.invitedCongregations)
          : meeting.invitedCongregations,
    };
    if (!next.elsewhere) next.address = null;
    // Held: its day, hour and whether it stood in for a meeting are history
    // — attendance was counted by them. The words can still be put right.
    const defining =
      next.date !== meeting.date ||
      (next.time ?? null) !== (meeting.time ?? null) ||
      (next.replacesKind ?? null) !== (meeting.replacesKind ?? null);
    if (meeting.date < today && defining) {
      throw new BadRequestException(
        refusal(
          'EVENT_PAST_LOCKED',
          'A meeting that is over keeps its day, hour and what it stood in for.',
        ),
      );
    }
    if (next.date !== meeting.date && next.date < today) {
      throw new BadRequestException(
        refusal(
          'EVENT_MOVED_INTO_PAST',
          'An event cannot be moved into the past',
        ),
      );
    }
    await this.assertShape(congregationId, visit, {
      ...next,
      time: next.time ?? null,
    });
    const before = journalOf(meeting);
    const fromWeek = mondayOf(meeting.date);
    Object.assign(meeting, next);
    if (input.cleaningAfter !== undefined)
      meeting.cleaningAfter = input.cleaningAfter;
    if (input.note !== undefined) meeting.note = input.note?.trim() || null;
    if (input.theme !== undefined)
      meeting.memorialTheme = input.theme?.trim() || null;
    const saved = await this.events.save(meeting);
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'special_event',
      entityId: saved.id,
      actorUserId,
      before,
      after: journalOf(saved),
      fields: Object.keys(before),
    });
    // Moved to another week: its places, and the brothers in them, go with
    // it — as the Memorial's do.
    const toWeek = mondayOf(saved.date);
    if (toWeek !== fromWeek)
      await this.moveDuties(congregationId, fromWeek, toWeek);
    // The interpreter's line follows the switch: added when the talk is now
    // interpreted, left alone otherwise (a filled line is not taken away by a
    // switch — the sheet says it, and it can be removed by hand).
    if (saved.translateTo && !before.translateTo && saved.date >= today) {
      await this.addInterpreterLine(congregationId, saved.id);
    }
    return this.memorial.sheet(congregationId, saved.id);
  }

  /**
   * Removing the meeting removes its sheet and its places with it; the visit
   * stays. A meeting already held is history — an administrator only, as
   * with any event.
   */
  async remove(
    congregationId: string,
    id: string,
    isAdmin: boolean,
    actorUserId?: string,
  ): Promise<void> {
    const meeting = await this.meeting(congregationId, id);
    const today = await this.clock.todayFor(congregationId);
    if (meeting.date < today && !isAdmin) {
      throw new BadRequestException(
        refusal(
          'EVENT_PAST_ADMIN_ONLY',
          'An event that is over is history; only an administrator can remove it',
        ),
      );
    }
    await this.events.softDelete({ id, congregationId });
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'special_event',
      entityId: id,
      action: 'DELETE',
      actorUserId,
      detail: { title: meeting.title, date: meeting.date },
    });
  }

  /**
   * Whether a removed meeting may come back — read only, so the journal can
   * ask it on every load (restore-dry-run): the visit must be there, and the
   * meeting must still fit it and its week.
   */
  async assertRestorable(congregationId: string, id: string): Promise<void> {
    const found = await this.events.findOne({
      where: { id, congregationId, type: SPECIAL_MEETING_TYPE },
      withDeleted: true,
    });
    if (!found) throw new NotFoundException('Special meeting not found');
    if (!found.deletedAt) return;
    const visit = await this.visit(congregationId, found.parentEventId!, true);
    if (visit.deletedAt) {
      throw new ConflictException(
        refusal(
          'SPECIAL_MEETING_VISIT_GONE',
          'The visit itself was removed; bring it back first.',
        ),
      );
    }
    await this.assertShape(congregationId, visit, {
      id: found.id,
      date: found.date,
      time: found.time,
      elsewhere: found.elsewhere,
      address: found.address,
      replacesKind: found.replacesKind,
      translateTo: found.translateTo,
      invitedCongregations: found.invitedCongregations,
    });
  }

  /** Put a removed meeting back (undo), its sheet and places as they were. */
  async restore(
    congregationId: string,
    id: string,
    actorUserId?: string,
  ): Promise<MemorialSheet> {
    await this.assertRestorable(congregationId, id);
    const found = (await this.events.findOne({
      where: { id, congregationId, type: SPECIAL_MEETING_TYPE },
      withDeleted: true,
    }))!;
    if (found.deletedAt) {
      await this.events.restore({ id, congregationId });
      await this.auditLog.logEvent({
        tenantId: congregationId,
        entityType: 'special_event',
        entityId: id,
        action: 'RESTORE',
        actorUserId,
        detail: { title: found.title, date: found.date },
      });
    }
    return this.memorial.sheet(congregationId, id);
  }

  private async addInterpreterLine(
    congregationId: string,
    specialEventId: string,
  ): Promise<void> {
    const lines = await this.items.find({
      where: { congregationId, specialEventId },
      order: { sortOrder: 'ASC' },
    });
    if (lines.some((l) => l.partKey === SPECIAL_PART.INTERPRETER)) return;
    const talk = lines.find((l) => l.partKey === SPECIAL_PART.TALK);
    const at = talk ? talk.sortOrder + 1 : lines.length;
    // Make room right after the talk.
    for (const l of lines.filter((x) => x.sortOrder >= at)) {
      await this.items.update(
        { id: l.id, congregationId },
        { sortOrder: l.sortOrder + 1 },
      );
    }
    const lang = coerceLanguage(
      (
        await this.events.manager.findOne(Congregation, {
          where: { id: congregationId },
          select: { id: true, language: true },
        })
      )?.language,
    );
    const tpl = SPECIAL_TEMPLATE.find(
      (l) => l.partKey === SPECIAL_PART.INTERPRETER,
    )!;
    await this.items.save(
      this.items.create({
        congregationId,
        specialEventId,
        section: 'programme',
        partKey: tpl.partKey,
        label: tpl.label[lang],
        sortOrder: at,
        durationMinutes: null,
      }),
    );
  }

  /** The week's places of the meeting move with it (as the Memorial's do). */
  private async moveDuties(
    congregationId: string,
    fromWeek: string,
    toWeek: string,
  ): Promise<void> {
    const there = await this.duties.find({
      where: {
        congregationId,
        weekStartDate: toWeek,
        eventType: EventType.SPECIAL,
      },
    });
    if (there.some((d) => d.publisherId)) return;
    if (there.length > 0) await this.duties.remove(there);
    await this.duties.update(
      {
        congregationId,
        weekStartDate: fromWeek,
        eventType: EventType.SPECIAL,
      },
      { weekStartDate: toWeek },
    );
  }

  /**
   * The visit's days changed (the events' service asks before saving): a
   * meeting that would fall outside them is said so, and the change refused
   * — the meeting is moved first, or removed. Never silently dropped.
   */
  async assertVisitDays(
    congregationId: string,
    visitId: string,
    from: string,
    to: string,
  ): Promise<void> {
    const m = await this.ofVisit(congregationId, visitId);
    if (!m) return;
    if (m.date < from || m.date > to) {
      throw new ConflictException(
        refusal(
          'SPECIAL_MEETING_OUTSIDE_VISIT',
          'The special meeting would fall outside the visit; move it first.',
          { date: m.date },
        ),
      );
    }
  }

  /** The visit went: its meeting goes with it; it came back: so does the meeting. */
  async followVisit(
    congregationId: string,
    visitId: string,
    removed: boolean,
    visitRemovedAt?: Date | null,
  ): Promise<void> {
    const rows = await this.events.find({
      where: {
        congregationId,
        parentEventId: visitId,
        type: SPECIAL_MEETING_TYPE,
        ...(removed ? {} : { deletedAt: Not(IsNull()) }),
      },
      withDeleted: !removed,
    });
    // Coming back, only what went with the visit: a meeting removed on its
    // own before that stays removed.
    const ids = rows
      .filter(
        (r) =>
          removed ||
          !visitRemovedAt ||
          (r.deletedAt && r.deletedAt.getTime() >= visitRemovedAt.getTime()),
      )
      .map((r) => r.id);
    if (ids.length === 0) return;
    if (removed) {
      await this.events.softDelete({ id: In(ids), congregationId });
      return;
    }
    // Coming back, a meeting whose week has meanwhile got another one stays
    // removed: one special meeting to a week (review of R-12).
    const back: string[] = [];
    for (const r of rows.filter((x) => ids.includes(x.id))) {
      const week = mondayOf(r.date);
      const others = await this.events.find({
        where: {
          congregationId,
          type: SPECIAL_MEETING_TYPE,
          date: Between(week, addDaysISO(week, 6)),
        },
      });
      if (!others.some((o) => o.id !== r.id)) back.push(r.id);
    }
    if (back.length) {
      await this.events.restore({ id: In(back), congregationId });
    }
  }
}

function cleanList(xs: string[] | null | undefined): string[] | null {
  if (!xs) return null;
  const out = [...new Set(xs.map((x) => String(x).trim()).filter(Boolean))];
  return out.length ? out : null;
}

function journalOf(e: SpecialEvent): Record<string, unknown> {
  return {
    date: e.date,
    time: e.time ?? null,
    elsewhere: e.elsewhere ?? false,
    address: e.address ?? null,
    replacesKind: e.replacesKind ?? null,
    translateTo: e.translateTo ?? null,
    invitedCongregations: e.invitedCongregations ?? null,
    cleaningAfter: e.cleaningAfter ?? true,
    note: e.note ?? null,
    theme: e.memorialTheme ?? null,
  };
}
