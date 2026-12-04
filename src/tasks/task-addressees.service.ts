import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { Publisher } from '../entities/publisher.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { ElderTask } from '../entities/elder-task.entity';
import {
  ElderTaskRecipient,
  TaskRecipientKind,
} from '../entities/elder-task-recipient.entity';
import { ElderTaskMark } from '../entities/elder-task-mark.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { Gender } from '../common/enums/gender.enum';
import { isInactive } from '../common/inactive';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';

/**
 * Who a task addressed to a body actually reaches, and who may audit accounts.
 *
 * The membership is READ, never stored. A task set in May and still open in
 * July belongs to whoever holds the office in July — that is what everybody
 * means by «the service committee», and storing three names in May would have
 * quietly contradicted it the first time somebody was replaced. Lionel put it
 * plainly: these are assignments, and assignments can be temporary.
 *
 * The service committee is three assignments; the body of elders is everybody
 * appointed as an elder. The committee is PART of the body, not a group beside
 * it — so a brother can be reached by both, and that is not a mistake to
 * correct.
 */
@Injectable()
export class TaskAddresseesService {
  constructor(
    @InjectRepository(Responsibility)
    private readonly responsibilities: Repository<Responsibility>,
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    @InjectRepository(ElderTask)
    private readonly tasks: Repository<ElderTask>,
  ) {}

  /** The three assignments that make up the service committee. */
  static readonly SERVICE_COMMITTEE = [
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.SECRETARY,
    ResponsibilityType.SERVICE_OVERSEER,
  ];

  /**
   * Who hears about a task nobody was given.
   *
   * Such a task reached NOBODY: the list of addressees came out empty and the
   * reminder pass skipped it in silence — and a task nobody has taken is
   * precisely the one that gets forgotten. The coordinator keeps the body's
   * agenda, so it is his; his assistant too when one is appointed, so that a
   * fortnight away does not mean a fortnight of silence.
   */
  static readonly UNASSIGNED_FALLBACK = [
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.BODY_COORDINATOR_ASSISTANT,
  ];

  /** Cards of whoever holds any of these responsibilities right now. */
  private async byResponsibility(
    congregationId: string,
    types: ResponsibilityType[],
  ): Promise<Publisher[]> {
    const held = await this.responsibilities.find({
      where: { congregationId, type: In(types) },
    });
    const userIds = held.map((r) => r.userId).filter(Boolean);
    if (userIds.length === 0) return [];
    return this.publishers.find({
      where: { congregationId, userId: In(userIds) },
    });
  }

  /** Everyone appointed as an elder — the body. */
  private async elders(congregationId: string): Promise<Publisher[]> {
    return this.publishers.find({
      where: {
        congregationId,
        appointment: PublisherAppointment.ELDER,
        removedAt: IsNull(),
      },
    });
  }

  /** Whoever is in a body right now — asked once for a whole page. */
  async membersOfKind(
    congregationId: string,
    kind: 'service_committee' | 'body_of_elders',
  ): Promise<Publisher[]> {
    return kind === 'service_committee'
      ? this.byResponsibility(
          congregationId,
          TaskAddresseesService.SERVICE_COMMITTEE,
        )
      : this.elders(congregationId);
  }

  /** Whom this task reaches, whichever way it was addressed. */
  async membersOf(task: ElderTask): Promise<Publisher[]> {
    const [one] = await this.resolve(task.congregationId, [task]);
    return one?.members ?? [];
  }

  // ---- Recipients of any kind (R-12, 3 December 2026) -----------------

  /**
   * The manager behind the repositories. Specs that build this service by
   * hand give it plain objects; there are no recipient rows in them, and the
   * tasks read exactly as they did before the table existed.
   */
  private get manager(): EntityManager | null {
    const m = (this.tasks as { manager?: EntityManager }).manager;
    return typeof m?.getRepository === 'function' ? m : null;
  }

  /** The recipient rows of these tasks — one query for a whole page. */
  private async rowsOf(
    taskIds: string[],
  ): Promise<Map<string, ElderTaskRecipient[]>> {
    const out = new Map<string, ElderTaskRecipient[]>();
    const m = this.manager;
    if (!m || taskIds.length === 0) return out;
    const rows = await m.getRepository(ElderTaskRecipient).find({
      where: { taskId: In(taskIds) },
      order: { position: 'ASC' },
    });
    for (const r of rows) {
      const list = out.get(r.taskId) ?? [];
      list.push(r);
      out.set(r.taskId, list);
    }
    return out;
  }

