import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { Congregation } from '../entities/congregation.entity';
import { ElderTask } from '../entities/elder-task.entity';
import { ElderTaskCalendarLog } from '../entities/elder-task-calendar-log.entity';
import { Publisher } from '../entities/publisher.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { CongregationClock } from '../common/congregation-clock.service';
import { addDaysISO } from '../common/week-rules';
import { TaskRemindersService } from './task-reminders.service';

const KIND = 'memorial_campaign' as const;
/** Raised this many days before the Memorial… */
export const MEMORIAL_CAMPAIGN_FROM_DAYS = 42;
/** …and due this many days before it (Memorial R-04, R-40). */
export const MEMORIAL_CAMPAIGN_DUE_DAYS = 21;

/**
 * A campaign of the congregation that is this Memorial's: one that begins
 * within the six weeks before it, up to its own day. (A campaign before a
 * summer convention is months away and is never taken for it.)
 */
export function campaignFor(
  memorialDate: string,
  campaigns: { date: string; endDate?: string | null }[],
): boolean {
  const from = addDaysISO(memorialDate, -MEMORIAL_CAMPAIGN_FROM_DAYS);
  // Any campaign that RUNS in the six weeks up to the evening — not only one
  // that begins in them: one begun seven weeks before and still going is the
  // Memorial's campaign too (review of 29 November).
  return campaigns.some(
    (c) => c.date <= memorialDate && (c.endDate ?? c.date) >= from,
  );
}

/**
 * «Кампания приглашения на Вечерю» (Memorial R-40, 29 November 2026).
 *
 * The campaign has only to be created: once it is an event, the app itself
 * tells everybody and reminds them the day before it begins. Lest it be
 * forgotten, the service overseer and his assistant (or, with none, the body
 * coordinator) get a task six weeks before the Memorial, due three
 * weeks before. It is not raised when the campaign is already there, closes
 * itself once it is, and opens again if the campaign is taken away; it goes
 * when the Memorial is moved or deleted (and comes back for the new day if
 * still needed) or its evening passes with no campaign. One closed by hand
 * stays closed. Period: the Memorial's date. No other notice is added.
 */
@Injectable()
export class MemorialCampaignService {
  private readonly logger = new Logger(MemorialCampaignService.name);

  constructor(
    @InjectRepository(Congregation)
    private readonly congregations: Repository<Congregation>,
    @InjectRepository(ElderTask)
    private readonly tasks: Repository<ElderTask>,
    @InjectRepository(ElderTaskCalendarLog)
    private readonly log: Repository<ElderTaskCalendarLog>,
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    @InjectRepository(Responsibility)
    private readonly responsibilities: Repository<Responsibility>,
    private readonly clock: CongregationClock,
    private readonly reminders: TaskRemindersService,
  ) {}

  private events(): Repository<SpecialEvent> {
    return this.tasks.manager.getRepository(SpecialEvent);
  }

  async syncAll(): Promise<number> {
    const congregations = await this.congregations.find({
      select: { id: true },
    });
    let changed = 0;
    for (const c of congregations) {
      try {
        changed += await this.sync(c.id);
      } catch (e) {
        this.logger.error(
          `memorial-campaign failed for ${c.id}: ${(e as Error)?.constructor?.name}`,
        );
      }
    }
    return changed;
  }

  async sync(congregationId: string): Promise<number> {
    const today = await this.clock.todayFor(congregationId);
    let changed = 0;
    const [memorials, campaigns] = await Promise.all([
      this.events().find({
        where: { congregationId, type: 'memorial', deletedAt: IsNull() },
      }),
      this.events().find({
        where: { congregationId, type: 'campaign', deletedAt: IsNull() },
        select: { id: true, date: true, endDate: true },
      }),
    ]);
    const byDate = new Map(memorials.map((m) => [m.date, m]));
    const has = (date: string) => campaignFor(date, campaigns);

    // What the app raised: done when the campaign came, gone with its day.
    const raised = await this.tasks.find({
      where: { congregationId, kind: KIND, createdById: IsNull() },
    });
    for (const t of raised) {
      const m = t.kindPeriod ? byDate.get(t.kindPeriod) : undefined;
      if (!m) {
        // Moved or deleted: an open one nobody closed goes with its line, so
        // the new day can raise its own.
        if (t.status === 'open') {
          await this.tasks.delete(t.id);
          if (t.kindPeriod) {
            await this.log.delete({
              congregationId,
              kind: KIND,
              period: t.kindPeriod,
            });
          }
          changed += 1;
        }
        continue;
      }
      // Its evening came and went with no campaign: nothing left to do, and
      // «done» would say it was done — it goes.
      if (t.status === 'open' && m.date < today) {
        await this.tasks.delete(t.id);
        changed += 1;
        continue;
      }
      if (t.status === 'open' && has(m.date)) {
        await this.tasks.update(t.id, {
          status: 'done',
          doneAt: new Date(),
          doneById: null,
        });
        changed += 1;
        continue;
      }
      // Closed by the app and the campaign taken away again: it opens again.
      // One an elder closed stays closed.
      if (
        t.status === 'done' &&
        !t.doneById &&
        !has(m.date) &&
        m.date >= today
      ) {
        await this.tasks.update(t.id, {
          status: 'open',
          doneAt: null,
          doneById: null,
        });
        changed += 1;
      }
    }

    for (const m of memorials) {
      if (has(m.date)) continue;
      if (m.date < today) continue;
      if (addDaysISO(m.date, -MEMORIAL_CAMPAIGN_FROM_DAYS) > today) continue;
      const offered = await this.log.findOne({
        where: { congregationId, kind: KIND, period: m.date },
      });
      if (offered) continue;
      const due = addDaysISO(m.date, -MEMORIAL_CAMPAIGN_DUE_DAYS);
      const task = await this.tasks.save(
        this.tasks.create({
          congregationId,
          // A placeholder: the reader's own app writes the words from `kind`.
          title: KIND,
          details: null,
          area: 'organisation',
          assigneeKind: 'people',
          assignees: await this.keepers(congregationId),
          dueDate: due < today ? today : due,
          kind: KIND,
          kindPeriod: m.date,
          status: 'open',
          createdById: null,
        }),
      );
      task.assigneePublisherId = task.assignees[0]?.id ?? null;
      await this.tasks.save(task);
      await this.log
        .createQueryBuilder()
        .insert()
        .values({ congregationId, kind: KIND, period: m.date })
        .orIgnore()
        .execute();
      await this.reminders
        .announceAssignment(task)
        .catch((e: unknown) =>
          this.logger.warn(
            `memorial-campaign notice failed: ${(e as Error)?.constructor?.name}`,
          ),
        );
      changed += 1;
    }
    return changed;
  }

  /**
   * Who arranges the congregation's ministry: the service overseer and his
   * assistant. With neither appointed, the body coordinator — so the task is
   * never nobody's.
   */
  private async keepers(congregationId: string): Promise<Publisher[]> {
    for (const types of [
      [
        ResponsibilityType.SERVICE_OVERSEER,
        ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
      ],
      // The coordinator alone: his assistant may not make a campaign (the
      // server refuses him), and a task one cannot do is no help.
      [ResponsibilityType.BODY_COORDINATOR],
    ]) {
      const held = await this.responsibilities.find({
        where: { congregationId, type: In(types) },
      });
      const userIds = held.map((r) => r.userId).filter(Boolean) as string[];
      if (!userIds.length) continue;
      const found = await this.publishers.find({
        where: { congregationId, userId: In(userIds), removedAt: IsNull() },
      });
      if (found.length) return found;
    }
    return [];
  }
}
