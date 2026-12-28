import { Injectable, Optional } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { JOURNAL_RESTORABLE } from './journal-restorable';
import { InjectRepository } from '@nestjs/typeorm';
import {
  ArrayContains,
  Between,
  FindOptionsWhere,
  In,
  IsNull,
  LessThan,
  Not,
  Raw,
  Repository,
} from 'typeorm';
import { PublisherMerge } from '../entities/publisher-merge.entity';
import { AuditLog } from '../entities/audit-log.entity';
import { Publisher } from '../entities/publisher.entity';
import { User } from '../entities/user.entity';
import { Assignment } from '../entities/assignment.entity';
import { CartLocation } from '../entities/cart-location.entity';
import { Duty } from '../entities/duty.entity';
import { CleaningAssignment } from '../entities/cleaning-assignment.entity';
import { FieldServiceMeeting } from '../entities/field-service-meeting.entity';
import { PublicTalk } from '../entities/public-talk.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { ExternalCongregation } from '../entities/external-congregation.entity';
import { VisitingSpeaker } from '../entities/visiting-speaker.entity';
import { ElderTask } from '../entities/elder-task.entity';
import { ReportSnapshot } from '../entities/report-snapshot.entity';
import { MeetingAttendance } from '../entities/meeting-attendance.entity';
import { isRevertable } from '../audit-revert/revertable';
import { WeekRulesService } from '../common/week-rules.service';
import { addDaysISO, type WeekRules } from '../common/week-rules';
import { aboutFor, kindOf } from './journal-about';

export interface JournalPerson {
  id: string;
  name: string | null;
}

/**
 * What a journal entry is ABOUT, beyond the values that changed: which meeting,
 * which date, which part. "Assigned to: Peter → Andrew" is only half an answer
 * without it — assigned to what?
 *
 * Resolved centrally from the entity id rather than threaded through the twenty
 * places that write entries, for the same reason the acting user travels in a
 * request context: one missed call site would silently record nothing, and
 * nothing is exactly what this is meant to stop.
 */
export interface JournalContext {
  /** ISO date — the week the item belongs to, or the meeting's own date. */
  date?: string;
  /** 'midweek' | 'weekend', where the item belongs to a meeting. */
  eventType?: string;
  /** A key the app already translates: part key, duty type, cleaning slot. */
  kind?: string;
  /** Free text that is already human: a part title, a label, an address. */
  title?: string;
  /**
   * The meeting's own day (28 December 2026): `date` is the Monday its week
   * is kept under, and «the week of 5 January» is not when anybody came.
   */
  day?: string;
  /** «2026-11»: a report's or a service period's month (28 December 2026). */
  month?: string;
}

export interface JournalEntry {
  id: string;
  occurredAt: string;
  action: string;
  /**
   * 'user', 'system' or 'computed' — see the source column on the entity.
   */
  source: string;
  entityType: string;
  entityId: string;
  actor: JournalPerson | null;
  subject: JournalPerson | null;
  changedFields: string[];
  /**
   * Values as they were before the change. Present for edits recorded through
   * logUpdate; null for events that have no previous state. Without this the
   * journal can only say what a field became, never what it was — so
   * "replaced Peter with Andrew" was unsayable.
   */
  before: Record<string, unknown> | null;
  /** Free-form facts for events that have no before/after. */
  detail: Record<string, unknown> | null;
  /** True when the values were cleared at the subject's request. */
  redacted: boolean;
  /**
   * Whether this entry can be put back — an edit by the revertable registry;
   * a deletion (3 December 2026) when it is the last entry of its row and the
   * row is still kept. Whether the restore's own rules let it is asked when
   * the sheet opens (audit-revert preview).
   */
  canRevert: boolean;
  /** A deletion since taken back: when. Null otherwise. */
  restoredAt: string | null;
  /**
   * A deletion that is the last word on a kept row, but whose restore says
   * no (a task raised again, the week taken since): why, as the restore
   * would answer — so the entry says it instead of offering a button that
   * would (3 December 2026).
   */
  restoreRefusal?: RestoreRefusal;
  /** Which item this entry concerns; null when it cannot be resolved. */
  context: JournalContext | null;
}

export interface JournalPage {
  items: JournalEntry[];
  nextCursor: string | null;
  /**
   * Every id mentioned anywhere on this page that could be resolved, mapped to
   * a readable name. Values inside before/after are bare ids — a publisher id
   * says nothing to a reader — and resolving them here keeps the entry itself
   * unmangled while letting the screen show names.
   */
  names: Record<string, string>;
}

/** Why a deletion cannot come back: a reason, and the restore's refusal. */
export interface RestoreRefusal {
  reason: string;
  refusal?: { status: number; body: unknown };
}

/**
 * Asks each kind's own restore, in a dry run, whether these deletions could
 * come back. Lent by the audit-revert module (which knows the restores) so
 * this module, imported by everyone, need not import them all.
 */
export type RestoreCheck = (
  tenantId: string,
  user: AuthenticatedUser,
  logs: { id: string; entityType: string; entityId: string }[],
) => Promise<Map<string, RestoreRefusal>>;