  /** The «Сделано» of each person on these tasks — one query. */
  async marksOf(taskIds: string[]): Promise<Map<string, ElderTaskMark[]>> {
    const out = new Map<string, ElderTaskMark[]>();
    const m = this.manager;
    if (!m || taskIds.length === 0) return out;
    const rows = await m.getRepository(ElderTaskMark).find({
      where: { taskId: In(taskIds) },
      order: { doneAt: 'ASC' },
    });
    for (const r of rows) {
      const list = out.get(r.taskId) ?? [];
      list.push(r);
      out.set(r.taskId, list);
    }
    return out;
  }

  /**
   * Named brothers of tasks read without them. Every reader that matters
   * loads them; one that did not used to reach nobody, silently.
   */
  private async namedOf(tasks: ElderTask[]): Promise<void> {
    const bare = tasks.filter((t) => t.assignees === undefined);
    const m = this.manager;
    if (bare.length === 0 || !m) return;
    const links: { task_id: string; publisher_id: string }[] = await m
      .createQueryBuilder()
      .select(['a.task_id AS task_id', 'a.publisher_id AS publisher_id'])
      .from('elder_task_assignees', 'a')
      .where('a.task_id IN (:...ids)', { ids: bare.map((t) => t.id) })
      .getRawMany();
    const ids = [...new Set(links.map((l) => l.publisher_id))];
    const cards = ids.length
      ? await this.publishers.find({ where: { id: In(ids) } })
      : [];
    const byId = new Map(cards.map((c) => [c.id, c]));
    for (const t of bare) {
      t.assignees = links
        .filter((l) => l.task_id === t.id)
        .map((l) => byId.get(l.publisher_id))
        .filter((p): p is Publisher => !!p);
    }
  }

  /**
   * Whom each task is for, recipient by recipient, and everybody it reaches.
   *
   * One shape for old and new: the named brothers, then the body the old
   * column names (committee or elders), then the rows. Each distinct
   * recipient is looked up once for the whole call — a page of forty tasks
   * for «the body» asks for the body once.
   *
   * A responsibility or a group that nobody holds today is not a task for
   * nobody: the service committee sees it, and the recipient says it is
   * vacant (R-12). Only brothers, and only those who may be given a task
   * (R-11): a sister holding a responsibility, or a brother not serving at
   * present, is not reached through it.
   */
  async resolve(
    congregationId: string,
    tasks: ElderTask[],
    /** Rows not yet stored — the form's preview; read from the table otherwise. */
    given?: Record<string, RowShape[]>,
  ): Promise<ResolvedTask[]> {
    if (tasks.length === 0) return [];
    await this.namedOf(tasks);
    const rows = given
      ? new Map(Object.entries(given))
      : await this.rowsOf(tasks.map((t) => t.id));

    const memo = new Map<string, Promise<Holders>>();
    const once = (key: string, find: () => Promise<Holders>) => {
      let p = memo.get(key);
      if (!p) {
        p = find();
        memo.set(key, p);
      }
      return p;
    };
    const committee = () =>
      once('committee', async () => ({
        people: await this.byResponsibility(
          congregationId,
          TaskAddresseesService.SERVICE_COMMITTEE,
        ),
        vacant: false,
      }));
    const coverIfEmpty = async (people: Publisher[]): Promise<Holders> =>
      people.length > 0
        ? { people, vacant: false }
        : { people: (await committee()).people, vacant: true };

    const holders = (spec: RecipientSpec): Promise<Holders> => {
      switch (spec.kind) {
        case 'service_committee':
          return committee();
        case 'body_of_elders':
          return once('body', async () => ({
            people: await this.elders(congregationId),
            vacant: false,
          }));
        case 'responsibility':
          return once(`r:${spec.responsibility}`, async () =>
            coverIfEmpty(
              mayDo(
                await this.byResponsibility(congregationId, [
                  spec.responsibility as ResponsibilityType,
                ]),
              ),
            ),
          );
        case 'service_group':
          return once(`g:${spec.serviceGroupId}`, async () => {
            const group = await this.groupOf(
              congregationId,
              spec.serviceGroupId,
            );
            // A group deleted since keeps its name and reaches nobody: it
            // is vacant, and the committee stands in.
            const living = group && !group.deletedAt ? group : null;
            const ids = [
              living?.overseerPublisherId,
              living?.assistantPublisherId,
            ].filter((x): x is string => !!x);
            const people = ids.length
              ? await this.publishers.find({
                  where: { congregationId, id: In(ids) },
                })
              : [];
            // Overseer first, then the assistant — as the group page shows.
            people.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
            return {
              ...(await coverIfEmpty(mayDo(people))),
              name: group?.name ?? null,
            };
          });
        case 'publisher':
          return Promise.resolve({ people: [spec.publisher], vacant: false });
      }
    };

    return Promise.all(
      tasks.map(async (task) => {
        const specs = recipientSpecs(
          task,
          (rows.get(task.id) ?? []) as RowShape[],
        );
        const recipients: ResolvedRecipient[] = [];
        const members: Publisher[] = [];
        const seen = new Set<string>();
        for (const spec of specs) {
          const h = await holders(spec);
          recipients.push({ ...spec, ...h, key: specKey(spec) });
          for (const p of h.people) {
            if (seen.has(p.id)) continue;
            seen.add(p.id);
            members.push(p);
          }
        }
        return { task, recipients, members };
      }),
    );
  }

