import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { RestoreOptions, stopIfDryRun } from '../common/restore-dry-run';
import { refusal } from '../common/errors/refusal';
import { assertLiving } from '../common/un-delete';
import { Hall } from '../entities/hall.entity';
import { assertAssignable } from '../common/inactive';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { ElderTask, TaskCompletion } from '../entities/elder-task.entity';
import {
  ElderTaskRecipient,
  TaskRecipientKind,
} from '../entities/elder-task-recipient.entity';
import { ElderTaskMark } from '../entities/elder-task-mark.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { Gender } from '../common/enums/gender.enum';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { EldersMeeting } from '../entities/elders-meeting.entity';
import { Publisher } from '../entities/publisher.entity';
import {
  ResolvedRecipient,
  ResolvedTask,
  TaskAddresseesService,
  satisfied,
} from './task-addressees.service';
import { TaskRemindersService } from './task-reminders.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CongregationClock } from '../common/congregation-clock.service';
import { addDaysISO } from '../common/week-rules';

/** A person on a task, as the screens need him: who, by name — no more. */
export interface TaskPerson {
  id: string;
  firstName: string;
  lastName: string;
}

/** People as they leave the server on a task: id and name, nothing else. */
export function namesOnly(people: Publisher[]): TaskPerson[] {
  return people.map(({ id, firstName, lastName }) => ({
    id,
    firstName,
    lastName,
  }));
}

/**
 * A task as a route answers it: the people on it named, not carded. The
 * service keeps whole Publisher rows for its own work — reminders, the
 * journal — but none of that goes out (31 October 2026).
 */
export function taskForResponse<T extends { assignees?: Publisher[] | null }>(
  task: T,
): Omit<T, 'assignees'> & { assignees: TaskPerson[] } {
  return { ...task, assignees: namesOnly(task.assignees ?? []) };
}

export interface AgendaResult {
  meeting: EldersMeeting | null;
  /** Put on this meeting on purpose. */
  onAgenda: TaskView[];
  /** Past its date and still open — nobody has to remember to look. */
  overdue: TaskView[];
  /** Falls due before the meeting after this one, so it is worth raising now. */
  dueSoon: TaskView[];
}

/**
 * Tasks of the body of elders, and the meetings they are going to.
 *
 * The agenda is the point of the whole thing. A list of tasks with no occasion
 * attached goes stale: entries are made, half fall out of date, and the page
 * stops being opened. A meeting is the rhythm the body already has, so the
 * list is built to feed it.
 */
/**
 * What a caller may set on a task.
 *
 * Wider than the entity on purpose: `dueInDays` and `dueInMonths` never reach
 * the database — they are turned into a date on the way in.
 */
/** Everything a caller may set on a meeting. */
export interface MeetingInput {
  date?: string;
  startTime?: string | null;
  note?: string | null;
  hallId?: string | null;
  placeText?: string | null;
  openingPrayerPublisherId?: string | null;
  closingPrayerPublisherId?: string | null;
}

export interface TaskInput extends Partial<ElderTask> {
  assigneePublisherIds?: string[];
  /**
   * Whom it is for, every kind in one list (R-12). When given it decides;
   * the old fields are then written from it, so nothing that reads them
   * breaks. When absent the old fields decide, as they always have, and
   * the rows stay as they are.
   */
  recipients?: RecipientInput[];
  completion?: TaskCompletion;
  dueInDays?: number;
  dueInMonths?: number;
}

/** One recipient as the form sends it. */
export interface RecipientInput {
  kind: 'publisher' | TaskRecipientKind;
  publisherId?: string;
  responsibility?: string;
  serviceGroupId?: string;
}

/** A recipient as the screens get it: who, and whom that reaches today. */
type RecipientBase =
  | { kind: 'publisher'; publisher: TaskPerson }
  | {
      kind: TaskRecipientKind;
      responsibility?: string;
      serviceGroupId?: string;
      /** A group's name. */
      name?: string | null;
      members: TaskPerson[];
      /** Nobody holds it today; the service committee stands in. */
      vacant: boolean;
    };

export type RecipientView = RecipientBase & {
  key: string;
  /** Marked done for this recipient: by whom (card name) and when. */
  done: { by: string | null; at: string } | null;
};

/** The list's view of a task — what every screen of tasks reads. */
export type TaskView = Omit<ElderTask, 'assignees'> & {
  assignees: TaskPerson[];
  members: TaskPerson[];
  recipients: RecipientView[];
  /** For «each»: how many recipients have marked their part, of how many. */
  progress: { done: number; of: number };
  doneByName: string | null;
};

/** A task in the doer's own list. */
export type MyTaskView = TaskView & {
  /** The recipients he is reached through — what his «Сделано» marks. */
  mine: string[];
  /** His part is done: all of «mine» marked; where one is enough, closed by
   * a mark of his. */
  myDone: boolean;
  /** After «Сделано»: the recipients that press marked. */
  marked?: string[];
};

/**
 * A period becomes a date at the moment of writing, and stays an ordinary
 * date afterwards.
 *
 * «In three months» kept as a period would have to be recalculated on every
 * read, and would silently move if anybody edited anything near it. Counted
 * once, it is a deadline a person can see and shift — which is what everybody
 * means when they say «by then».
 *
 * Counted from the CONGREGATION'S today (7 November 2026), passed in. It used
 * to start from the server's clock and read the result back in UTC, so a
 * period set in the first hour or two after midnight in Hamm landed a day
 * early. Months are calendar months that keep to the end of a short one:
 * a month from 31 January is the last day of February, not 3 March.
 */
export function resolveDueDate(
  dto: {
    dueDate?: string | null;
    dueInDays?: number;
    dueInMonths?: number;
  },
  today: string,
): string | null {
  if (dto.dueDate !== undefined && dto.dueDate !== null) return dto.dueDate;
  if (dto.dueInDays) return addDaysISO(today, dto.dueInDays);
  if (dto.dueInMonths) return addMonthsISO(today, dto.dueInMonths);
  return dto.dueDate ?? null;
}

