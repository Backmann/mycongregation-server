import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, LessThan, MoreThan, Repository } from 'typeorm';
import { AuditLog } from '../entities/audit-log.entity';
import { Publisher } from '../entities/publisher.entity';
import { requestContext } from '../common/request-context';

/**
 * Beyond the three that change data:
 *  VIEW     — someone looked at something looking is a privilege for (an S-21
 *             card). The app already treats seeing another person's data as a
 *             right that has to be granted; a granted right that leaves no
 *             trace cannot be answered for.
 *  DOWNLOAD — something left the server: a backup, an export.
 *  DENY     — an attempt the server refused. The past freezes and permissions
 *             bite, and until now every rejection vanished silently. A refused
 *             attempt to edit last week's meeting is precisely what a journal
 *             is consulted about.
 */
export type AuditAction =
  | 'UPDATE'
  | 'CREATE'
  | 'DELETE'
  /** Undoing a delete. Deleting was journalled; undoing it has to be too. */
  | 'RESTORE'
  /** A meeting made visible to all (R-16, 22 November 2026). */
  | 'PUBLISH'
  | 'VIEW'
  | 'DOWNLOAD'
  | 'DENY';

export interface AuditLogEntry {
  id: string;
  action: AuditAction;
  /** Null when the change was made by the system rather than a person. */
  actorUserId: string | null;
  actorName: string | null;
  changedFields: string[];
  before: Record<string, any> | null;
  after: Record<string, any> | null;
  createdAt: string;
  subjectId?: string | null;
  /** True when the values were cleared at the subject's request. */
  redacted?: boolean;
}

@Injectable()
export class AuditLogService {
  /**
   * Who is acting. Callers that already hold the user may pass it; everyone
   * else gets it from the request context, which is the point of that context
   * — a service that changes assignments should not have to be handed a user
   * just so the journal can name one.
   */
  /**
   * Who the entry is filed under.
   *
   * Normally the user whose request caused the change, which is right for
   * anything a person did — including things they caused sideways, like a
   * topic released because they edited the meeting part it sat in.
   *
   * `system: true` is for changes the app makes on its own while somebody
   * happens to be looking: reconciling a topic against the programme starts
   * from a READ, and filing that under whoever opened the screen would say
   * that he changed something he never touched.
   */
  private actorOf(
    explicit?: string | null,
    system?: boolean,
    computed?: boolean,
  ): {
    actorUserId: string | null;
    source: 'user' | 'system' | 'computed';
  } {
    if (system) return { actorUserId: null, source: 'system' };
    const actorUserId = explicit ?? requestContext.get()?.userId ?? null;
    if (!actorUserId) return { actorUserId, source: 'system' };
    return { actorUserId, source: computed ? 'computed' : 'user' };
  }

  constructor(
    @InjectRepository(AuditLog)
    private readonly auditRepo: Repository<AuditLog>,
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
  ) {}

  /**
   * Records an UPDATE diff. Only fields whose before/after values differ
   * are stored. If the resulting diff is empty (no fields changed) the
   * call is a no-op and no row is written.
   */
  async logUpdate<T extends Record<string, any>>(opts: {
    tenantId: string;
    entityType: string;
    entityId: string;
    actorUserId?: string | null;
    subjectId?: string | null;
    before: T;
    after: T;
    fields: (keyof T)[];
    /** The app decided this by itself — file it under «Система». */
    system?: boolean;
    /** Worked out by the app from what the actor did — not his own choice. */
    computed?: boolean;
  }): Promise<void> {
    const changed: string[] = [];
    const beforeChanged: Record<string, any> = {};
    const afterChanged: Record<string, any> = {};
    for (const f of opts.fields) {
      const a = opts.before[f];
      const b = opts.after[f];
      if (!sameValue(a, b)) {
        const name = f as string;
        changed.push(name);
        beforeChanged[name] = a ?? null;
        afterChanged[name] = b ?? null;
      }
    }
    if (changed.length === 0) return;

    await this.auditRepo.save(
      this.auditRepo.create({
        congregationId: opts.tenantId,
        entityType: opts.entityType,
        entityId: opts.entityId,
        action: 'UPDATE',
        ...this.actorOf(opts.actorUserId, opts.system, opts.computed),
        subjectId: opts.subjectId ?? null,
        beforeJson: JSON.stringify(beforeChanged),
        afterJson: JSON.stringify(afterChanged),
        changedFields: changed,
      }),
    );
  }