  /** A group of this congregation, deleted or not; null if none. */
  private async groupOf(
    congregationId: string,
    id: string,
  ): Promise<ServiceGroup | null> {
    const m = this.manager;
    if (!m) return null;
    return m.getRepository(ServiceGroup).findOne({
      where: { id, congregationId },
      withDeleted: true,
    });
  }

  /**
   * Whom a REMINDER reaches — the same people, except when there are none.
   *
   * Kept apart from membersOf on purpose. «Whom is this task for» and «whom do
   * we wake up about it» are different questions, and answering the first with
   * the coordinator would put his name on somebody else's work.
   *
   * When even the coordinator's chair is empty, the whole body hears: an
   * unattended task falling silent is worse than one notice too many.
   */
  async remindees(task: ElderTask): Promise<Publisher[]> {
    /**
     * The group-visit task is addressed by NAME — it is their work, and the
     * list should say whose. But an appointment can change in February, and
     * then the names on a task written in May belong to a brother who no
     * longer serves. So the REMINDER asks who holds the responsibility today.
     *
     * The same split as everywhere here: whom the task is for, and whom we
     * wake about it, are two questions.
     */
    if (task.kind === 'service_overseer_visits') {
      const nowServing = await this.byResponsibility(task.congregationId, [
        ResponsibilityType.SERVICE_OVERSEER,
        ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
      ]);
      if (nowServing.length > 0) return nowServing;
    }

    // The same for «save what was sent»: the secretary's work, and whoever is
    // secretary when the reminder goes out is the one to hear about it.
    if (task.kind === 'annual_report_sent') {
      const secretary = await this.byResponsibility(task.congregationId, [
        ResponsibilityType.SECRETARY,
      ]);
      if (secretary.length > 0) return secretary;
    }

    const assigned = await this.stillToMark(task, await this.membersOf(task));
    if (assigned.length > 0) return assigned;

    const coordinators = await this.byResponsibility(
      task.congregationId,
      TaskAddresseesService.UNASSIGNED_FALLBACK,
    );
    if (coordinators.length > 0) return coordinators;
    return this.elders(task.congregationId);
  }

  /**
   * Whom to wake when each recipient marks its own part (R-12): the people
   * of the recipients not yet marked. A group that has said «Сделано» is not
   * reminded again; when every recipient has and the task is still open
   * (the body reopened it), the reminder falls to the coordinator like any
   * task nobody holds.
   */
  private async stillToMark(
    task: ElderTask,
    people: Publisher[],
  ): Promise<Publisher[]> {
    if (task.completion !== 'each') return people;
    const [resolved] = await this.resolve(task.congregationId, [task]);
    const marks = (await this.marksOf([task.id])).get(task.id) ?? [];
    const done = satisfied(
      resolved.recipients.map((r) => r.key),
      marks,
    );
    const waiting = new Set(
      resolved.recipients
        .filter((r) => !done.has(r.key))
        .flatMap((r) => r.people.map((p) => p.id)),
    );
    return people.filter((p) => waiting.has(p.id));
  }

  /**
   * Why a brother must not audit the accounts, or null when he may.
   *
   * Two of these are refusals and one is a caution, and the difference is
   * Lionel's: the secretary and the accounts servant are barred outright,
   * while «not the same brother twice running» is advice, because sometimes
   * there is nobody else to ask. The app says so and lets the body decide —
   * the same shape as every other warning here.
   */
  async auditObjection(
    congregationId: string,
    publisherId: string,
  ): Promise<'isSecretary' | 'keepsAccounts' | 'didPrevious' | null> {
    const card = await this.publishers.findOne({
      where: { id: publisherId, congregationId },
    });
    if (!card?.userId) return null;

    const held = await this.responsibilities.find({
      where: {
        congregationId,
        userId: card.userId,
        type: In([
          ResponsibilityType.SECRETARY,
          ResponsibilityType.ACCOUNTS_SERVANT,
        ]),
      },
    });
    if (held.some((r) => r.type === ResponsibilityType.SECRETARY)) {
      return 'isSecretary';
    }
    if (held.some((r) => r.type === ResponsibilityType.ACCOUNTS_SERVANT)) {
      return 'keepsAccounts';
    }

    // One previous check, not two: the rule speaks of consecutive audits.
    const previous = await this.tasks.findOne({
      where: { congregationId, kind: 'accounts_audit', kindPeriod: Not('') },
      order: { kindPeriod: 'DESC' },
      relations: { assignees: true },
    });
    const didPrevious = previous?.assignees?.some((p) => p.id === publisherId);
    return didPrevious ? 'didPrevious' : null;
  }
}