/** Calendar months on a calendar date; a day the month lacks becomes its last. */
export function addMonthsISO(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = index - year * 12; // 0-based
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(d, last);
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Only a period needs today; a plain date or nothing does not ask the clock. */
function needsToday(dto: { dueInDays?: number; dueInMonths?: number }) {
  return !!dto.dueInDays || !!dto.dueInMonths;
}

@Injectable()
export class TasksService {
  constructor(
    @InjectRepository(ElderTask)
    private readonly tasks: Repository<ElderTask>,
    @InjectRepository(EldersMeeting)
    private readonly meetings: Repository<EldersMeeting>,
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    private readonly addressees: TaskAddresseesService,
    private readonly reminders: TaskRemindersService,
    private readonly auditLog: AuditLogService,
    private readonly clock: CongregationClock,
  ) {}

  /** The congregation's today, asked only when a period has to become a date. */
  private async todayIfNeeded(
    congregationId: string,
    dto: { dueInDays?: number; dueInMonths?: number },
  ): Promise<string> {
    return needsToday(dto) ? this.clock.todayFor(congregationId) : '';
  }

  // ---- Meetings ---------------------------------------------------------

  listMeetings(congregationId: string): Promise<EldersMeeting[]> {
    return this.meetings.find({
      where: { congregationId },
      order: { date: 'DESC' },
    });
  }

  async createMeeting(
    congregationId: string,
    dto: MeetingInput & { date: string },
    userId: string | null,
  ): Promise<EldersMeeting> {
    // A hall deleted (and kept for «Отменить») is not one to meet in.
    if (dto.hallId) {
      await assertLiving(
        this.meetings.manager.getRepository(Hall),
        dto.hallId,
        congregationId,
        'Hall',
      );
    }
    await assertAssignable(this.meetings.manager, congregationId, [
      dto.openingPrayerPublisherId,
      dto.closingPrayerPublisherId,
    ]);
    const entity = this.meetings.create({
      congregationId,
      date: dto.date,
      startTime: dto.startTime ?? null,
      note: dto.note ?? null,
      // These went missing once already: the form offered them, the
      // request carried them, and the service quietly dropped every one —
      // a field written nowhere looks exactly like a field written wrongly.
      hallId: dto.hallId ?? null,
      placeText: dto.placeText ?? null,
      openingPrayerPublisherId: dto.openingPrayerPublisherId ?? null,
      closingPrayerPublisherId: dto.closingPrayerPublisherId ?? null,
      createdById: userId,
    });
    const saved = await this.meetings.save(entity);
    const facts = await this.meetingFacts(saved);
    await this.auditLog.logCreate({
      tenantId: congregationId,
      entityType: 'elders_meeting',
      entityId: saved.id,
      actorUserId: userId,
      after: {
        ...facts,
        ...(saved.placeText ? { placeText: '<redacted>' } : {}),
        ...(saved.note ? { note: '<redacted>' } : {}),
      },
    });
    return saved;
  }

  getMeeting(
    congregationId: string,
    id: string,
  ): Promise<EldersMeeting | null> {
    return this.meetings.findOne({ where: { id, congregationId } });
  }

  /**
   * Make the planned meeting known, and tell the body.
   *
   * The word carries the day, the hour and the place, by the same rule that
   * governs every push in this app: it shows on a locked screen the family
   * can see. Approving twice sends word once; the key sees
   * to that, so a coordinator who taps again out of doubt does not summon
   * everybody a second time.
   */
  async approveMeeting(
    congregationId: string,
    id: string,
    user: { id: string },
  ): Promise<EldersMeeting> {
    const meeting = await this.meetings.findOne({
      where: { id, congregationId },
    });
    if (!meeting) throw new NotFoundException('Meeting not found');

    const firstTime = !meeting.approvedAt;
    meeting.approvedAt = meeting.approvedAt ?? new Date();
    meeting.approvedById = meeting.approvedById ?? user.id;
    const saved = await this.meetings.save(meeting);

    if (firstTime) {
      await this.auditLog.logFact({
        tenantId: congregationId,
        entityType: 'elders_meeting',
        entityId: id,
        action: 'UPDATE',
        actorUserId: user.id,
        detail: { date: saved.date, approved: true },
      });
      void this.reminders.announceAgendaApproved(saved).catch(() => undefined);
    }
    return saved;
  }

  async updateMeeting(
    congregationId: string,
    id: string,
    dto: MeetingInput,
  ): Promise<EldersMeeting> {
    const entity = await this.meetings.findOne({
      where: { id, congregationId },
    });
    if (!entity) throw new NotFoundException('Meeting not found');
    if (dto.hallId) {
      await assertLiving(
        this.meetings.manager.getRepository(Hall),
        dto.hallId,
        congregationId,
        'Hall',
      );
    }
    await assertAssignable(
      this.meetings.manager,
      congregationId,
      [dto.openingPrayerPublisherId, dto.closingPrayerPublisherId],
      [entity.openingPrayerPublisherId, entity.closingPrayerPublisherId],
    );
    const before = await this.meetingFacts(entity);
    const noteWas = entity.note ?? null;
    const placeWas = entity.placeText ?? null;
    if (dto.date !== undefined) entity.date = dto.date;
    if (dto.startTime !== undefined) entity.startTime = dto.startTime ?? null;
    if (dto.note !== undefined) entity.note = dto.note ?? null;
    if (dto.hallId !== undefined) entity.hallId = dto.hallId ?? null;
    if (dto.placeText !== undefined) entity.placeText = dto.placeText ?? null;
    if (dto.openingPrayerPublisherId !== undefined) {
      entity.openingPrayerPublisherId = dto.openingPrayerPublisherId ?? null;
    }
    if (dto.closingPrayerPublisherId !== undefined) {
      entity.closingPrayerPublisherId = dto.closingPrayerPublisherId ?? null;
    }
    const saved = await this.meetings.save(entity);
    // The note is the elders' own, and the place they typed may be a home:
    // that they changed, never what they say.
    const noted = noteWas !== (saved.note ?? null);
    const moved = placeWas !== (saved.placeText ?? null);
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'elders_meeting',
      entityId: saved.id,
      before: { ...before, placeText: null, note: null },
      after: {
        ...(await this.meetingFacts(saved)),
        placeText: moved ? '<redacted>' : null,
        note: noted ? '<redacted>' : null,
      },
      fields: [
        'date',
        'startTime',
        'place',
        'placeText',
        'openingPrayerPublisherId',
        'closingPrayerPublisherId',
        'note',
      ],
    });
    return saved;
  }

  /** What the journal may say of an elders' meeting: when, where, who prays. */
  private async meetingFacts(m: EldersMeeting) {
    const hall = m.hallId
      ? await this.meetings.manager
          .getRepository(Hall)
          .findOne({ where: { id: m.hallId }, withDeleted: true })
      : null;
    return {
      date: m.date,
      startTime: m.startTime?.slice(0, 5) ?? null,
      place: hall?.name ?? null,
      openingPrayerPublisherId: m.openingPrayerPublisherId ?? null,
      closingPrayerPublisherId: m.closingPrayerPublisherId ?? null,
    };
  }

  /**
   * Removes a meeting — an appointment, since the agenda left the
   * application (1 December 2026).
   *
   * Tasks pointing at it are not deleted: the link is cleared by the
   * database, and cancelling an evening must not destroy the work. The
   * removal is journalled with the meeting's date and who removed it.
   */
  async removeMeeting(
    congregationId: string,
    id: string,
    userId?: string | null,
  ): Promise<{ date: string }> {
    const entity = await this.meetings.findOne({
      where: { id, congregationId },
    });
    if (!entity) throw new NotFoundException('Meeting not found');
    const facts = { date: entity.date };
    await this.meetings.remove(entity);
    try {
      await this.auditLog.logEvent({
        tenantId: congregationId,
        entityType: 'elders_meeting',
        entityId: id,
        action: 'DELETE',
        actorUserId: userId ?? null,
        detail: facts,
      });
    } catch {
      // A journal that fails must never take the work down with it.
    }
    return facts;
  }

  // ---- Tasks ------------------------------------------------------------

  /**
   * The names behind `done_by_id`, in one query for the whole page.
   *
   * A publisher's card first, because that is how the brothers know each
   * other; an account with no card falls back to null rather than a guess.
   */
  private async namesOfClosers(
    congregationId: string,
    rows: ElderTask[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(rows.map((r) => r.doneById).filter(Boolean))];
    if (ids.length === 0) return new Map();

    const cards = await this.publishers.find({
      where: { congregationId, userId: In(ids as string[]) },
      select: { id: true, userId: true, firstName: true, lastName: true },
    });
    const names = new Map<string, string>();
    for (const c of cards) {
      if (!c.userId) continue;
      const full = [c.lastName, c.firstName].filter(Boolean).join(' ').trim();
      if (full) names.set(c.userId, full);
    }
    return names;
  }

  /**
   * The list, with WHOM each task reaches worked out.
   *
   * The two bodies carry no stored names, so the screen cannot tell whether a
   * task is «mine» without asking who is in them today. Resolving it here means
   * one lookup for the whole page instead of one per card, and means the app
   * never has to know the rule.
   */
  async listTasks(
    congregationId: string,
    status?: 'open' | 'done',
  ): Promise<TaskView[]> {
    const rows = await this.tasks.find({
      where: { congregationId, ...(status ? { status } : {}) },
      relations: { assignees: true },
      order: { dueDate: 'ASC', createdAt: 'DESC' },
    });
    return this.present(congregationId, rows);
  }

  /**
   * Tasks as the screens read them, with WHOM each reaches worked out.
   *
   * The bodies, responsibilities and groups carry no stored names, so the
   * screen cannot tell whether a task is «mine» without asking who holds them
   * today. Resolving it here means one lookup per recipient for the whole page
   * instead of one per card, and means the app never has to know the rule.
   *
   * People leave this method as a name and nothing else (31 October 2026).
   * Whole cards used to go out — birth and baptism dates, phone, address —
   * and `/me/tasks` hands this list to ANY brother on a task, a ministerial
   * servant included, about every other brother on it.
   */
  private async present(
    congregationId: string,
    rows: ElderTask[],
  ): Promise<TaskView[]> {
    const resolved = await this.addressees.resolve(congregationId, rows);
    const marks = await this.addressees.marksOf(rows.map((r) => r.id));
    // Who closed each finished task. The columns were filled from the day the
    // module shipped and never left the server, so a done card could only say
    // «Просрочено на 8 дней» — true of the deadline, useless about the work.
    const closerNames = await this.namesOfClosers(congregationId, rows);
    const markers = await this.cardNames(
      congregationId,
      [...marks.values()].flat().map((x) => x.publisherId),
    );

    return resolved.map(({ task, recipients, members }) => {
      const list = marks.get(task.id) ?? [];
      const byKey = new Map(list.map((x) => [x.recipientKey, x]));
      const views = recipients.map((r) => {
        const mark =
          byKey.get(r.key) ??
          (r.kind === 'publisher'
            ? list.find(
                (x) =>
                  x.recipientKey.startsWith('p:') &&
                  x.publisherId === r.publisher.id,
              )
            : undefined);
        return {
          ...recipientView(r),
          key: r.key,
          done: mark
            ? {
                by: mark.publisherId
                  ? (markers.get(mark.publisherId) ?? null)
                  : null,
                at: mark.doneAt.toISOString(),
              }
            : null,
        };
      });
      return {
        ...task,
        assignees: namesOnly(task.assignees ?? []),
        doneByName: task.doneById
          ? (closerNames.get(task.doneById) ?? null)
          : null,
        members: namesOnly(members),
        recipients: views,
        progress: {
          done: views.filter((v) => v.done).length,
          of: views.length,
        },
      };
    });
  }

  /** «Фамилия Имя» of these cards, in one query. */
  private async cardNames(
    congregationId: string,
    ids: (string | null)[],
  ): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (wanted.length === 0) return new Map();
    const cards = await this.publishers.find({
      where: { congregationId, id: In(wanted) },
      select: { id: true, firstName: true, lastName: true },
      withDeleted: true,
    });
    return new Map(
      cards.map((c) => [
        c.id,
        [c.lastName, c.firstName].filter(Boolean).join(' ').trim(),
      ]),
    );
  }

  /** Every open task this brother is on, however it was addressed. */
  async myTasks(
    congregationId: string,
    publisherId: string,
  ): Promise<MyTaskView[]> {
    const all = await this.listTasks(congregationId, 'open');
    return all
      .filter((t) => t.members.some((m) => m.id === publisherId))
      .map((t) => asMine(t, publisherId));
  }

  // ---- «Сделано» from the one who does it (R-12) ------------------------

  /**
   * The doer says it is done.
   *
   * One is enough: the task closes, under his name. Each marks his own: his
   * mark is kept, and the task closes when everybody it is for today has
   * marked. Only somebody the task reaches may say so — anybody else is
   * refused here, not merely not shown a button.
   *
   * The task row is locked while this runs: two last marks at once would each
   * count the other as missing, and the task would stay open with everybody
   * done.
   *
   * Whom it is for is read BEFORE the transaction, not inside it: the
   * resolver asks through the ordinary repositories, each wanting a
   * connection of its own, and a burst of marks — each holding one connection
   * and waiting for a second — emptied the pool and stopped the whole server
   * (found by this module's own test, 3 December 2026).
   */
  async markDone(
    congregationId: string,
    id: string,
    publisherId: string,
    userId: string,
  ): Promise<MyTaskView> {
    // Whom it is for is read before the lock; under it, the shape of the
    // recipients is read again, and if an edit changed it in between the
    // whole thing is asked once more (review, 4 December 2026).
    for (let attempt = 0; ; attempt++) {
      const whom = await this.recipientsFor(congregationId, id, publisherId);
      const outcome = await this.tasks.manager.transaction(async (m) => {
        const task = await this.locked(m, congregationId, id);
        if ((await this.shapeOf(m, task)) !== whom.shape) return null;
        if (task.status !== 'open') {
          throw new ConflictException(
            refusal('TASK_CLOSED', 'This task is already done.'),
          );
        }
        const before = await this.marksIn(m, id);
        const done = satisfied(whom.all, before);
        // His part: every recipient he is reached through that is not yet
        // marked. Group 1's overseer marks it for the group; if he is also
        // the secretary, the secretary's part is his too.
        const fresh = whom.mine.filter((k) => !done.has(k));
        // One moment for his marks and the close they cause: «Отменить»
        // reopens only a close made by a mark (review, 4 December 2026).
        const now = new Date();
        if (fresh.length) {
          await m
            .createQueryBuilder()
            .insert()
            .into(ElderTaskMark)
            .values(
              fresh.map((recipientKey) => ({
                taskId: id,
                recipientKey,
                publisherId,
                byUserId: userId,
                doneAt: now,
              })),
            )
            .orIgnore()
            .execute();
        }
        const after = await this.marksIn(m, id);
        const doneAfter = satisfied(whom.all, after);
        const closes =
          (task.completion !== 'each' && fresh.length > 0) ||
          (whom.all.length > 0 && whom.all.every((k) => doneAfter.has(k)));
        if (closes) {
          task.status = 'done';
          task.doneAt = now;
          task.doneById = userId;
          await m.getRepository(ElderTask).save(task);
        }
        return {
          task,
          before: keysOf(before),
          after: keysOf(after),
          closed: closes,
          fresh,
        };
      });
      if (!outcome) {
        if (attempt < 2) continue;
        throw new ConflictException(
          refusal('TASK_CLOSED', 'This task changed; open it again.'),
        );
      }
      await this.noteMarks(
        outcome.task,
        outcome.before,
        outcome.after,
        userId,
        { closed: outcome.closed },
      );
      // What this «Сделано» marked: its «Отменить» takes back these, and
      // not a part he had marked earlier (4 December 2026).
      return {
        ...(await this.mine(congregationId, id, publisherId)),
        marked: outcome.fresh,
      };
    }
  }

  /**
   * «Отменить» after «Сделано»: the marks of the recipients he is reached
   * through go — his own, or his group's made by the other brother of it —
   * and if one of those marks closed the task, the task opens again. A task
   * the body closed stays closed: that was not a mark.
   */
  async unmarkDone(
    congregationId: string,
    id: string,
    publisherId: string,
    userId: string,
    /** Only these recipients — the ones the last «Сделано» marked. */
    only?: string[],
  ): Promise<MyTaskView> {
    const whom = await this.recipientsFor(congregationId, id, publisherId);
    const outcome = await this.tasks.manager.transaction(async (m) => {
      const task = await this.locked(m, congregationId, id);
      const before = await this.marksIn(m, id);
      // His recipients' marks, matched as every reader matches them.
      const his = before.filter(
        (x) =>
          (whom.mine.includes(x.recipientKey) ||
            (x.recipientKey.startsWith('p:') &&
              x.publisherId === publisherId &&
              whom.mine.includes(`p:${publisherId}`))) &&
          (!only || only.includes(x.recipientKey)),
      );
      if (his.length) {
        const repo = m.getRepository(ElderTaskMark);
        for (const x of his) {
          await repo.delete({ taskId: id, recipientKey: x.recipientKey });
        }
      }
      const after = await this.marksIn(m, id);
      const closedAt = task.doneAt?.getTime();
      const reopens =
        task.status === 'done' &&
        his.some((x) => x.doneAt.getTime() === closedAt);
      if (reopens) {
        task.status = 'open';
        task.doneAt = null;
        task.doneById = null;
        await m.getRepository(ElderTask).save(task);
      }
      return {
        task,
        before: keysOf(before),
        after: keysOf(after),
        reopened: reopens,
      };
    });
    await this.noteMarks(outcome.task, outcome.before, outcome.after, userId, {
      reopened: outcome.reopened,
    });
    return this.mine(congregationId, id, publisherId);
  }

  /**
   * The task's recipients today (keys), those this person is reached
   * through — refused unless there is at least one — and the shape they were
   * read from, to be checked again under the lock.
   */
  private async recipientsFor(
    congregationId: string,
    id: string,
    publisherId: string,
  ): Promise<{ all: string[]; mine: string[]; shape: string }> {
    const task = await this.tasks.findOne({
      where: { id, congregationId },
      relations: { assignees: true },
    });
    if (!task) throw new NotFoundException('Task not found');
    const [resolved] = await this.addressees.resolve(congregationId, [task]);
    const mine = resolved.recipients
      .filter((r) => r.people.some((p) => p.id === publisherId))
      .map((r) => r.key);
    if (mine.length === 0) {
      throw new ForbiddenException(
        refusal('NOT_ON_TASK', 'This task is not yours to mark.'),
      );
    }
    return {
      all: resolved.recipients.map((r) => r.key),
      mine,
      shape: await this.shapeOf(this.tasks.manager, task),
    };
  }

  /**
   * Whom a task is addressed to, as stored — the old column, the named
   * brothers, the rows — in one string. Read through the given manager, so
   * under a lock it is the transaction's own view. Whether a recipient's
   * holders changed is not in it: that is today's assignments, not the task.
   */
  private async shapeOf(
    m: EntityManager,
    task: Pick<ElderTask, 'id' | 'assigneeKind'>,
  ): Promise<string> {
    if (typeof m?.query !== 'function') return '';
    const named: { id: string }[] = await m.query(
      `SELECT publisher_id AS id FROM elder_task_assignees WHERE task_id = $1 ORDER BY 1`,
      [task.id],
    );
    const rows: { k: string }[] = await m.query(
      `SELECT kind || ':' || COALESCE(responsibility_type, '') || ':' || COALESCE(service_group_id::text, '') AS k
         FROM elder_task_recipients WHERE task_id = $1 ORDER BY 1`,
      [task.id],
    );
    return JSON.stringify([
      // The row itself, read under the lock where there is one.
      task.assigneeKind,
      named.map((r) => r.id),
      rows.map((r) => r.k),
    ]);
  }

  /** The task row, locked for the rest of the transaction. */
  private async locked(
    m: EntityManager,
    congregationId: string,
    id: string,
  ): Promise<ElderTask> {
    const task = await m.getRepository(ElderTask).findOne({
      where: { id, congregationId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!task) throw new NotFoundException('Task not found');
    return task;
  }

  /** Every named brother on the task, removed cards too (see updateTask). */
  private async linkedIn(m: EntityManager, taskId: string): Promise<string[]> {
    const rows: { id: string }[] = await m.query(
      `SELECT "publisher_id" AS id FROM "elder_task_assignees" WHERE "task_id" = $1`,
      [taskId],
    );
    return rows.map((r) => r.id);
  }

  private marksIn(m: EntityManager, taskId: string): Promise<ElderTaskMark[]> {
    return m.getRepository(ElderTaskMark).find({ where: { taskId } });
  }

  /**
   * Whom these recipients reach today — for the form, before anything is
   * saved (R-12): «сейчас: …» beside each office and group, and the line
   * that says who will read the task when not all of them are elders. The
   * same resolver as everywhere, so the form cannot promise one thing and
   * the list show another. Elders only (the controller).
   */
  async previewRecipients(
    congregationId: string,
    inputs: RecipientInput[],
  ): Promise<{
    recipients: RecipientView[];
    members: (TaskPerson & { elder: boolean })[];
  }> {
    const named = inputs
      .filter((r) => r.kind === 'publisher' && r.publisherId)
      .map((r) => r.publisherId!);
    const cards = named.length
      ? await this.publishers.find({ where: { congregationId, id: In(named) } })
      : [];
    const rows = inputs
      .filter((r) => r.kind !== 'publisher')
      .map((r) => ({
        kind: r.kind as TaskRecipientKind,
        responsibilityType:
          r.kind === 'responsibility' ? (r.responsibility ?? null) : null,
        serviceGroupId:
          r.kind === 'service_group' ? (r.serviceGroupId ?? null) : null,
      }));
    const pseudo = {
      id: '00000000-0000-0000-0000-000000000000',
      congregationId,
      assigneeKind: 'people',
      assignees: named
        .map((id) => cards.find((c) => c.id === id))
        .filter((c): c is Publisher => !!c),
    } as ElderTask;
    const [resolved] = await this.addressees.resolve(congregationId, [pseudo], {
      [pseudo.id]: rows,
    });
    return {
      recipients: resolved.recipients.map((r) => ({
        ...recipientView(r),
        key: r.key,
        done: null,
      })),
      members: resolved.members.map((p) => ({
        ...namesOnly([p])[0],
        elder: p.appointment === PublisherAppointment.ELDER,
      })),
    };
  }

  /** One task as the list shows it. */
  async view(congregationId: string, id: string): Promise<TaskView> {
    const row = await this.tasks.findOne({
      where: { id, congregationId },
      relations: { assignees: true },
    });
    if (!row) throw new NotFoundException('Task not found');
    const [view] = await this.present(congregationId, [row]);
    return view;
  }

  /** One task in the doer's view, whatever its state now. */
  private async mine(
    congregationId: string,
    id: string,
    publisherId: string,
  ): Promise<MyTaskView> {
    return asMine(await this.view(congregationId, id), publisherId);
  }

  /** The journal line for a mark: who marked — never the words. */
  private async noteMarks(
    task: ElderTask,
    before: string[],
    after: string[],
    userId: string,
    change: { closed?: boolean; reopened?: boolean },
  ): Promise<void> {
    const marksMoved = JSON.stringify(before) !== JSON.stringify(after);
    const statusMoved = !!change.closed || !!change.reopened;
    if (!marksMoved && !statusMoved) return;
    const fields = [
      ...(marksMoved ? ['marks'] : []),
      ...(statusMoved ? ['status'] : []),
    ];
    try {
      await this.auditLog.logRawUpdate({
        tenantId: task.congregationId,
        entityType: 'elder_task',
        entityId: task.id,
        actorUserId: userId,
        changedFields: fields,
        before: {
          ...(marksMoved ? { marks: before } : {}),
          ...(statusMoved ? { status: change.closed ? 'open' : 'done' } : {}),
        },
        after: {
          ...(marksMoved ? { marks: after } : {}),
          ...(statusMoved ? { status: task.status } : {}),
        },
      });
    } catch {
      // A journal that fails must never take the work down with it.
    }
  }

  async createTask(
    congregationId: string,
    dto: TaskInput & { title: string },
    userId: string | null,
  ): Promise<ElderTask> {
    const plan = await this.planRecipients(congregationId, dto, []);
    if (plan) Object.assign(dto, plan.legacy);
    else {
      await this.assertBrothers(
        congregationId,
        [...(dto.assigneePublisherIds ?? []), dto.assigneePublisherId],
        [],
      );
    }
    await assertAssignable(this.tasks.manager, congregationId, [
      ...(dto.assigneePublisherIds ?? []),
      dto.assigneePublisherId,
    ]);
    const entity = this.tasks.create({
      congregationId,
      title: dto.title,
      details: dto.details ?? null,
      area: dto.area ?? 'other',
      assigneeKind: dto.assigneeKind ?? 'people',
      // The old single field goes on being written: the first named brother.
      // Nothing that reads it needs changing, and a task written before the
      // list existed still reads the same way.
      assigneePublisherId:
        dto.assigneePublisherIds?.[0] ?? dto.assigneePublisherId ?? null,
      dueDate: resolveDueDate(
        dto,
        await this.todayIfNeeded(congregationId, dto),
      ),
      dueTime: dto.dueTime ?? null,
      kind: dto.kind ?? null,
      kindPeriod: dto.kindPeriod ?? null,
      eldersMeetingId: dto.eldersMeetingId ?? null,
      status: 'open',
      completion: dto.completion ?? 'any',
      createdById: userId,
    });
    entity.assignees = await this.resolveNamed(congregationId, dto);
    const saved = plan
      ? await this.tasks.manager.transaction(async (m) => {
          const row = await m.getRepository(ElderTask).save(entity);
          await this.writeRows(m, row.id, plan.rows);
          return row;
        })
      : await this.tasks.save(entity);
    await this.note('create', saved, null, undefined, plan?.keys);
    // Told at once. Otherwise the first a brother hears of a task is the day
    // before it is due, which is not notice but a rush.
    void this.reminders.announceAssignment(saved).catch(() => undefined);
    return saved;
  }

  /**
   * The named brothers, and only for the kind that has names.
   *
   * The committee and the body carry none: their members are read from current
   * responsibilities whenever the task is shown, so that replacing the
   * secretary moves the task to whoever holds the office now. Storing the
   * names would freeze a body that is not frozen.
   */
  private async resolveNamed(
    congregationId: string,
    dto: TaskInput,
  ): Promise<Publisher[]> {
    if ((dto.assigneeKind ?? 'people') !== 'people') return [];
    const ids = dto.assigneePublisherIds ?? [];
    if (ids.length === 0) return [];
    return this.publishers.find({
      where: { id: In(ids), congregationId },
    });
  }

  async updateTask(
    congregationId: string,
    id: string,
    dto: TaskInput,
    userId: string | null,
  ): Promise<ElderTask> {
    const entity = await this.tasks.findOne({
      where: { id, congregationId },
      relations: { assignees: true },
    });
    if (!entity) throw new NotFoundException('Task not found');
    const rowsBefore = await this.rowKeys(entity.id);
    // The names this edit was made against; a link it never saw is not its
    // to take away (see the save below).
    const seen = new Set((entity.assignees ?? []).map((a) => a.id));
    const held = [
      ...(entity.assignees ?? []).map((a) => a.id),
      entity.assigneePublisherId,
    ];
    const plan = await this.planRecipients(
      congregationId,
      dto,
      held.filter((x): x is string => !!x),
      rowsBefore,
    );
    if (plan) Object.assign(dto, plan.legacy);
    else {
      await this.assertBrothers(
        congregationId,
        [...(dto.assigneePublisherIds ?? []), dto.assigneePublisherId],
        held,
      );
    }
    await assertAssignable(
      this.tasks.manager,
      congregationId,
      [...(dto.assigneePublisherIds ?? []), dto.assigneePublisherId],
      [
        ...(entity.assignees ?? []).map((a) => a.id),
        entity.assigneePublisherId,
      ],
    );
    const before = journalShape(entity, plan ? rowsBefore : undefined);
    const whomBefore = whomKey(entity, rowsBefore);

    if (dto.title !== undefined) entity.title = dto.title;
    if (dto.completion !== undefined) entity.completion = dto.completion;
    if (dto.details !== undefined) entity.details = dto.details ?? null;
    if (dto.area !== undefined) entity.area = dto.area;
    if (dto.assigneeKind !== undefined) {
      entity.assigneeKind = dto.assigneeKind;
      // Switching to a body clears the names rather than leaving them to sit
      // invisibly behind it, waiting to reappear if the kind is switched back.
      if (dto.assigneeKind !== 'people') entity.assignees = [];
    }
    if (dto.assigneePublisherIds !== undefined) {
      entity.assignees = await this.resolveNamed(congregationId, {
        ...dto,
        assigneeKind: dto.assigneeKind ?? entity.assigneeKind,
      });
      entity.assigneePublisherId = entity.assignees[0]?.id ?? null;
    } else if (dto.assigneePublisherId !== undefined) {
      entity.assigneePublisherId = dto.assigneePublisherId ?? null;
    }
    if (dto.dueTime !== undefined) entity.dueTime = dto.dueTime ?? null;
    if (dto.dueDate !== undefined) entity.dueDate = dto.dueDate ?? null;
    else if (dto.dueInDays !== undefined || dto.dueInMonths !== undefined) {
      entity.dueDate = resolveDueDate(
        dto,
        await this.todayIfNeeded(congregationId, dto),
      );
    }
    if (dto.eldersMeetingId !== undefined) {
      entity.eldersMeetingId = dto.eldersMeetingId ?? null;
    }

    // The state is decided under the lock, from the row as it is then (see
    // below); here only for the specs' stand-ins, which have no database.
    const applyStatus = (
      current: Pick<ElderTask, 'status' | 'doneAt' | 'doneById'>,
    ) => {
      entity.status = current.status;
      entity.doneAt = current.doneAt;
      entity.doneById = current.doneById;
      if (dto.status !== undefined && dto.status !== current.status) {
        entity.status = dto.status;
        // Who closed it and when is recorded here rather than left to the
        // journal: it is part of the task's own story, and the agenda reads it.
        entity.doneAt = dto.status === 'done' ? new Date() : null;
        entity.doneById = dto.status === 'done' ? userId : null;
      }
    };

    let cleared: string[] = [];
    const saved = await this.inTransaction(async (m) => {
      if (!m) {
        applyStatus({ ...entity });
        return this.tasks.save(entity);
      }
      // Locked, and the state read again: a «Сделано» pressed while this
      // edit was on its way must not be written over by the state the edit
      // read, nor its reopen be judged by it (review, 4 December 2026).
      const fresh = await this.locked(m, congregationId, id);
      applyStatus(fresh);
      const reopening = fresh.status === 'done' && entity.status === 'open';
      // A brother whose card was removed is not in the loaded names, and
      // TypeORM 1.x compares them with every link, his too, so the save
      // would take him off the task: «Отменить» on his card would then bring
      // him back without it (review of the 1.x upgrade, 4 December 2026).
      // He keeps his place, as under 0.3, while the task is for named
      // brothers. Moved to others — a body, an office, a group — with no
      // names left, it is no longer his, and he does not come back to it.
      // Read under the lock and against what this edit saw, not «removed
      // now»: a card restored, or a brother added by another edit, in the
      // moment between the read and the lock is kept the same way.
      const away = (await this.linkedIn(m, id)).filter((p) => !seen.has(p));
      const row = await m.getRepository(ElderTask).save(entity);
      const movedToOthers =
        row.assigneeKind !== 'people' ||
        (dto.assigneePublisherIds?.length === 0 &&
          (plan ? plan.rows.length : rowsBefore.length) > 0);
      if (away.length && !movedToOthers) {
        await m
          .createQueryBuilder()
          .insert()
          .into('elder_task_assignees', ['task_id', 'publisher_id'])
          .values(away.map((p) => ({ task_id: id, publisher_id: p })))
          .orIgnore()
          .execute();
      }
      if (plan) await this.writeRows(m, row.id, plan.rows);
      // The body reopens what it holds is not done: the marks go with the
      // close, and those it is for mark again. They stay in the journal.
      if (reopening) {
        cleared = keysOf(await this.marksIn(m, id));
        if (cleared.length) {
          await m.getRepository(ElderTaskMark).delete({ taskId: id });
        }
      }
      return row;
    });
    if (cleared.length && userId) {
      await this.noteMarks(saved, cleared, [], userId, {});
    }
    // Recipients or the rule changed under the marks already made: the task
    // may be done now — the last one not yet marked was taken off, or one is
    // enough and one has marked.
    const rowsAfter = plan ? plan.keys : rowsBefore;
    const whomChanged = whomKey(saved, rowsAfter) !== whomBefore;
    let closedNow = false;
    if (
      saved.status === 'open' &&
      dto.status === undefined &&
      (whomChanged || dto.completion !== undefined)
    ) {
      closedNow = await this.closeIfComplete(congregationId, id, userId);
    }
    await this.note(
      'update',
      saved,
      before,
      userId,
      plan ? rowsAfter : undefined,
    );
    // Somebody added to an open task hears of it now, not the day before it
    // is due. Those already told are not told again: the notice is keyed per
    // task and person.
    if (saved.status === 'open' && !closedNow && whomChanged) {
      void this.reminders.announceAssignment(saved).catch(() => undefined);
    }
    return saved;
  }

  /** A transaction where there is a database; the specs' stand-ins have none. */
  private inTransaction<T>(
    work: (m: EntityManager | null) => Promise<T>,
  ): Promise<T> {
    const manager = this.tasks.manager;
    if (typeof manager?.transaction !== 'function') return work(null);
    return manager.transaction((m) => work(m));
  }

  /**
   * Close the task if its marks already make it done — after an edit of its
   * recipients or of «как считать». Whom it is for is read before the lock
   * (see markDone); the marks and the state under it.
   */
  private async closeIfComplete(
    congregationId: string,
    id: string,
    userId: string | null,
  ): Promise<boolean> {
    const task = await this.tasks.findOne({
      where: { id, congregationId },
      relations: { assignees: true },
    });
    if (!task || task.status !== 'open') return false;
    const [resolved] = await this.addressees.resolve(congregationId, [task]);
    const keys = resolved.recipients.map((r) => r.key);
    if (keys.length === 0) return false;
    const shape = await this.shapeOf(this.tasks.manager, task);
    const closed = await this.inTransaction(async (m) => {
      if (!m) return null;
      const row = await this.locked(m, congregationId, id);
      if (row.status !== 'open') return null;
      // Another edit since: it will ask the same question itself.
      if ((await this.shapeOf(m, row)) !== shape) return null;
      const marked = satisfied(keys, await this.marksIn(m, id));
      const done =
        row.completion === 'each'
          ? keys.every((k) => marked.has(k))
          : keys.some((k) => marked.has(k));
      if (!done) return null;
      row.status = 'done';
      row.doneAt = new Date();
      row.doneById = userId;
      return m.getRepository(ElderTask).save(row);
    });
    if (closed && userId) {
      await this.noteMarks(closed, [], [], userId, { closed: true });
    }
    return !!closed;
  }

  /**
   * The form's «Кому» turned into what is stored (R-12).
   *
   * The named brothers stay in `elder_task_assignees`; a lone committee or
   * body stays in `assignee_kind`, exactly as the app has always written it —
   * so a reader that knows only the old fields still reads the common cases
   * right. Everything else becomes rows.
   *
   * Refused: a sister (R-11: «Пока только братьям»), a card that cannot be
   * given a task, a group of another congregation, a responsibility that does
   * not exist (the DTO), a list that names nobody twice is fine — it is one.
   */
  private async planRecipients(
    congregationId: string,
    dto: TaskInput,
    heldIds: string[],
    heldRows: string[] = [],
  ): Promise<RecipientPlan | null> {
    if (dto.recipients === undefined) return null;
    const named: string[] = [];
    const rest: RowInput[] = [];
    const seen = new Set<string>();
    for (const r of dto.recipients) {
      const key = inputKey(r);
      if (!key || seen.has(key)) {
        if (!key) {
          throw new BadRequestException(
            refusal('INVALID_FIELD', 'A recipient is missing its id.', {
              fields: [{ field: 'recipients', rules: ['isUuid'] }],
            }),
          );
        }
        continue;
      }
      seen.add(key);
      if (r.kind === 'publisher') named.push(r.publisherId!);
      else
        rest.push({
          kind: r.kind,
          responsibilityType:
            r.kind === 'responsibility' ? r.responsibility! : null,
          serviceGroupId: r.kind === 'service_group' ? r.serviceGroupId! : null,
        });
    }

    await this.assertBrothers(congregationId, named, heldIds);
    // A group already on the task stays, even one deleted since: the task
    // shows it vacant, and changing only the deadline must not be refused.
    const groupIds = rest
      .map((r) => r.serviceGroupId)
      .filter((x): x is string => !!x && !heldRows.includes(`g:${x}`));
    if (groupIds.length) {
      const found = await this.tasks.manager.getRepository(ServiceGroup).count({
        where: { congregationId, id: In(groupIds) },
      });
      if (found < new Set(groupIds).size) {
        throw new BadRequestException(
          refusal('NO_SUCH_GROUP', 'That service group is not here.'),
        );
      }
    }

    const lone =
      named.length === 0 &&
      rest.length === 1 &&
      (rest[0].kind === 'service_committee' ||
        rest[0].kind === 'body_of_elders')
        ? (rest[0].kind as 'service_committee' | 'body_of_elders')
        : null;
    const rows = lone ? [] : rest;
    return {
      legacy: {
        assigneeKind: lone ?? 'people',
        assigneePublisherIds: lone ? [] : named,
      },
      rows,
      keys: rows.map(rowKey).sort(),
    };
  }

  /**
   * R-11: «Пока только братьям» — on every path, the old fields too. Only
   * brothers newly put on it: a task that already names somebody is not
   * refused for him. The words name no standing, like every refusal of a
   * person here.
   */
  private async assertBrothers(
    congregationId: string,
    ids: (string | null | undefined)[],
    held: (string | null | undefined)[],
  ): Promise<void> {
    const fresh = [
      ...new Set(ids.filter((x): x is string => !!x && !held.includes(x))),
    ];
    if (fresh.length === 0) return;
    const sisters = await this.publishers.count({
      where: { congregationId, id: In(fresh), gender: Gender.SISTER },
    });
    if (sisters > 0) {
      throw new BadRequestException(
        refusal(
          'PERSON_NOT_ASSIGNABLE',
          'This person cannot be given a task at the moment.',
        ),
      );
    }
  }

  /** The rows of a task replaced by these, in this order. */
  private async writeRows(
    m: EntityManager,
    taskId: string,
    rows: RowInput[],
  ): Promise<void> {
    const repo = m.getRepository(ElderTaskRecipient);
    await repo.delete({ taskId });
    if (rows.length === 0) return;
    await repo.insert(rows.map((r, position) => ({ ...r, taskId, position })));
  }

  /** The rows of a task as the journal names them. */
  private async rowKeys(taskId: string): Promise<string[]> {
    const m = this.tasks.manager;
    if (typeof m?.getRepository !== 'function') return [];
    const rows = await m
      .getRepository(ElderTaskRecipient)
      .find({ where: { taskId } });
    return rows.map(rowKey).sort();
  }

  async removeTask(congregationId: string, id: string): Promise<void> {
    const entity = await this.tasks.findOne({
      where: { id, congregationId },
      relations: { assignees: true },
    });
    if (!entity) throw new NotFoundException('Task not found');
    await this.note('delete', entity, null);
    // Kept, not erased (undo stage 1, 2 December 2026): its words are
    // encrypted here and nowhere else — the journal never holds them — so
    // an erased task could not be given back. Retention erases a deleted
    // one after 30 days.
    await this.tasks.softDelete({ id: entity.id, congregationId });
  }

  /**
   * «Отменить» after a delete: the very task — words, brothers, deadline,
   * meeting — comes back. Not over a task the app has raised again for the
   * same turn since (two of one reminder), and twice is once.
   */
  async restoreTask(
    congregationId: string,
    id: string,
    opts?: RestoreOptions,
  ): Promise<{ id: string; restored: boolean }> {
    const row = await this.tasks.findOne({
      where: { id, congregationId },
      withDeleted: true,
    });
    if (!row) throw new NotFoundException('Task not found');
    if (!row.deletedAt) return { id, restored: false };
    const raisedAgain = () =>
      new ConflictException(
        refusal(
          'TASK_RAISED_AGAIN',
          'The app has raised this task again since; the new one stands.',
        ),
      );
    if (row.kind && row.kindPeriod) {
      // Open or done: one turn of a reminder is one task (the unique index
      // uq_elder_tasks_kind_period over living rows).
      const again = await this.tasks.count({
        where: { congregationId, kind: row.kind, kindPeriod: row.kindPeriod },
      });
      if (again > 0) throw raisedAgain();
    }
    // Not to a brother who can no longer be given a task (as on create).
    const named = await this.tasks.manager
      .createQueryBuilder()
      .select('publisher_id', 'id')
      .from('elder_task_assignees', 'a')
      .where('a.task_id = :id', { id })
      .getRawMany<{ id: string }>();
    await assertAssignable(
      this.tasks.manager,
      congregationId,
      named.map((n) => n.id),
    );
    stopIfDryRun(opts);
    let done: { affected?: number | null };
    try {
      done = await this.tasks
        .createQueryBuilder()
        .update()
        .set({ deletedAt: null })
        .where('id = :id AND congregation_id = :c AND deleted_at IS NOT NULL', {
          id,
          c: congregationId,
        })
        .execute();
    } catch (e) {
      // The app raised the same turn between the check above and now: the
      // living-rows index (uq_elder_tasks_kind_period) says so.
      if ((e as { code?: string }).code === '23505') throw raisedAgain();
      throw e;
    }
    // Two taps at once: the second finds it back already, and says nothing.
    if (!done.affected) return { id, restored: false };
    const back = await this.tasks.findOne({
      where: { id, congregationId },
      relations: { assignees: true },
    });
    if (back) {
      try {
        await this.auditLog.logEvent({
          tenantId: congregationId,
          entityType: 'elder_task',
          entityId: id,
          action: 'RESTORE',
          detail: journalShape(back),
        });
      } catch {
        // A journal that fails must never take the work down with it.
      }
    }
    return { id, restored: true };
  }

  /**
   * Write it down — WITHOUT the words of the task.
   *
   * Until 30 September a task could be changed, closed or deleted and nothing
   * anywhere said who did it: a deadline moved a year ahead on 24 August was
   * found only by its timestamp. The journal now carries every change — but,
   * like the agenda items beside it, never the title or the details. The
   * journal is read by every administrator and the task list by the body;
   * the words stay where the rights already decide who may read them, and
   * both stay encrypted at rest.
   *
   * So an entry names the deadline, time, state, area, who it is given to,
   * and — for a task the app raised itself — which one (`kind`). An edit to
   * the words alone leaves no entry, exactly as with the agenda.
   */
  private async note(
    action: 'create' | 'update' | 'delete',
    task: ElderTask,
    before: TaskJournalShape | null,
    userId?: string | null,
    rows?: string[],
  ): Promise<void> {
    const after = journalShape(task, rows);
    try {
      if (action === 'create') {
        await this.auditLog.logCreate({
          tenantId: task.congregationId,
          entityType: 'elder_task',
          entityId: task.id,
          after,
        });
      } else if (action === 'delete') {
        await this.auditLog.logEvent({
          tenantId: task.congregationId,
          entityType: 'elder_task',
          entityId: task.id,
          action: 'DELETE',
          detail: after,
        });
      } else if (before) {
        // Compared by value: the list of brothers is a fresh array on both
        // sides, and `!==` would call it changed on every save.
        const changed = (
          Object.keys(after) as (keyof TaskJournalShape)[]
        ).filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]));
        await this.auditLog.logRawUpdate({
          tenantId: task.congregationId,
          entityType: 'elder_task',
          entityId: task.id,
          actorUserId: userId ?? null,
          changedFields: changed,
          before: Object.fromEntries(changed.map((f) => [f, before[f]])),
          after: Object.fromEntries(changed.map((f) => [f, after[f]])),
        });
      }
    } catch {
      // A journal that fails must never take the work down with it.
    }
  }

  /**
   * The task's own lines of the journal, newest first: what was done, when,
   * by whom — the name on the person's card in this congregation, nothing
   * for the app itself or for an account with no card (never the login name,
   * which may be an address) — and which fields changed (never their words;
   * the journal has none). The last eleven changes and always the setting:
   * this is a line under the task, not the journal.
   */
  async taskHistory(
    congregationId: string,
    id: string,
  ): Promise<TaskHistoryEntry[]> {
    const task = await this.tasks.findOne({
      where: { id, congregationId },
      select: { id: true },
    });
    if (!task) throw new NotFoundException('Task not found');
    type Row = {
      action: string;
      at: Date;
      source: string;
      fields: string[] | null;
      name: string | null;
    };
    const ask = (where: string, limit: number): Promise<Row[]> =>
      this.tasks.manager.query(
        `SELECT a.action, a.created_at AS at, a.source,
                a.changed_fields AS fields, p.display_name AS name
           FROM audit_logs a
           LEFT JOIN publishers p
             ON p.user_id = a.actor_user_id
            AND p.congregation_id = a.congregation_id
            AND p.deleted_at IS NULL
          WHERE a.congregation_id = $1
            AND a.entity_type = 'elder_task'
            AND a.entity_id = $2
            AND ${where}
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ${limit}`,
        [congregationId, id],
      );
    const changes = await ask(`a.action = 'UPDATE'`, 11);
    const setting = await ask(`a.action = 'CREATE'`, 1);
    const rows = [...changes, ...setting];
    return rows.map((r) => ({
      action: r.action,
      at: new Date(r.at).toISOString(),
      by: r.source === 'system' ? null : (r.name ?? null),
      byApp: r.source === 'system',
      fields: r.action === 'UPDATE' ? (r.fields ?? []) : [],
    }));
  }

  // ---- The agenda -------------------------------------------------------

  /**
   * What belongs in front of the body at a given meeting.
   *
   * Three groups, and none of them requires anybody to remember anything: what
   * was put on the agenda deliberately; what has quietly gone past its date;
   * and what will fall due before they next sit down, which is the last chance
   * to raise it in time.
   */
  async agenda(
    congregationId: string,
    meetingId: string | null,
    today: string,
  ): Promise<AgendaResult> {
    const meeting = meetingId
      ? await this.meetings.findOne({
          where: { id: meetingId, congregationId },
        })
      : await this.nextMeeting(congregationId, today);

    // With whom each reaches (R-12): the list to the meeting and its print
    // name the people, not only the first named brother.
    const open = await this.present(
      congregationId,
      await this.tasks.find({
        where: { congregationId, status: 'open' },
        relations: { assignees: true },
        order: { dueDate: 'ASC', createdAt: 'DESC' },
      }),
    );

    const horizon = meeting
      ? await this.meetingAfter(congregationId, meeting.date)
      : null;

    const onAgenda = open.filter(
      (t) => meeting && t.eldersMeetingId === meeting.id,
    );
    const rest = open.filter((t) => !onAgenda.includes(t));

    const overdue = rest.filter((t) => !!t.dueDate && t.dueDate < today);
    const dueSoon = rest.filter(
      (t) =>
        !!t.dueDate &&
        t.dueDate >= today &&
        // Without a following meeting on record, everything ahead counts: it
        // is better to raise something early than to let it pass unmentioned.
        (!horizon || t.dueDate <= horizon.date),
    );

    return { meeting: meeting ?? null, onAgenda, overdue, dueSoon };
  }

  private nextMeeting(
    congregationId: string,
    today: string,
  ): Promise<EldersMeeting | null> {
    return this.meetings
      .createQueryBuilder('m')
      .where('m.congregation_id = :c', { c: congregationId })
      .andWhere('m.date >= :today', { today })
      .orderBy('m.date', 'ASC')
      .getOne();
  }

  private meetingAfter(
    congregationId: string,
    date: string,
  ): Promise<EldersMeeting | null> {
    return this.meetings
      .createQueryBuilder('m')
      .where('m.congregation_id = :c', { c: congregationId })
      .andWhere('m.date > :date', { date })
      .orderBy('m.date', 'ASC')
      .getOne();
  }
}