  /**
   * Records a CREATE event. Used when a new entity is inserted by an admin
   * (e.g. user invitation) and there is no meaningful "before" state.
   *
   * The `after` snapshot is stored verbatim — callers are responsible for
   * omitting sensitive fields (e.g. passwordHash) from the payload.
   */
  async logCreate(opts: {
    tenantId: string;
    entityType: string;
    entityId: string;
    actorUserId?: string | null;
    subjectId?: string | null;
    after: Record<string, any>;
    /** Followed from what the actor did — not his own choice. */
    computed?: boolean;
  }): Promise<void> {
    const setValues = Object.fromEntries(
      Object.entries(opts.after).filter(
        ([, v]) => v !== null && v !== undefined && v !== '',
      ),
    );
    await this.auditRepo.save(
      this.auditRepo.create({
        congregationId: opts.tenantId,
        entityType: opts.entityType,
        entityId: opts.entityId,
        action: 'CREATE',
        ...this.actorOf(opts.actorUserId, false, opts.computed),
        subjectId: opts.subjectId ?? null,
        beforeJson: null,
        // Only what was actually SET. Listing every empty field turned a
        // creation into a wall of "empty → empty", which says nothing and
        // buries the handful of values that were really chosen.
        afterJson: JSON.stringify(setValues),
        changedFields: Object.keys(setValues),
      }),
    );
  }

  /**
   * Records an UPDATE event WITHOUT auto-diffing. The caller provides
   * `changedFields`, `before` and `after` snapshots explicitly.
   *
   * Use this when sensitive values must be masked — e.g. an admin password
   * reset records `{ passwordHash: '<redacted>' }` on both sides because the
   * actual hash must never appear in the audit log. The auto-diffing
   * `logUpdate` would otherwise treat equal masked values as "unchanged"
   * and write nothing.
   */
  async logRawUpdate(opts: {
    tenantId: string;
    entityType: string;
    entityId: string;
    actorUserId?: string | null;
    subjectId?: string | null;
    changedFields: string[];
    before: Record<string, any>;
    after: Record<string, any>;
  }): Promise<void> {
    if (opts.changedFields.length === 0) return;

    await this.auditRepo.save(
      this.auditRepo.create({
        congregationId: opts.tenantId,
        entityType: opts.entityType,
        entityId: opts.entityId,
        action: 'UPDATE',
        ...this.actorOf(opts.actorUserId),
        subjectId: opts.subjectId ?? null,
        beforeJson: JSON.stringify(opts.before),
        afterJson: JSON.stringify(opts.after),
        changedFields: opts.changedFields,
      }),
    );
  }

  /**
   * The same question for MANY entities at once, and only one action.
   *
   * The group screen asks «who took this report back» for a whole month of
   * them; one query per row would be one query per publisher. Returns newest
   * first, so the caller can keep the first entry it sees per entity.
   */
  async findActorsFor(opts: {
    tenantId: string;
    entityType: string;
    entityIds: string[];
    action: AuditAction;
  }): Promise<{ entityId: string; actorName: string | null }[]> {
    if (opts.entityIds.length === 0) return [];
    const rows = await this.auditRepo.find({
      where: {
        congregationId: opts.tenantId,
        entityType: opts.entityType,
        entityId: In(opts.entityIds),
        action: opts.action,
      },
      order: { createdAt: 'DESC' },
    });
    if (rows.length === 0) return [];

    const actorIds = Array.from(new Set(rows.map((r) => r.actorUserId)));
    const publishers = actorIds.length
      ? await this.publishersRepo.find({
          where: { congregationId: opts.tenantId, userId: In(actorIds) },
        })
      : [];
    const pubByUserId = new Map(publishers.map((p) => [p.userId, p]));

    return rows.map((r) => ({
      entityId: r.entityId,
      actorName: pubByUserId.get(r.actorUserId)?.displayName ?? null,
    }));
  }

