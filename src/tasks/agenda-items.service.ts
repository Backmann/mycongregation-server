import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { assertAssignable } from '../common/inactive';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { EldersMeeting } from '../entities/elders-meeting.entity';
import {
  EldersMeetingItem,
  ItemOutcome,
} from '../entities/elders-meeting-item.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { Publisher } from '../entities/publisher.entity';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { TaskArea } from '../entities/elder-task.entity';
import { UserRole } from '../common/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { TasksService } from './tasks.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { refusal } from '../common/errors/refusal';

export interface ItemInput {
  title?: string;
  area?: TaskArea;
  sourceText?: string | null;
  sourceUrl?: string | null;
  presenterPublisherId?: string | null;
  minutes?: number;
  outcome?: ItemOutcome | null;
  outcomeNote?: string | null;
  taskId?: string | null;
}

/**
 * The agenda's own items — who may touch them, and in what order they stand.
 *
 * THREE DIFFERENT RIGHTS live here, and they are not the same right:
 *
 *   BUILDING the agenda is the coordinator's (with his assistant, and an
 *   administrator). Questions reach him by letter and he decides what goes on.
 *   KEEPING THE RECORD during the meeting belongs to whoever was named for it
 *   — the secretary unless somebody else was chosen. He marks what became of
 *   each item and may add one when a question arises at the table.
 *   READING is every elder's, once the agenda is approved. Before that nobody
 *   else sees the items: an unfinished agenda read by five people is five
 *   conversations about something not yet decided.
 *
 * NOTHING IS LOST WHEN A MEETING ENDS. An item with no outcome moves to the
 * next meeting by itself, and if there is no next meeting yet it waits with no
 * meeting at all — the first one created picks it up. That is the whole reason
 * `meeting_id` is nullable.
 */
@Injectable()
export class AgendaItemsService {
  constructor(
    @InjectRepository(EldersMeetingItem)
    private readonly items: Repository<EldersMeetingItem>,
    @InjectRepository(EldersMeeting)
    private readonly meetings: Repository<EldersMeeting>,
    @InjectRepository(Responsibility)
    private readonly responsibilities: Repository<Responsibility>,
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    private readonly tasks: TasksService,
    private readonly auditLog: AuditLogService,
  ) {}

  /** Does this person hold any of these assignments right now. */
  private async holds(
    user: AuthenticatedUser,
    types: ResponsibilityType[],
  ): Promise<boolean> {
    const count = await this.responsibilities.count({
      where: types.map((type) => ({
        congregationId: user.congregationId,
        userId: user.id,
        type,
      })),
    });
    return count > 0;
  }

