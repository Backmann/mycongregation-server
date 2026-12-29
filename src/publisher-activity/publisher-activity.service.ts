import { Injectable } from '@nestjs/common';
import { CLOSING_PRAYER_PART, closingPrayerOf } from '../common/closing-prayer';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, Not, Repository } from 'typeorm';
import { AssignmentStatus } from '../common/enums/assignment-status.enum';
import { Assignment } from '../entities/assignment.entity';
import { Duty } from '../entities/duty.entity';
import { Publisher } from '../entities/publisher.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { SPECIAL_MEETING_TYPE, addDaysISO } from '../common/week-rules';
import { mondayOf } from '../common/week';
import { PublisherStatus } from '../common/enums/publisher-status.enum';

export interface ActivityItem {
  weekStartDate: string;
  eventType: string;
  kind: 'part' | 'duty';
  // part
  partKey?: string;
  partTitle?: string | null;
  role?: 'primary' | 'assistant';
  /** The part itself — so a picker can tell «this part» from «another one». */
  assignmentId?: string;
  /** Who was on the part with him (the other side of the pair), if anyone. */
  partnerId?: string | null;
  // duty
  dutyType?: string;
  slotIndex?: number;
  customLabel?: string | null;
}

export interface PublisherActivity {
  publisherId: string;
  items: ActivityItem[];
}

export interface PartSuggestion {
  publisherId: string;
  /** Last week (strictly before the target week) they led one of the parts. */
  lastPrimaryAt: string | null;
  /** Last week they assisted on one of the parts. */
  lastAssistantAt: string | null;
  /** Most recent distinct assistants when they led (newest first, max 3). */
  recentAssistants: { publisherId: string; weekStartDate: string }[];
}

@Injectable()
export class PublisherActivityService {
  constructor(
    @InjectRepository(Assignment)
    private readonly assignmentRepo: Repository<Assignment>,
    @InjectRepository(Duty)
    private readonly dutyRepo: Repository<Duty>,
    @InjectRepository(Publisher)
    private readonly publisherRepo: Repository<Publisher>,
    @InjectRepository(SpecialEvent)
    private readonly specialEventRepo: Repository<SpecialEvent>,
  ) {}

  /**
   * Per-publisher list of their program parts (as primary or assistant) and
   * duties for the current week plus `weeks` prior weeks. One query each; the
   * app formats the labels (i18n) and splits "today" vs recent client-side.
   */
  async getActivity(
    congregationId: string,
    weekStart: string,
    weeks = 4,
    ahead = 0,
    /** False: the reader sees the published programme only, as everywhere. */
    drafts = true,
  ): Promise<PublisherActivity[]> {
    const start = new Date(`${weekStart}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - weeks * 7);
    const from = start.toISOString().slice(0, 10);
    // The weeks already planned count too (programme picker, 20 November
    // 2026): the live programme is filled 11 weeks ahead, and a brother with
    // a part in three weeks is no free brother.
    const end = new Date(`${weekStart}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + ahead * 7);
    const to = end.toISOString().slice(0, 10);

    const [assignments, duties] = await Promise.all([
      this.assignmentRepo.find({
        where: {
          congregationId,
          weekStartDate: Between(from, to),
          // A cancelled part was never given: it is nobody's history. A
          // reader who may not see drafts sees what was sent out only.
          status: drafts
            ? Not(AssignmentStatus.CANCELLED)
            : AssignmentStatus.PUBLISHED,
        },
      }),
      this.dutyRepo.find({
        where: { congregationId, weekStartDate: Between(from, to) },
      }),
    ]);

    const map = new Map<string, ActivityItem[]>();
    const push = (publisherId: string | null, item: ActivityItem) => {
      if (!publisherId) return;
      const arr = map.get(publisherId) ?? [];
      arr.push(item);
      map.set(publisherId, arr);
    };

    for (const a of assignments) {
      const base = {
        weekStartDate: a.weekStartDate,
        eventType: a.eventType as string,
        kind: 'part' as const,
        partKey: a.partKey,
        partTitle: a.partTitle,
        assignmentId: a.id,
      };
      push(a.publisherId, {
        ...base,
        role: 'primary',
        partnerId: a.assistantPublisherId ?? null,
      });
      push(a.assistantPublisherId, {
        ...base,
        role: 'assistant',
        partnerId: a.publisherId ?? null,
      });
    }
    // A place of a Memorial or a special meeting counts only while the
    // meeting is there: a removed one keeps its places for its way back,
    // but nobody held them (review of R-12, 11 December 2026).
    const sheetDuties = duties.filter(
      (d) => d.eventType === 'memorial' || d.eventType === 'special',
    );
    const held = new Set<string>();
    if (sheetDuties.length > 0) {
      const events = await this.specialEventRepo.find({
        where: {
          congregationId,
          type: In(['memorial', SPECIAL_MEETING_TYPE]),
          date: Between(from, addDaysISO(to, 6)),
        },
        select: { id: true, type: true, date: true },
      });
      for (const e of events) {
        const kind = e.type === SPECIAL_MEETING_TYPE ? 'special' : 'memorial';
        held.add(`${kind}:${mondayOf(e.date)}`);
      }
    }
    for (const d of duties) {
      if (
        (d.eventType === 'memorial' || d.eventType === 'special') &&
        !held.has(`${d.eventType}:${d.weekStartDate}`)
      ) {
        continue;
      }
      push(d.publisherId, {
        weekStartDate: d.weekStartDate,
        eventType: d.eventType as string,
        kind: 'duty',
        dutyType: d.dutyType,
        slotIndex: d.slotIndex,
        customLabel: d.customLabel,
      });
    }

    return Array.from(map.entries()).map(([publisherId, items]) => ({
      publisherId,
      items,
    }));
  }