  /**
   * Returns audit log entries for a single entity (newest first), with
   * actor display names enriched from the Publisher table (best-effort:
   * `actorName` is null if the actor has no Publisher record).
   */
  async findForEntity(
    tenantId: string,
    entityType: string,
    entityId: string,
  ): Promise<AuditLogEntry[]> {
    const rows = await this.auditRepo.find({
      where: { congregationId: tenantId, entityType, entityId },
      order: { createdAt: 'DESC' },
    });
    if (rows.length === 0) return [];

    const actorIds = Array.from(new Set(rows.map((r) => r.actorUserId)));
    const publishers = actorIds.length
      ? await this.publishersRepo.find({
          where: { congregationId: tenantId, userId: In(actorIds) },
        })
      : [];
    const pubByUserId = new Map(publishers.map((p) => [p.userId, p]));

    return rows.map((r) => ({
      id: r.id,
      action: r.action as AuditAction,
      actorUserId: r.actorUserId,
      actorName: pubByUserId.get(r.actorUserId)?.displayName ?? null,
      changedFields: r.changedFields ?? [],
      before: r.beforeJson ? JSON.parse(r.beforeJson) : null,
      after: r.afterJson ? JSON.parse(r.afterJson) : null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /**
   * Records that something HAPPENED, with no before/after to speak of: a card
   * was viewed, a backup downloaded, an attempt refused, a bulk import run.
   *
   * `detail` is for the few facts that make the line readable later — which
   * year of the S-21, how many weeks an import covered, which rule refused
   * the attempt. It is not a place for the data itself.
   */
  async logEvent(opts: {
    tenantId: string;
    entityType: string;
    entityId: string;
    action: Exclude<AuditAction, 'UPDATE' | 'CREATE'>;
    actorUserId?: string | null;
    subjectId?: string | null;
    detail?: Record<string, any>;
    /** The application's own step — see actorOf. */
    system?: boolean;
    /** Followed from what the actor did — not his own choice. */
    computed?: boolean;
    /**
     * What a deletion took away, kept so «Отменить» can put the very rows
     * back (duties, 1 December 2026). Stored as the entry's «before»: the
     * journal screen reads «before» only for changed fields, which a
     * deletion has none of, so it is never shown as a line; erasing a
     * person's data clears it with every other «before».
     */
    kept?: Record<string, any>;
    /**
     * Written in the caller's transaction, so the line and the change it
     * records stand or fall together (R-44, 17 December 2026: places taken
     * away without a line were otherwise possible).
     */
    manager?: EntityManager;
  }): Promise<void> {
    const repo = opts.manager
      ? opts.manager.getRepository(AuditLog)
      : this.auditRepo;
    await repo.save(
      repo.create({
        congregationId: opts.tenantId,
        entityType: opts.entityType,
        entityId: opts.entityId,
        action: opts.action,
        ...this.actorOf(opts.actorUserId, opts.system, opts.computed),
        subjectId: opts.subjectId ?? null,
        beforeJson: opts.kept ? JSON.stringify(opts.kept) : null,
        afterJson: opts.detail ? JSON.stringify(opts.detail) : null,
        changedFields: [],
      }),
    );
  }

  /**
   * A look at what a screen shows by itself: one line for the same reader and
   * the same thing in twelve hours. A line for every opening would bury the
   * rest of the journal.
   */
  async logViewOnce(opts: {
    tenantId: string;
    entityType: string;
    entityId: string;
    actorUserId: string;
    detail: Record<string, string>;
  }): Promise<void> {
    const recent = await this.auditRepo.find({
      where: {
        congregationId: opts.tenantId,
        entityType: opts.entityType,
        entityId: opts.entityId,
        actorUserId: opts.actorUserId,
        action: 'VIEW',
        createdAt: MoreThan(new Date(Date.now() - 12 * 60 * 60 * 1000)),
      },
    });
    const said = JSON.stringify(opts.detail);
    if (recent.some((r) => r.afterJson === said)) return;
    await this.logEvent({ ...opts, action: 'VIEW' });
  }

  /**
   * Something done to an item, said by a few facts rather than field by
   * field: a person put on a shift at the stand, a shift called off. A
   * creation through logCreate would list every fact as a «field: value»
   * line; here the facts only name the item, and the line reads «добавил ·
   * вт 3 ноября · 09:00 · Bahnhof · о Иванове».
   */
  async logFact(opts: {
    tenantId: string;
    entityType: string;
    entityId: string;
    action: 'CREATE' | 'UPDATE' | 'DELETE' | 'RESTORE';
    actorUserId?: string | null;
    subjectId?: string | null;
    detail: Record<string, any>;
    /** Followed from what the actor did — not his own choice. */
    computed?: boolean;
    /**
     * What the step took away, so «Отменить» can put it back (a territory's
     * walk marks when it comes back, 4 December 2026). Kept as the entry's
     * «before», as logEvent keeps it: never drawn, cleared with a person's
     * data.
     */
    kept?: Record<string, any>;
  }): Promise<void> {
    await this.auditRepo.save(
      this.auditRepo.create({
        congregationId: opts.tenantId,
        entityType: opts.entityType,
        entityId: opts.entityId,
        action: opts.action,
        ...this.actorOf(opts.actorUserId, false, opts.computed),
        subjectId: opts.subjectId ?? null,
        beforeJson: opts.kept ? JSON.stringify(opts.kept) : null,
        afterJson: JSON.stringify(opts.detail),
        changedFields: [],
      }),
    );
  }

  /**
   * Records WHICH fields changed and nothing more — no old value, no new one.
   *
   * For personal contact details this is the whole of what a journal needs:
   * "the phone number was changed, by this person, on this date" answers every
   * question a dispute raises. Keeping the numbers themselves would quietly
   * turn the journal into a second, permanent copy of everyone's contact
   * history — the most sensitive table in the database, and one that outlives
   * the card it mirrors.
   */
  async logFieldsChanged(opts: {
    tenantId: string;
    entityType: string;
    entityId: string;
    actorUserId?: string | null;
    subjectId?: string | null;
    fields: string[];
  }): Promise<void> {
    if (opts.fields.length === 0) return;
    await this.auditRepo.save(
      this.auditRepo.create({
        congregationId: opts.tenantId,
        entityType: opts.entityType,
        entityId: opts.entityId,
        action: 'UPDATE',
        ...this.actorOf(opts.actorUserId),
        subjectId: opts.subjectId ?? null,
        beforeJson: null,
        afterJson: null,
        changedFields: opts.fields,
      }),
    );
  }

  /**
   * Empties the values of every entry concerning a person, keeping the entries
   * themselves. Called when someone exercises their right to erasure.
   *
   * Rows are kept deliberately. "Who changed the schedule last March" is the
   * congregation's own record, and one member's erasure request must not be
   * able to remove the trace of what somebody else did. What goes is only what
   * belonged to the person asking: the values, and the field names, which for
   * contact details are themselves telling.
   *
   * Returns how many entries were emptied.
   */
  async redactForPerson(
    tenantId: string,
    personIds: string[],
  ): Promise<number> {
    const ids = personIds.filter(Boolean);
    if (ids.length === 0) return 0;

    const rows = await this.auditRepo.find({
      where: [
        { congregationId: tenantId, actorUserId: In(ids) },
        { congregationId: tenantId, subjectId: In(ids) },
        { congregationId: tenantId, entityId: In(ids) },
      ],
    });
    const pending = rows.filter((r) => r.redactedAt === null);
    if (pending.length === 0) return 0;

    for (const row of pending) {
      row.beforeJson = null;
      row.afterJson = null;
      row.changedFields = [];
      row.redactedAt = new Date();
    }
    await this.auditRepo.save(pending);
    return pending.length;
  }

  /**
   * Delete audit-log entries older than the retention window (default 12
   * months ≈ 365 days). Enforces the storage-limitation period stated in the
   * privacy policy (GDPR Art. 5(1)(e)). Returns the number of rows removed.
   */
  /**
   * A deleted duty's snapshot serves «Отменить» for ten minutes; after a
   * day it is let go (1 December 2026) — it holds who stood where and the
   * place's note, and an entry for a whole place names nobody as its
   * subject, so an erasure request would not find it. The entry itself,
   * and its plain facts, stay for the journal's year. A deleted day or week
   * of the stand's layout keeps its snapshot the same way (3 December 2026),
   * and so does a territory line ended or removed (4 December 2026).
   */
  async forgetDutySnapshots(): Promise<number> {
    const result = await this.auditRepo
      .createQueryBuilder()
      .update()
      .set({ beforeJson: null })
      .where(
        `((entity_type IN ('duty', 'pioneer_school_duty', 'cart_day', 'cart_week')
           AND action IN ('DELETE', 'RESTORE'))
          -- A territory line's walk marks kept for «Отменить» of its end or
          -- its removal (4 December 2026): ten minutes' use, let go after a day.
          OR entity_type = 'territory_assignment')
         AND before_json IS NOT NULL AND created_at < now() - interval '1 day'`,
      )
      .execute();
    return result.affected ?? 0;
  }

  async cleanupOldAuditLogs(retentionDays = 365): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const result = await this.auditRepo.delete({ createdAt: LessThan(cutoff) });
    return result.affected ?? 0;
  }
}

/**
 * Whether a field kept its value. `!==` is right for words and numbers, but
 * a list or a date is a fresh object after every save: a speaker's talk
 * numbers were journalled as «changed» each time his card was saved, even
 * untouched (found 20 October 2026). Those are compared by what they hold.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) {
    return true;
  }
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (typeof a === 'object' && typeof b === 'object' && a && b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}