export interface JournalFilters {
  limit?: number;
  /** The cursor of the page before; entries strictly older than it. */
  before?: string;
  entityType?: string;
  actorUserId?: string;
  /** Everything ABOUT this person: his card, his account, his places. */
  personId?: string;
  /** What this person did himself; his card's id or his account's. */
  doneBy?: string;
  action?: string;
  from?: string;
  to?: string;
  /** Only deletions «Вернуть» can still bring back. */
  restorable?: string | boolean;
}

/**
 * Reading the journal, for administrators.
 *
 * Deliberately separate from the activity feed. That feed answers a narrower
 * question for elders — who changed a publisher's status, who submitted which
 * report — and its shape says so: it carries reportMonth and oldStatus fields
 * and a sentence built on the server. The journal has to carry assignments,
 * duties, cleaning, settings, views, downloads and refusals, and it will carry
 * more later; bending the feed to that would leave neither doing its job well.
 *
 * The sentence is NOT built here. The app speaks three languages, and a
 * journal that only speaks Russian would be the one screen that does. What
 * goes over the wire is what happened; how to say it belongs where the
 * translations live.
 */
@Injectable()
export class JournalService {
  constructor(
    @InjectRepository(AuditLog)
    private readonly auditRepo: Repository<AuditLog>,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
    @InjectRepository(Assignment)
    private readonly assignmentsRepo: Repository<Assignment>,
    @InjectRepository(Duty)
    private readonly dutiesRepo: Repository<Duty>,
    @InjectRepository(CleaningAssignment)
    private readonly cleaningRepo: Repository<CleaningAssignment>,
    @InjectRepository(FieldServiceMeeting)
    private readonly fieldServiceRepo: Repository<FieldServiceMeeting>,
    @InjectRepository(PublicTalk)
    private readonly publicTalksRepo: Repository<PublicTalk>,
    @InjectRepository(ServiceGroup)
    private readonly serviceGroupsRepo: Repository<ServiceGroup>,
    @InjectRepository(ExternalCongregation)
    private readonly externalCongregationsRepo: Repository<ExternalCongregation>,
    @InjectRepository(VisitingSpeaker)
    private readonly visitingSpeakersRepo: Repository<VisitingSpeaker>,
    @InjectRepository(ElderTask)
    private readonly tasksRepo: Repository<ElderTask>,
    @InjectRepository(ReportSnapshot)
    private readonly snapshotsRepo: Repository<ReportSnapshot>,
    // «Посещаемость: 96 → 98» said nothing about WHICH meeting (31 October
    // 2026); the row knows its day and kind.
    @Optional()
    @InjectRepository(MeetingAttendance)
    private readonly attendanceRepo?: Repository<MeetingAttendance>,
    @Optional() private readonly weekRules?: WeekRulesService,
  ) {}

  private restoreCheck?: RestoreCheck;

  /** Set once by AuditRevertService when the application starts. */
  useRestoreCheck(check: RestoreCheck): void {
    this.restoreCheck = check;
  }

  async find(
    tenantId: string,
    filters: JournalFilters,
    user?: AuthenticatedUser,
  ): Promise<JournalPage> {
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);

    const where: FindOptionsWhere<AuditLog> = { congregationId: tenantId };
    // One section, or several written with commas (13 November 2026): the
    // territory section keeps its facts under six names, and «Участки» in
    // the journal means all of them.
    const types = (filters.entityType ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 12);
    // Reports of the first weeks were written under another name.
    if (types.includes('service_report')) types.push('servicereport');
    if (types.length === 1) where.entityType = types[0];
    else if (types.length > 1) where.entityType = In(types);
    if (filters.actorUserId) where.actorUserId = filters.actorUserId;
    if (filters.action) where.action = filters.action;
    const wantRestorable =
      filters.restorable === true ||
      filters.restorable === '1' ||
      filters.restorable === 'true';
    // Only what this page can show (review, 3 December 2026): no deletions
    // for a page of views or edits, and only the sections asked for.
    const deletions =
      !filters.action || filters.action === 'DELETE'
        ? await this.deletionStates(tenantId, types)
        : {
            restorable: new Set<string>(),
            restoredAt: new Map(),
            about: new Map(),
          };
    const refusals = new Map<string, RestoreRefusal>();
    // The filter must not list what would say no: every candidate is asked
    // (they are few — about fifty deletions in 4½ months, most not kept).
    if (wantRestorable && user) {
      await this.askRestores(tenantId, user, deletions, refusals, null);
    }
    if (wantRestorable) {
      const ids = [...deletions.restorable];
      // None at all: an id no row has, so the page is honestly empty.
      where.id = In(
        ids.length ? ids : ['00000000-0000-0000-0000-000000000000'],
      );
    }