/** What the journal may know about a task — see `TasksService.note`. */
export interface TaskHistoryEntry {
  action: string;
  at: string;
  /** The person, by the name on his card; null for the app itself. */
  by: string | null;
  byApp: boolean;
  /** For a change: which of the journalled fields moved. */
  fields: string[];
}

interface TaskJournalShape {
  /**
   * Responsibilities, groups and bodies beyond the old column, as keys —
   * «r:secretary», «g:<group id>» (R-12). Only when they were read or
   * written: an edit of the deadline alone must not look like a change of
   * whom.
   */
  recipients?: string[];
  completion: string;
  kind: string | null;
  area: string;
  assigneeKind: string;
  assignees: string[];
  dueDate: string | null;
  dueTime: string | null;
  status: string;
}

function journalShape(t: ElderTask, rows?: string[]): TaskJournalShape {
  const named = (t.assignees ?? []).map((p) => p.id);
  return {
    ...(rows ? { recipients: rows } : {}),
    completion: t.completion ?? 'any',
    kind: t.kind ?? null,
    area: t.area,
    assigneeKind: t.assigneeKind,
    // The old single field still stands in for a task written before the list.
    assignees: (named.length
      ? named
      : t.assigneePublisherId
        ? [t.assigneePublisherId]
        : []
    ).sort(),
    dueDate: t.dueDate ?? null,
    // A time column reads back as «19:30:00» while the form sends «19:30»:
    // the same time must not look like a change.
    dueTime: t.dueTime ? t.dueTime.slice(0, 5) : null,
    status: t.status,
  };
}