  /** May he build and approve the agenda. */
  async mayBuild(user: AuthenticatedUser): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    return this.holds(user, [
      ResponsibilityType.BODY_COORDINATOR,
      ResponsibilityType.BODY_COORDINATOR_ASSISTANT,
    ]);
  }

  /**
   * May he record what was decided.
   *
   * The brother named on the meeting, and nobody else — two people writing the
   * record at once overwrite each other, and the second finds his words gone.
   * An administrator passes, as everywhere.
   */
  async mayRecord(
    user: AuthenticatedUser,
    meeting: EldersMeeting,
  ): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    if (await this.mayBuild(user)) return true;
    if (!meeting.minuteTakerPublisherId) {
      // Nobody named: the secretary keeps the record by default.
      return this.holds(user, [ResponsibilityType.SECRETARY]);
    }
    const card = await this.publishers.findOne({
      where: {
        id: meeting.minuteTakerPublisherId,
        congregationId: user.congregationId,
      },
    });
    return card?.userId === user.id;
  }

  private async meetingOf(
    congregationId: string,
    meetingId: string,
  ): Promise<EldersMeeting> {
    const meeting = await this.meetings.findOne({
      where: { id: meetingId, congregationId },
    });
    if (!meeting) throw new NotFoundException('Meeting not found');
    return meeting;
  }

  /**
   * The items of a meeting — or nothing, while it is still a draft.
   *
   * The refusal is silent on purpose: an elder sees that a meeting is planned,
   * with its date and place, and simply no items yet. Telling him «hidden»
   * would invite him to ask what is being hidden.
   */
  async list(
    user: AuthenticatedUser,
    meetingId: string,
  ): Promise<EldersMeetingItem[]> {
    const meeting = await this.meetingOf(user.congregationId, meetingId);
    if (!meeting.approvedAt && !(await this.mayBuild(user))) return [];
    return this.items.find({
      where: { congregationId: user.congregationId, meetingId },
      // No `relations: { presenter: true }`: it sent the presenter's whole
      // card with every item, and the screen reads presenterPublisherId and
      // names him from the roster (31 October 2026).
      order: { position: 'ASC', createdAt: 'ASC' },
    });
  }

  /** Items left over from before, waiting for a meeting to belong to. */
  async waiting(congregationId: string): Promise<EldersMeetingItem[]> {
    return this.items.find({
      where: { congregationId, meetingId: IsNull() },
      order: { position: 'ASC', createdAt: 'ASC' },
    });
  }

  async create(
    user: AuthenticatedUser,
    meetingId: string,
    dto: ItemInput & { title: string },
  ): Promise<EldersMeetingItem> {
    const meeting = await this.meetingOf(user.congregationId, meetingId);
    // Building it is the coordinator's; adding at the table is the recorder's,
    // because ideas do arise in the room and are worth writing down.
    if (!(await this.mayRecord(user, meeting))) {
      throw new ForbiddenException(refusal('AGENDA_FORBIDDEN', 'Not allowed'));
    }
    await assertAssignable(this.items.manager, user.congregationId, [
      dto.presenterPublisherId,
    ]);
    const last = await this.items.findOne({
      where: { congregationId: user.congregationId, meetingId },
      order: { position: 'DESC' },
    });
    const saved = await this.items.save(
      this.items.create({
        congregationId: user.congregationId,
        meetingId,
        position: (last?.position ?? 0) + 1,
        title: dto.title,
        sourceText: dto.sourceText ?? null,
        sourceUrl: dto.sourceUrl ?? null,
        presenterPublisherId: dto.presenterPublisherId ?? null,
        minutes: dto.minutes ?? 10,
        area: dto.area ?? 'other',
        createdById: user.id,
      }),
    );
    await this.note('create', saved, null, ['area', 'minutes']);
    return saved;
  }

  async update(
    user: AuthenticatedUser,
    id: string,
    dto: ItemInput,
  ): Promise<EldersMeetingItem> {
    const item = await this.items.findOne({
      where: { id, congregationId: user.congregationId },
    });
    if (!item) throw new NotFoundException('Item not found');
    await assertAssignable(
      this.items.manager,
      user.congregationId,
      [dto.presenterPublisherId],
      [item.presenterPublisherId],
    );
    const meeting = item.meetingId
      ? await this.meetingOf(user.congregationId, item.meetingId)
      : null;
    const allowed = meeting
      ? await this.mayRecord(user, meeting)
      : await this.mayBuild(user);
    if (!allowed)
      throw new ForbiddenException(refusal('AGENDA_FORBIDDEN', 'Not allowed'));

    const before = {
      area: item.area,
      minutes: item.minutes,
      outcome: item.outcome,
      presenterPublisherId: item.presenterPublisherId,
    };
    if (dto.title !== undefined) item.title = dto.title;
    if (dto.sourceText !== undefined) item.sourceText = dto.sourceText ?? null;
    if (dto.sourceUrl !== undefined) item.sourceUrl = dto.sourceUrl ?? null;
    if (dto.presenterPublisherId !== undefined) {
      item.presenterPublisherId = dto.presenterPublisherId ?? null;
    }
    if (dto.minutes !== undefined) item.minutes = dto.minutes;
    if (dto.area !== undefined) item.area = dto.area;
    if (dto.outcome !== undefined) item.outcome = dto.outcome ?? null;
    if (dto.outcomeNote !== undefined) {
      item.outcomeNote = dto.outcomeNote ?? null;
    }
    if (dto.taskId !== undefined) item.taskId = dto.taskId ?? null;
    const saved = await this.items.save(item);
    await this.note('update', saved, before, Object.keys(dto));
    return saved;
  }

  /**
   * Turn a question into work — the point of the whole agenda.
   *
   * What was decided leaves the meeting with a name, a brother and a date on
   * it, instead of as words nobody can act on. The title, the details and the
   * AREA come from the question itself; only the two facts a question does not
   * carry — whom and by when — are asked for.
   *
   * The task is created through the ordinary service, so it obeys every rule
   * an ordinary task obeys, and it announces itself to whoever it lands on.
   * The item keeps a pointer to it; deleting that task later does not erase
   * the record that something was decided here.
   */
  async makeTask(
    user: AuthenticatedUser,
    id: string,
    dto: {
      assigneePublisherIds?: string[];
      assigneeKind?: 'people' | 'service_committee' | 'body_of_elders';
      dueDate?: string | null;
      details?: string | null;
    },
  ): Promise<EldersMeetingItem> {
    const item = await this.items.findOne({
      where: { id, congregationId: user.congregationId },
    });
    if (!item) throw new NotFoundException('Item not found');
    const meeting = item.meetingId
      ? await this.meetingOf(user.congregationId, item.meetingId)
      : null;
    if (!meeting || !(await this.mayRecord(user, meeting))) {
      throw new ForbiddenException(refusal('AGENDA_FORBIDDEN', 'Not allowed'));
    }

    const task = await this.tasks.createTask(
      user.congregationId,
      {
        title: item.title,
        details: dto.details ?? item.sourceText ?? null,
        area: item.area,
        assigneeKind: dto.assigneeKind ?? 'people',
        assigneePublisherIds: dto.assigneePublisherIds ?? [],
        dueDate: dto.dueDate ?? null,
        eldersMeetingId: item.meetingId,
      },
      user.id,
    );

    item.outcome = 'task';
    item.taskId = task.id;
    return this.items.save(item);
  }

  /** Move one item up or down; an agenda is a sequence, not a heap. */
  async move(
    user: AuthenticatedUser,
    id: string,
    direction: 'up' | 'down',
  ): Promise<void> {
    const item = await this.items.findOne({
      where: { id, congregationId: user.congregationId },
    });
    if (!item) throw new NotFoundException('Item not found');
    if (!(await this.mayBuild(user)))
      throw new ForbiddenException(refusal('AGENDA_FORBIDDEN', 'Not allowed'));

    const siblings = await this.items.find({
      where: {
        congregationId: user.congregationId,
        meetingId: item.meetingId ?? IsNull(),
      },
      order: { position: 'ASC', createdAt: 'ASC' },
    });
    const at = siblings.findIndex((s) => s.id === id);
    const to = direction === 'up' ? at - 1 : at + 1;
    if (at < 0 || to < 0 || to >= siblings.length) return;

    // Rewritten as a whole run rather than swapping two numbers: positions
    // drift when items are deleted, and a swap of drifted numbers can leave
    // two items claiming the same place.
    const reordered = [...siblings];
    const [moved] = reordered.splice(at, 1);
    reordered.splice(to, 0, moved);
    await Promise.all(
      reordered.map((s, i) => this.items.update(s.id, { position: i + 1 })),
    );
  }

  async remove(user: AuthenticatedUser, id: string): Promise<void> {
    if (!(await this.mayBuild(user)))
      throw new ForbiddenException(refusal('AGENDA_FORBIDDEN', 'Not allowed'));
    const item = await this.items.findOne({
      where: { id, congregationId: user.congregationId },
    });
    if (item) await this.note('delete', item, null, []);
    // Kept, not erased (1 December 2026): «Отменить» brings back the very
    // item, words and all; the nightly retention erases it after 30 days.
    await this.items.softDelete({ id, congregationId: user.congregationId });
  }

  /**
   * «Отменить» after a delete (1 December 2026): the same item, in its old
   * place, with its words, minutes, outcome and task. Who may delete one may
   * bring it back. A presenter who may no longer take part is let go — the
   * question is what matters, and the coordinator names another.
   */
  async restore(
    user: AuthenticatedUser,
    id: string,
  ): Promise<EldersMeetingItem> {
    if (!(await this.mayBuild(user)))
      throw new ForbiddenException(refusal('AGENDA_FORBIDDEN', 'Not allowed'));
    const item = await this.items.findOne({
      where: { id, congregationId: user.congregationId },
      withDeleted: true,
    });
    if (!item) throw new NotFoundException('Item not found');
    if (!item.deletedAt) return item;
    const done = await this.items
      .createQueryBuilder()
      .update()
      .set({ deletedAt: null })
      .where('id = :id AND congregation_id = :c AND deleted_at IS NOT NULL', {
        id,
        c: user.congregationId,
      })
      .execute();
    const back = (await this.items.findOne({
      where: { id, congregationId: user.congregationId },
    }))!;
    // Two taps at once: the other one brought it back and said so.
    if (!done.affected) return back;
    if (back.presenterPublisherId) {
      try {
        await assertAssignable(this.items.manager, user.congregationId, [
          back.presenterPublisherId,
        ]);
      } catch {
        back.presenterPublisherId = null;
        await this.items.update(back.id, { presenterPublisherId: null });
      }
    }
    await this.note('restore', back, null, []);
    return back;
  }

  /**
   * Write it down — WITHOUT the question itself.
   *
   * Everything else in this app is journalled and the agenda was not; that is
   * the gap this closes. But the journal is read by every administrator, and
   * the title of a question the body discusses is the most revealing line in
   * the database. So the entry records that AN ITEM was added, changed or
   * removed, with its area, its minutes and its outcome — never its words.
   * Whoever needs those opens the agenda, where the rights already decide who
   * may look.
   */
  private async note(
    action: 'create' | 'update' | 'delete' | 'restore',
    item: EldersMeetingItem,
    before: Record<string, unknown> | null,
    fields: string[],
  ): Promise<void> {
    const after = {
      area: item.area,
      minutes: item.minutes,
      outcome: item.outcome,
      presenterPublisherId: item.presenterPublisherId,
    };
    const kept = fields.filter((f) => f in after);
    try {
      if (action === 'create') {
        await this.auditLog.logCreate({
          tenantId: item.congregationId,
          entityType: 'agenda_item',
          entityId: item.id,
          subjectId: item.presenterPublisherId,
          after,
        });
      } else if (action === 'delete' || action === 'restore') {
        await this.auditLog.logEvent({
          tenantId: item.congregationId,
          entityType: 'agenda_item',
          entityId: item.id,
          action: action === 'delete' ? 'DELETE' : 'RESTORE',
          subjectId: item.presenterPublisherId,
          detail: after,
        });
      } else {
        await this.auditLog.logUpdate({
          tenantId: item.congregationId,
          entityType: 'agenda_item',
          entityId: item.id,
          subjectId: item.presenterPublisherId,
          before: before ?? {},
          after,
          fields: kept.length > 0 ? kept : Object.keys(after),
        });
      }
    } catch {
      // A journal that fails must never take the work down with it.
    }
  }

  /**
   * Carry what was not settled to the next meeting.
   *
   * Called when a meeting is closed. Items with no outcome — and those marked
   * «перенесён» — are detached from it; the next meeting created picks them up,
   * or the one given here takes them at once. Nothing is deleted: a question
   * nobody got to is still a question.
   */
  async carryOver(
    congregationId: string,
    fromMeetingId: string,
    toMeetingId: string | null = null,
  ): Promise<number> {
    const left = await this.items.find({
      where: { congregationId, meetingId: fromMeetingId },
    });
    const unsettled = left.filter(
      (i) => i.outcome === null || i.outcome === 'carried',
    );
    for (const item of unsettled) {
      item.meetingId = toMeetingId;
      item.outcome = null;
      await this.items.save(item);
    }
    return unsettled.length;
  }

  /**
   * A newly created meeting adopts whatever has been waiting.
   *
   * Otherwise a question carried over from May would sit unattached until
   * somebody noticed it, which is exactly the losing we set out to prevent.
   */
  async adoptWaiting(
    congregationId: string,
    meetingId: string,
  ): Promise<number> {
    const waiting = await this.waiting(congregationId);
    let i = 0;
    for (const item of waiting) {
      item.meetingId = meetingId;
      item.position = ++i;
      await this.items.save(item);
    }
    return waiting.length;
  }
}