    // A cursor and a date range both narrow createdAt, so they have to be
    // combined rather than each overwriting the other.
    const upper = filters.to ? new Date(filters.to) : null;
    const cursor = CURSOR.exec(filters.before ?? '');
    if (cursor) {
      // To the microsecond and then by the row itself: one saving writes
      // several rows in one moment, and cut to milliseconds those left on
      // the far side of a page never came (review, 28 December 2026).
      where.createdAt = Raw(
        (at) =>
          (cursor[2]
            ? `(${at}, ${at.replace(/created_?at/i, 'id')}) < (:cursorAt::timestamptz, :cursorId::uuid)`
            : `${at} < :cursorAt::timestamptz`) +
          (filters.from ? ` AND ${at} >= :cursorFrom::timestamptz` : ''),
        {
          cursorAt: cursor[1],
          ...(cursor[2] ? { cursorId: cursor[2] } : {}),
          ...(filters.from ? { cursorFrom: filters.from } : {}),
        },
      );
    } else if (filters.from && upper) {
      where.createdAt = Between(new Date(filters.from), upper);
    } else if (filters.from) {
      where.createdAt = Between(
        new Date(filters.from),
        new Date(8640000000000000),
      );
    } else if (upper) {
      where.createdAt = LessThan(upper);
    }

    // Everything ABOUT this person. He is written under two ids — places in
    // the programme under his card, his sign-in under his account — so asking
    // for one of them showed half of his history (R-03, 28 December 2026).
    // What he did himself is another question (`doneBy`): an administrator's
    // own history would drown in what he did for others.
    if (filters.doneBy) {
      const ids = await this.idsOfPerson(tenantId, filters.doneBy);
      where.actorUserId = In(
        filters.actorUserId
          ? ids.filter((id) => id === filters.actorUserId)
          : ids,
      );
      // Not what the app worked out from what he entered.
      where.source = 'user';
      if (!where.id) {
        const lone = await this.auditRepo.find({
          where: {
            congregationId: tenantId,
            entityType: 'publisher',
            action: 'UPDATE',
            source: 'user',
            actorUserId: In(ids),
            changedFields: ArrayContains(['status']),
          },
        });
        const worked = await this.computedStatuses(tenantId, lone);
        if (worked.size) where.id = Not(In([...worked.keys()]));
      }
    }
    const conditions: FindOptionsWhere<AuditLog>[] = [];
    if (filters.personId) {
      const ids = await this.idsOfPerson(tenantId, filters.personId);
      conditions.push(
        { ...where, subjectId: In(ids) },
        { ...where, entityId: In(ids) },
      );
      // …and where he stands only among the values: taken off a part, put on
      // it as the assistant. `where.id` already narrows the restorable ones.
      const within = await this.entriesNaming(where, ids);
      if (within.length) conditions.push({ ...where, id: In(within) });
    } else conditions.push(where);