/** What `planRecipients` decided. */
interface RecipientPlan {
  legacy: Pick<TaskInput, 'assigneeKind' | 'assigneePublisherIds'>;
  rows: RowInput[];
  keys: string[];
}

type RowInput = Pick<
  ElderTaskRecipient,
  'kind' | 'responsibilityType' | 'serviceGroupId'
>;

function rowKey(r: RowInput): string {
  if (r.kind === 'responsibility') return `r:${r.responsibilityType}`;
  if (r.kind === 'service_group') return `g:${r.serviceGroupId}`;
  return r.kind;
}

/** A recipient from the form as one key; null when its id is missing. */
function inputKey(r: RecipientInput): string | null {
  switch (r.kind) {
    case 'publisher':
      return r.publisherId ? `p:${r.publisherId}` : null;
    case 'responsibility':
      return r.responsibility ? `r:${r.responsibility}` : null;
    case 'service_group':
      return r.serviceGroupId ? `g:${r.serviceGroupId}` : null;
    default:
      return r.kind;
  }
}

/** Whom a task is for, as one string — to tell whether it changed. */
function whomKey(t: ElderTask, rows: string[]): string {
  return JSON.stringify([
    t.assigneeKind,
    (t.assignees ?? []).map((p) => p.id).sort(),
    rows,
  ]);
}