/** A recipient row as the resolver needs it. */
export type RowShape = Pick<
  ElderTaskRecipient,
  'kind' | 'responsibilityType' | 'serviceGroupId'
>;

/** Whom a task is for, before anybody is looked up. */
export type RecipientSpec =
  | { kind: 'publisher'; publisher: Publisher }
  | { kind: 'responsibility'; responsibility: string }
  | { kind: 'service_group'; serviceGroupId: string }
  | { kind: 'service_committee' }
  | { kind: 'body_of_elders' };

interface Holders {
  people: Publisher[];
  /** Nobody holds it today: the committee stands in (R-12). */
  vacant: boolean;
  /** A group's name, for the screens. */
  name?: string | null;
}

export type ResolvedRecipient = RecipientSpec &
  Holders & {
    /** «p:<card>», «r:<type>», «g:<group>», or the body's own name. */
    key: string;
  };

/** A recipient as one key — what a mark is made for. */
export function specKey(spec: RecipientSpec): string {
  switch (spec.kind) {
    case 'publisher':
      return `p:${spec.publisher.id}`;
    case 'responsibility':
      return `r:${spec.responsibility}`;
    case 'service_group':
      return `g:${spec.serviceGroupId}`;
    default:
      return spec.kind;
  }
}

export interface ResolvedTask {
  task: ElderTask;
  recipients: ResolvedRecipient[];
  /** Everybody it reaches, once each, in the order of the recipients. */
  members: Publisher[];
}

/**
 * Only brothers who may be given a task (R-11): a sister holding a
 * responsibility, a card taken off the list, or a brother not serving at
 * present is not reached through an office.
 */
function mayDo(people: Publisher[]): Publisher[] {
  return people.filter(
    (p) => p.gender === Gender.BROTHER && !p.removedAt && !isInactive(p),
  );
}

/**
 * A task's recipients in the order they are shown: the named brothers, then
 * the body the old column names, then the rows. A body named by both the old
 * column and a row is one recipient.
 */
export function recipientSpecs(
  task: Pick<ElderTask, 'assigneeKind' | 'assignees'>,
  rows: Pick<
    ElderTaskRecipient,
    'kind' | 'responsibilityType' | 'serviceGroupId'
  >[],
): RecipientSpec[] {
  const out: RecipientSpec[] = (task.assignees ?? []).map((publisher) => ({
    kind: 'publisher' as const,
    publisher,
  }));
  const seen = new Set<string>();
  const add = (spec: RecipientSpec, key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(spec);
  };
  if (task.assigneeKind === 'service_committee') {
    add({ kind: 'service_committee' }, 'service_committee');
  }
  if (task.assigneeKind === 'body_of_elders') {
    add({ kind: 'body_of_elders' }, 'body_of_elders');
  }
  for (const r of rows) {
    const kind: TaskRecipientKind = r.kind;
    if (kind === 'responsibility' && r.responsibilityType) {
      add(
        { kind, responsibility: r.responsibilityType },
        `r:${r.responsibilityType}`,
      );
    } else if (kind === 'service_group' && r.serviceGroupId) {
      add({ kind, serviceGroupId: r.serviceGroupId }, `g:${r.serviceGroupId}`);
    } else if (kind === 'service_committee' || kind === 'body_of_elders') {
      add({ kind }, kind);
    }
  }
  return out;
}

/**
 * Which of these recipients are marked done — the one rule every reader
 * uses (R-12).
 *
 * A recipient is marked by a mark under its own key. A brother named by
 * himself is also marked by a mark of his under another «p:» key: only he
 * can make a «p:» mark, and a card merge moves his marks to the kept card
 * but cannot rewrite the old card's id inside the key (review, 4 December
 * 2026).
 */
export function satisfied(
  keys: string[],
  marks: { recipientKey: string; publisherId: string | null }[],
): Set<string> {
  const own = new Set(marks.map((x) => x.recipientKey));
  const byPerson = new Set(
    marks
      .filter((x) => x.recipientKey.startsWith('p:') && x.publisherId)
      .map((x) => `p:${x.publisherId}`),
  );
  return new Set(keys.filter((k) => own.has(k) || byPerson.has(k)));
}