  /**
   * Per-publisher history for a set of equivalent part keys, used to rank
   * assignment suggestions. Looks back `weeks` weeks (default 26) strictly
   * before the target week, so "last did this part" reflects genuinely
   * prior occurrences. Part-key equivalence (e.g. the apply-yourself
   * family) is decided by the client, which passes the full key list.
   */
  async getSuggestions(
    congregationId: string,
    weekStart: string,
    partKeys: string[],
    weeks = 26,
    drafts = true,
  ): Promise<PartSuggestion[]> {
    if (partKeys.length === 0) return [];
    const start = new Date(`${weekStart}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - weeks * 7);
    const from = start.toISOString().slice(0, 10);

    const rows = await this.assignmentRepo.find({
      where: {
        congregationId,
        weekStartDate: Between(from, weekStart),
        status: drafts
          ? Not(AssignmentStatus.CANCELLED)
          : AssignmentStatus.PUBLISHED,
      },
    });

    const keys = new Set(partKeys);
    const map = new Map<string, PartSuggestion>();
    const entry = (publisherId: string): PartSuggestion => {
      let e = map.get(publisherId);
      if (!e) {
        e = {
          publisherId,
          lastPrimaryAt: null,
          lastAssistantAt: null,
          recentAssistants: [],
        };
        map.set(publisherId, e);
      }
      return e;
    };

    for (const a of rows) {
      if (!keys.has(a.partKey)) continue;
      if (String(a.status) === 'cancelled') continue;
      if (a.weekStartDate >= weekStart) continue;
      // The guest stayed and prayed: the second brother did not (R-87).
      if (a.partKey === CLOSING_PRAYER_PART && a.speakerStays === true) {
        const c = closingPrayerOf(
          rows.filter(
            (r) =>
              r.weekStartDate === a.weekStartDate &&
              r.eventType === a.eventType,
          ),
        );
        if (c?.who === 'guest' && c.stays === true) continue;
      }
      if (a.publisherId) {
        const e = entry(a.publisherId);
        if (!e.lastPrimaryAt || a.weekStartDate > e.lastPrimaryAt) {
          e.lastPrimaryAt = a.weekStartDate;
        }
        if (a.assistantPublisherId) {
          e.recentAssistants.push({
            publisherId: a.assistantPublisherId,
            weekStartDate: a.weekStartDate,
          });
        }
      }
      if (a.assistantPublisherId) {
        const e = entry(a.assistantPublisherId);
        if (!e.lastAssistantAt || a.weekStartDate > e.lastAssistantAt) {
          e.lastAssistantAt = a.weekStartDate;
        }
      }
    }

    for (const e of map.values()) {
      e.recentAssistants.sort((x, y) =>
        y.weekStartDate.localeCompare(x.weekStartDate),
      );
      const seen = new Set<string>();
      e.recentAssistants = e.recentAssistants
        .filter((r) => {
          if (seen.has(r.publisherId)) return false;
          seen.add(r.publisherId);
          return true;
        })
        .slice(0, 3);
    }

    // Nobody inactive is offered for a part (1 November 2026): the list is
    // open to every member, and an inactive brother with parts in the last
    // half year would otherwise still be ranked — and so be put forward.
    const inactive = new Set(
      (
        await this.publisherRepo.find({
          where: { congregationId, status: PublisherStatus.INACTIVE },
          select: { id: true },
        })
      ).map((p) => p.id),
    );
    return Array.from(map.values())
      .filter((e) => !inactive.has(e.publisherId))
      .map((e) => ({
        ...e,
        recentAssistants: e.recentAssistants.filter(
          (r) => !inactive.has(r.publisherId),
        ),
      }));
  }
}