/**
 * The doer's view of a task: the recipients he is reached through, and
 * whether his part is done. Where each marks its own, it is done when all of
 * his recipients are marked — by him or by the other brother of his group.
 * Where one is enough, only while the task is closed and a mark is his: the
 * body may reopen it, and then it is open for everybody again.
 */
function asMine(t: TaskView, publisherId: string): MyTaskView {
  const mine = t.recipients
    .filter((r) =>
      r.kind === 'publisher'
        ? r.publisher.id === publisherId
        : r.members.some((p) => p.id === publisherId),
    )
    .map((r) => r.key);
  const marked = (k: string) => !!t.recipients.find((r) => r.key === k)?.done;
  const myDone =
    t.completion === 'each'
      ? mine.length > 0 && mine.every(marked)
      : t.status === 'done' && mine.some(marked);
  return { ...t, mine, myDone };
}

function recipientView(r: ResolvedRecipient): RecipientBase {
  if (r.kind === 'publisher') {
    return { kind: 'publisher', publisher: namesOnly([r.publisher])[0] };
  }
  return {
    kind: r.kind,
    ...(r.kind === 'responsibility'
      ? { responsibility: r.responsibility }
      : {}),
    ...(r.kind === 'service_group'
      ? { serviceGroupId: r.serviceGroupId, name: r.name ?? null }
      : {}),
    members: namesOnly(r.people),
    vacant: r.vacant,
  };
}

export type { ResolvedTask };

/** Mark rows as the journal names them: their keys, sorted. */
function keysOf(marks: Pick<ElderTaskMark, 'recipientKey'>[]): string[] {
  return marks.map((x) => x.recipientKey).sort();
}