    const rows = await this.auditRepo.find({
      where: conditions,
      order: { createdAt: 'DESC', id: 'DESC' },
      // One extra tells us whether another page exists without a count query.
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    if (!wantRestorable && user) {
      const onPage = new Set(
        page.filter((r) => r.action === 'DELETE').map((r) => r.id),
      );
      await this.askRestores(tenantId, user, deletions, refusals, onPage);
    }
    const nextCursor =
      rows.length > limit ? await this.cursorOf(page[page.length - 1]) : null;

    const about = await aboutFor(this.auditRepo.manager, tenantId, page);
    const names = await this.namesFor(
      tenantId,
      page,
      [...about.values()].map((a) => a.personId),
    );
    const contexts = await this.contextsFor(tenantId, page);
    const contextOf = await this.withDays(
      tenantId,
      page.map((row) => ({
        id: row.id,
        context:
          contexts.get(row.id) ??
          (row.redactedAt === null ? about.get(row.id)?.context : null) ??
          null,
      })),
    );
    const computed = await this.computedStatuses(tenantId, page);
    // Emptied at the person's own request: he is not named again from here.
    const whom = (row: AuditLog) =>
      row.subjectId ??
      (row.redactedAt === null ? (about.get(row.id)?.personId ?? null) : null);

    return {
      items: page.map((row) => ({
        id: row.id,
        occurredAt: row.createdAt.toISOString(),
        action: row.action,
        source: computed.has(row.id) ? 'computed' : row.source,
        entityType: kindOf(row.entityType),
        entityId: row.entityId,
        actor:
          row.actorUserId && computed.get(row.id)?.causeKnown !== false
            ? { id: row.actorUserId, name: names.get(row.actorUserId) ?? null }
            : null,
        subject: whom(row)
          ? { id: whom(row)!, name: names.get(whom(row)!) ?? null }
          : null,
        changedFields: row.changedFields ?? [],
        before: parseDetail(row.beforeJson),
        detail: parseDetail(row.afterJson),
        redacted: row.redactedAt !== null,
        // Whether «вернуть как было» would work on this entry, decided here
        // rather than guessed at by the app. Offering a button that turns out
        // to say no is the thing we have spent a fortnight removing.
        canRevert:
          row.action === 'DELETE'
            ? deletions.restorable.has(row.id)
            : isRevertable(
                row.action,
                row.entityType,
                row.redactedAt !== null,
                row.changedFields ?? [],
                row.source,
              ),
        restoredAt:
          row.action === 'DELETE'
            ? (deletions.restoredAt.get(row.id) ?? null)
            : null,
        ...(refusals.has(row.id)
          ? { restoreRefusal: refusals.get(row.id) }
          : {}),
        context: contextOf.get(row.id) ?? null,
      })),
      nextCursor,
      names: Object.fromEntries(names),
    };
  }

  /**
   * The day each named meeting is held, by the week's own rules — moved by a
   * visit, a Memorial or by hand. One answer for the page. A meeting the
   * week does not hold has no day: the entry then says its week.
   */
  private async withDays(
    tenantId: string,
    rows: { id: string; context: JournalContext | null }[],
  ): Promise<Map<string, JournalContext>> {
    const out = new Map<string, JournalContext>();
    const weeks = new Set<string>();
    const monday = (c: JournalContext) =>
      !!c.date &&
      !!c.eventType &&
      MEETINGS.has(c.eventType) &&
      new Date(`${c.date.slice(0, 10)}T00:00:00Z`).getUTCDay() === 1;
    for (const { id, context } of rows) {
      if (!context) continue;
      out.set(id, context);
      if (monday(context)) weeks.add(context.date!.slice(0, 10));
    }
    if (weeks.size === 0 || !this.weekRules) return out;
    const rules = await this.weekRules.forWeeks(tenantId, [...weeks]);
    for (const [id, c] of out) {
      if (!monday(c)) continue;
      const week = rules.get(c.date!.slice(0, 10));
      const day = week && heldDayOf(week, c.eventType!);
      if (day) out.set(id, { ...c, day });
    }
    return out;
  }

  /**
   * Whoever has changed anything, for «Кто менял»: names only, those who did
   * most first. Not what the app did by itself.
   */
  async authors(tenantId: string): Promise<JournalPerson[]> {
    const rows = await this.auditRepo
      .createQueryBuilder('a')
      .select('a.actorUserId', 'id')
      .addSelect('count(*)', 'n')
      .where('a.congregationId = :tenantId', { tenantId })
      .andWhere('a.actorUserId IS NOT NULL')
      .andWhere(`a.source = 'user'`)
      .groupBy('a.actorUserId')
      .orderBy('n', 'DESC')
      .getRawMany<{ id: string }>();
    const names = await this.namesFor(
      tenantId,
      [],
      rows.map((r) => r.id),
    );
    // An account since deleted has no name to choose it by.
    return rows
      .map((r) => ({ id: r.id, name: names.get(r.id) ?? null }))
      .filter((p) => p.name);
  }

  /**
   * Whose history can be asked for: every card, those who left among them,
   * and the accounts that have none.
   */
  async people(
    tenantId: string,
  ): Promise<{ id: string; name: string; left: boolean }[]> {
    const [cards, accounts] = await Promise.all([
      this.publishersRepo.find({
        where: { congregationId: tenantId },
        withDeleted: true,
      }),
      this.usersRepo.find({ where: { congregationId: tenantId } }),
    ]);
    const behindCards = new Set(cards.map((p) => p.userId));
    return [
      ...cards.map((p) => ({
        id: p.id,
        name: [p.lastName, p.firstName].filter(Boolean).join(' ').trim(),
        left: !!(p.removedAt ?? p.deletedAt),
      })),
      ...accounts
        .filter((u) => !behindCards.has(u.id))
        .map((u) => ({
          id: u.id,
          name: u.loginName ?? u.email ?? '',
          left: false,
        })),
    ]
      .filter((p) => p.name)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Where the next page begins: the row's own moment, uncut, and its id. */
  private async cursorOf(row: AuditLog): Promise<string> {
    const manager = this.auditRepo.manager;
    if (typeof manager?.query !== 'function')
      return row.createdAt.toISOString();
    const [found] = (await manager.query(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
         FROM audit_logs WHERE id = $1`,
      [row.id],
    )) as { at: string }[];
    return `${found?.at ?? row.createdAt.toISOString()}_${row.id}`;
  }

  /** A person's card, account and the duplicates his card took in. */
  private async idsOfPerson(tenantId: string, id: string): Promise<string[]> {
    const manager = this.publishersRepo.manager;
    if (typeof manager?.query !== 'function') return [id];
    const cards = async (some: string[]) =>
      (await manager.query(
        `SELECT id, user_id AS "userId" FROM publishers
          WHERE congregation_id = $1 AND (id = ANY($2::uuid[]) OR user_id = ANY($2::uuid[]))`,
        [tenantId, some],
      )) as { id: string; userId: string | null }[];
    const ids = new Set<string>([id]);
    const add = (rows: { id: string; userId: string | null }[]) => {
      for (const r of rows) {
        ids.add(r.id);
        if (r.userId) ids.add(r.userId);
      }
    };
    add(await cards([id]));
    const merges = [
      ...(
        await manager.getRepository(PublisherMerge).find({
          where: { congregationId: tenantId, undoneAt: IsNull() },
        })
      ).map((m) => ({ ...m, closed: closedAccount(m.payload) })),
      // Thirty days on the record of a merge is gone; the journal keeps who
      // it was (R-03, step 2).
      ...(
        await this.auditRepo.find({
          where: {
            congregationId: tenantId,
            entityType: 'publisher',
            changedFields: ArrayContains([MERGE_FINAL]),
            redactedAt: IsNull(),
          },
        })
      ).flatMap((r) => {
        const d = parseDetail(r.afterJson);
        return typeof d?.mergedId === 'string'
          ? [
              {
                keptId: r.entityId,
                mergedId: d.mergedId,
                closed:
                  typeof d.closedUserId === 'string' ? d.closedUserId : null,
              },
            ]
          : [];
      }),
    ];
    // Asked by the duplicate, the kept card answers; and a card that took in
    // two answers for both. A few rows, so walked until nothing is added.
    for (let grown = true; grown; ) {
      const size = ids.size;
      for (const m of merges) {
        const { closed } = m;
        if ([m.keptId, m.mergedId, closed].some((x) => x && ids.has(x))) {
          ids.add(m.keptId).add(m.mergedId);
          if (closed) ids.add(closed);
        }
      }
      add(await cards([...ids]));
      grown = ids.size > size;
    }
    return [...ids];
  }

  /**
   * Entries that name one of these ids among their values. The values are
   * kept encrypted, so they are opened here rather than searched by the
   * database: only entries that changed or removed a person's place, about a
   * thousand a year.
   */
  private async entriesNaming(
    where: FindOptionsWhere<AuditLog>,
    ids: string[],
  ): Promise<string[]> {
    if (typeof this.auditRepo.createQueryBuilder !== 'function') return [];
    const rows = await this.auditRepo
      .createQueryBuilder('a')
      .select(['a.id', 'a.beforeJson', 'a.afterJson'])
      // The page's own bounds: nothing is opened that it could not show.
      .where(where)
      .andWhere('a.redactedAt IS NULL')
      .andWhere(
        `(a.action = 'DELETE' OR EXISTS (
           SELECT 1 FROM unnest(a.changedFields) f WHERE f ~ 'Ids?$'))`,
      )
      .getMany();
    return rows
      .filter((r) =>
        ids.some(
          (id) => r.beforeJson?.includes(id) || r.afterJson?.includes(id),
        ),
      )
      .map((r) => r.id);
  }

  /**
   * A status the app worked out from the reports, written until 28 December
   * 2026 under whoever entered the report — it read as if he had made
   * somebody irregular. Told by the journal itself: a status set by hand
   * wrote its mark (`statusManuallyOverridden`), and while the mark stood
   * nothing was worked out. Since the standing comes from the reports only
   * (1 November 2026) nobody can set one at all.
   *
   * Where a mark may have left with the journal's year, nothing is claimed:
   * the entry stays as it was written.
   */
  private async computedStatuses(
    tenantId: string,
    rows: AuditLog[],
  ): Promise<Map<string, { causeKnown: boolean }>> {
    const out = new Map<string, { causeKnown: boolean }>();
    const lone = rows.filter(isLoneStatus);
    if (
      lone.length === 0 ||
      typeof this.auditRepo.createQueryBuilder !== 'function'
    ) {
      return out;
    }
    const cards = [...new Set(lone.map((r) => r.entityId))];
    const marks = await this.auditRepo
      .createQueryBuilder('a')
      .where('a.congregationId = :tenantId', { tenantId })
      .andWhere(`a.entityType = 'publisher'`)
      .andWhere('a.entityId IN (:...cards)', { cards })
      .andWhere(`'statusManuallyOverridden' = ANY(a.changedFields)`)
      .orderBy('a.createdAt', 'DESC')
      .getMany();
    const marksMayBeGone = Date.now() - YEAR_MS > JOURNAL_BEGAN;
    for (const r of lone) {
      const at = r.createdAt.getTime();
      if (at < BY_HAND_ENDED) {
        const last = marks.find(
          (m) => m.entityId === r.entityId && m.createdAt < r.createdAt,
        );
        if (!last && marksMayBeGone) continue;
        if (parseDetail(last?.afterJson ?? null)?.statusManuallyOverridden) {
          continue;
        }
      }
      // Until 3 August the card's own account was written as the actor, for
      // the nightly job's changes too: he may have done nothing at all.
      out.set(r.id, { causeKnown: at >= ACTOR_NAMED_RIGHT });
    }
    return out;
  }

  /**
   * The deletions of the kinds «Вернуть» brings back (JOURNAL_RESTORABLE):
   * which can still be brought back — the last entry of its row, the row
   * still kept — and which were taken back since, and when. A few queries
   * for the whole journal: deletions are rare (about fifty in 4½ months).
   */
  private async deletionStates(
    tenantId: string,
    sections: string[] = [],
  ): Promise<{
    restorable: Set<string>;
    restoredAt: Map<string, string>;
    /** What each restorable deletion is about. */
    about: Map<string, { entityType: string; entityId: string }>;
  }> {
    const about = new Map<string, { entityType: string; entityId: string }>();
    const restorable = new Set<string>();
    const restoredAt = new Map<string, string>();
    const manager = this.auditRepo.manager;
    if (typeof manager?.query !== 'function')
      return { restorable, restoredAt, about };
    const types = Object.keys(JOURNAL_RESTORABLE).filter(
      (t) => sections.length === 0 || sections.includes(t),
    );
    if (types.length === 0) return { restorable, restoredAt, about };
    const rows = (await manager.query(
      `WITH d AS (
         SELECT id, entity_type, entity_id, created_at FROM audit_logs
          WHERE congregation_id = $1 AND action = 'DELETE'
            AND entity_type = ANY($2::text[])
            -- What followed by itself comes back with its cause (R-05).
            AND source <> 'computed'
       ), last AS (
         SELECT DISTINCT ON (l.entity_type, l.entity_id)
                l.entity_type, l.entity_id, l.id, l.action, l.created_at
           FROM audit_logs l
          WHERE l.congregation_id = $1 AND l.entity_type = ANY($2::text[])
            AND l.action IN ('CREATE', 'UPDATE', 'DELETE', 'RESTORE')
            AND (l.entity_type, l.entity_id) IN (SELECT entity_type, entity_id FROM d)
          ORDER BY l.entity_type, l.entity_id, l.created_at DESC, l.id DESC
       )
       SELECT d.id, d.entity_type AS type, d.entity_id AS "entityId",
              last.id AS "lastId", last.action AS "lastAction",
              last.created_at AS "lastAt",
              (SELECT min(r.created_at) FROM audit_logs r
                WHERE r.congregation_id = $1 AND r.entity_type = d.entity_type
                  AND r.entity_id = d.entity_id AND r.action = 'RESTORE'
                  AND r.created_at > d.created_at) AS "restoredAt"
         FROM d JOIN last USING (entity_type, entity_id)`,
      [tenantId, types],
    )) as {
      id: string;
      type: string;
      entityId: string;
      lastId: string;
      lastAction: string;
      restoredAt: Date | null;
    }[];
    const candidates = new Map<string, { log: string; entityId: string }[]>();
    for (const r of rows) {
      if (r.restoredAt)
        restoredAt.set(r.id, new Date(r.restoredAt).toISOString());
      if (r.lastId !== r.id) continue;
      const list = candidates.get(r.type) ?? [];
      list.push({ log: r.id, entityId: r.entityId });
      candidates.set(r.type, list);
    }
    for (const [type, list] of candidates) {
      const table = JOURNAL_RESTORABLE[type];
      const kept = (await manager.query(
        `SELECT id FROM "${table}"
          WHERE congregation_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NOT NULL`,
        [tenantId, list.map((c) => c.entityId)],
      )) as { id: string }[];
      const keptIds = new Set(kept.map((k) => k.id));
      for (const c of list) {
        if (!keptIds.has(c.entityId)) continue;
        restorable.add(c.log);
        about.set(c.log, { entityType: type, entityId: c.entityId });
      }
    }
    return { restorable, restoredAt, about };
  }

  /**
   * The restores' own word on the restorable deletions — all of them, or
   * only `only`. A refused one leaves `restorable` and says why.
   */
  private async askRestores(
    tenantId: string,
    user: AuthenticatedUser,
    deletions: {
      restorable: Set<string>;
      about: Map<string, { entityType: string; entityId: string }>;
    },
    refusals: Map<string, RestoreRefusal>,
    only: Set<string> | null,
  ): Promise<void> {
    if (!this.restoreCheck) return;
    const logs = [...deletions.restorable]
      .filter((id) => !only || only.has(id))
      .map((id) => ({ id, ...deletions.about.get(id)! }));
    if (logs.length === 0) return;
    const said = await this.restoreCheck(tenantId, user, logs);
    for (const [id, why] of said) {
      deletions.restorable.delete(id);
      refusals.set(id, why);
    }
  }

  /**
   * "Which one" for every entry on the page, in one query per entity type
   * rather than one per row. Entries whose item has since been deleted simply
   * get no context — their DELETE entry already carries the identifying facts
   * in its detail, so nothing is lost.
   *
   * Every lookup is scoped by congregation, like everything else here.
   */
  private async contextsFor(
    tenantId: string,
    rows: AuditLog[],
  ): Promise<Map<string, JournalContext>> {
    const byType = new Map<string, Set<string>>();
    for (const row of rows) {
      const set = byType.get(row.entityType) ?? new Set<string>();
      set.add(row.entityId);
      byType.set(row.entityType, set);
    }
    const out = new Map<string, JournalContext>();
    const idsOf = (t: string) => [...(byType.get(t) ?? [])];

    // A sheet that went to the branch by its period: «2025» for the year
    // 2025/26, «2026-08» for August. The figures are in the entry itself.
    const sheetIds = [...idsOf('annual_report'), ...idsOf('monthly_report')];
    const sheets = sheetIds.length
      ? await this.snapshotsRepo.find({
          where: { congregationId: tenantId, id: In(sheetIds) },
          select: { id: true, kind: true, period: true },
        })
      : [];

    const [assignments, duties, cleaning, fieldService, tasks] =
      await Promise.all([
        idsOf('assignment').length
          ? this.assignmentsRepo.find({
              where: { congregationId: tenantId, id: In(idsOf('assignment')) },
            })
          : Promise.resolve([]),
        idsOf('duty').length
          ? this.dutiesRepo.find({
              where: { congregationId: tenantId, id: In(idsOf('duty')) },
            })
          : Promise.resolve([]),
        idsOf('cleaning').length
          ? this.cleaningRepo.find({
              where: { congregationId: tenantId, id: In(idsOf('cleaning')) },
            })
          : Promise.resolve([]),
        idsOf('field_service_meeting').length
          ? this.fieldServiceRepo.find({
              where: {
                congregationId: tenantId,
                id: In(idsOf('field_service_meeting')),
              },
            })
          : Promise.resolve([]),
        // A task by its deadline and — if the app raised it — by its kind.
        // Never by its title: the journal is read by every administrator and
        // the words of a task stay with the body (see TasksService.note).
        idsOf('elder_task').length
          ? this.tasksRepo.find({
              where: {
                congregationId: tenantId,
                id: In(idsOf('elder_task')),
              },
              select: { id: true, dueDate: true, kind: true },
            })
          : Promise.resolve([]),
      ]);

    const perEntity = new Map<string, JournalContext>();
    for (const a of assignments) {
      perEntity.set(a.id, {
        date: a.weekStartDate,
        eventType: a.eventType,
        kind: a.partKey,
        title: a.partTitle ?? undefined,
      });
    }
    for (const d of duties) {
      perEntity.set(d.id, {
        date: d.weekStartDate,
        eventType: d.eventType,
        kind: d.dutyType,
        title: d.customLabel ?? undefined,
      });
    }
    for (const c of cleaning) {
      perEntity.set(c.id, { date: c.weekStartDate, kind: c.slotType });
    }
    for (const m of fieldService) {
      perEntity.set(m.id, {
        date: m.weekStartDate,
        day: addDaysISO(
          String(m.weekStartDate).slice(0, 10),
          Number(m.dayOfWeek) - 1,
        ),
        title: m.address ?? undefined,
      });
    }

    for (const sheet of sheets) {
      perEntity.set(sheet.id, { kind: sheet.kind, title: sheet.period });
    }

    const attendanceIds = idsOf('meeting_attendance');
    if (attendanceIds.length && this.attendanceRepo) {
      const figures = await this.attendanceRepo.find({
        where: { congregationId: tenantId, id: In(attendanceIds) },
        select: { id: true, date: true, eventType: true },
      });
      for (const f of figures) {
        perEntity.set(f.id, {
          date: String(f.date).slice(0, 10),
          eventType: f.eventType,
        });
      }
    }

    for (const t of tasks) {
      perEntity.set(t.id, {
        date: t.dueDate ?? undefined,
        kind: t.kind ?? undefined,
      });
    }

    for (const row of rows) {
      const ctx =
        perEntity.get(row.entityId) ?? cartContext(row) ?? moveContext(row);
      if (ctx) out.set(row.id, ctx);
    }
    return out;
  }

  /**
   * Names for everyone mentioned on the page, in two queries rather than two
   * per row. Ids may be users or publishers depending on what was recorded,
   * so both are looked up and merged.
   */
  private async namesFor(
    tenantId: string,
    rows: AuditLog[],
    also: (string | null | undefined)[] = [],
  ): Promise<Map<string, string>> {
    const ids = new Set<string>(also.filter((x): x is string => !!x));
    for (const row of rows) {
      if (row.actorUserId) ids.add(row.actorUserId);
      if (row.subjectId) ids.add(row.subjectId);
      // Ids also hide INSIDE the recorded values: a swapped microphone reads
      // as publisherId "old-uuid" → "new-uuid", and neither means anything to
      // a reader. Collect them too so both sides of a change can be named.
      collectIds(row.beforeJson, ids);
      collectIds(row.afterJson, ids);
    }
    if (ids.size === 0) return new Map();

    const wanted = [...ids];
    // An id here may be a user account or a publisher card, depending on what
    // was recorded, and a user account carries no name of its own — the name
    // lives on the publisher linked to it. So both are looked up: by publisher
    // id, and by the user id a publisher belongs to.
    // A talk id sits in the recorded values just like a person's does, and a
    // bare uuid says nothing to a reader. Public talks are shared across
    // congregations, so this one is not tenant-scoped.
    const talks = await this.publicTalksRepo.find({
      where: { id: In(wanted) },
    });

    // Service groups hide in the values just as people do: a field-service
    // meeting now records which group it belongs to, and the journal was
    // printing the bare uuid — «пусто → 4bc48ac6-…», which tells a reader
    // nothing at all. One more lookup in the same place, so every screen that
    // reads this dictionary gains the name at once.
    // A visiting speaker and the congregation he comes from hide there too:
    // the Android pass of 28 September found «Собрание: 3f0c…» under a
    // public talk given by a guest.
    const [byId, byUserId, users, groups, congregations, speakers] =
      await Promise.all([
        this.publishersRepo.find({
          where: { congregationId: tenantId, id: In(wanted) },
          // Whoever moved away is still who it was about.
          withDeleted: true,
        }),
        this.publishersRepo.find({
          where: { congregationId: tenantId, userId: In(wanted) },
          withDeleted: true,
        }),
        this.usersRepo.find({
          where: { congregationId: tenantId, id: In(wanted) },
        }),
        this.serviceGroupsRepo.find({
          where: { congregationId: tenantId, id: In(wanted) },
        }),
        this.externalCongregationsRepo.find({
          where: { congregationId: tenantId, id: In(wanted) },
          withDeleted: true,
        }),
        this.visitingSpeakersRepo.find({
          where: { congregationId: tenantId, id: In(wanted) },
          withDeleted: true,
        }),
      ]);

    const names = new Map<string, string>();
    // A stand's place in the overseer's timetable (R-05).
    const manager = this.auditRepo.manager;
    if (typeof manager?.getRepository === 'function') {
      const places = await manager.getRepository(CartLocation).find({
        where: { congregationId: tenantId, id: In(wanted) },
        withDeleted: true,
      });
      for (const p of places) names.set(p.id, p.name);
    }
    for (const g of groups) names.set(g.id, g.name);
    for (const c of congregations) {
      names.set(
        c.id,
        c.city && !c.name.includes(c.city) ? `${c.name} (${c.city})` : c.name,
      );
    }
    for (const v of speakers) {
      const name = [v.lastName, v.firstName].filter(Boolean).join(' ').trim();
      if (name) names.set(v.id, name);
    }
    for (const t of talks) names.set(t.id, `№${t.number}. ${t.title}`);
    const fullName = (p: Publisher) =>
      [p.lastName, p.firstName].filter(Boolean).join(' ').trim();

    // Weakest first, so the card's real name overwrites it below. A login name
    // reads better than an address and, unlike one, every account has it —
    // without this an account with no address signed the journal as a bare id.
    for (const u of users) {
      const fallback = u.loginName ?? u.email;
      if (fallback) names.set(u.id, fallback);
    }
    for (const p of byUserId) {
      const name = fullName(p);
      if (name && p.userId) names.set(p.userId, name);
    }
    for (const p of byId) {
      const name = fullName(p);
      if (name) names.set(p.id, name);
    }
    return names;
  }
}

/** A page's cursor: a moment, and the row that stood last on it. */
export const CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2}))(?:_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/;

/** The day a meeting is held, or nothing when its week does not hold it. */
function heldDayOf(week: WeekRules, eventType: string): string | undefined {
  if (eventType === 'memorial') return week.memorial?.date;
  if (eventType === 'special') return week.special?.date;
  return week.meetings.find((m) => m.kind === eventType)?.date;
}

/** Meetings kept under their week's Monday. */
const MEETINGS: ReadonlySet<string> = new Set([
  'midweek',
  'weekend',
  'memorial',
  'special',
]);
/** The journal's word for a merge that can no longer be undone. */
export const MERGE_FINAL = 'mergeFinal';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
/** The journal and the statuses began on one day (b8dfcef). */
const JOURNAL_BEGAN = Date.parse('2026-05-15T00:00:00Z');
/** f38640f: the author of a worked-out status named right. */
const ACTOR_NAMED_RIGHT = Date.parse('2026-08-04T00:00:00Z');
/** 0d4bd76: a status can no longer be set by hand. */
const BY_HAND_ENDED = Date.parse('2026-11-02T00:00:00Z');

/** A changed status and nothing else, written under a person's name. */
const isLoneStatus = (r: AuditLog): boolean =>
  r.entityType === 'publisher' &&
  r.action === 'UPDATE' &&
  r.source === 'user' &&
  r.redactedAt === null &&
  r.changedFields?.length === 1 &&
  r.changedFields[0] === 'status';

/** The sign-in a merge closed: the duplicate's own, kept in its payload. */
function closedAccount(payload: string | null): string | null {
  const accounts = parseDetail(payload)?.accounts as
    | { closedUserId?: unknown }
    | undefined;
  return typeof accounts?.closedUserId === 'string'
    ? accounts.closedUserId
    : null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Pull every id-looking string out of a recorded value map, at any depth, so
 * the values inside a change can be given names alongside the actor.
 */
function collectIds(json: string | null, into: Set<string>): void {
  if (!json) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return;
  }
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      if (UUID_RE.test(v)) into.add(v);
      return;
    }
    if (Array.isArray(v)) {
      for (const item of v) walk(item);
      return;
    }
    if (v && typeof v === 'object') {
      for (const item of Object.values(v)) walk(item);
    }
  };
  walk(parsed);
}

function parseDetail(json: string | null): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * A shift at the stand, or a week of them, said by the facts written with the
 * entry: the day and the place. Read from the entry rather than from the
 * shift, because a week is deleted with its shifts and the line must still
 * say which one it was.
 */
/**
 * A meeting moved for one week, by the meeting and its week (5 November
 * 2026) — from the entry itself: a move that was taken back is gone from its
 * table, and the journal must still say which meeting it was.
 */
export function moveContext(row: {
  entityType: string;
  afterJson: string | null;
  beforeJson?: string | null;
}): JournalContext | null {
  if (row.entityType !== 'meeting_move') return null;
  const d = parseDetail(row.afterJson) ?? parseDetail(row.beforeJson ?? null);
  if (!d) return null;
  const date =
    typeof d.weekStartDate === 'string' ? d.weekStartDate : undefined;
  const eventType =
    d.eventType === 'midweek' || d.eventType === 'weekend'
      ? d.eventType
      : undefined;
  return date || eventType ? { date, eventType } : null;
}

function cartContext(row: {
  entityType: string;
  afterJson: string | null;
}): JournalContext | null {
  if (row.entityType !== 'cart_slot' && row.entityType !== 'cart_week') {
    return null;
  }
  const d = parseDetail(row.afterJson);
  if (!d) return null;
  const date = typeof d.date === 'string' ? d.date : undefined;
  const bits = [d.time, d.place].filter(
    (x): x is string => typeof x === 'string' && x.length > 0,
  );
  return { date, title: bits.length ? bits.join(' · ') : undefined };
}
