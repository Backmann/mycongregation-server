import type { EntityManager, EntityTarget, ObjectLiteral } from 'typeorm';
import { In } from 'typeorm';
import type { AuditLog } from '../entities/audit-log.entity';
import type { JournalContext } from './journal.service';
import { Absence } from '../entities/absence.entity';
import { AuxiliaryPioneer } from '../entities/auxiliary-pioneer.entity';
import { CartLocation } from '../entities/cart-location.entity';
import { CircuitOverseer } from '../entities/circuit-overseer.entity';
import { CoVisitItem } from '../entities/co-visit-item.entity';
import { EldersMeeting } from '../entities/elders-meeting.entity';
import { ExternalCongregation } from '../entities/external-congregation.entity';
import { AuxPioneerApplication } from '../entities/aux-pioneer-application.entity';
import { LocalNeedsTopic } from '../entities/local-needs-topic.entity';
import { Hall } from '../entities/hall.entity';
import { MeetingAnnouncement } from '../entities/meeting-announcement.entity';
import { MemorialItem } from '../entities/memorial-item.entity';
import { PioneerMeeting } from '../entities/pioneer-meeting.entity';
import { PioneerSchool } from '../entities/pioneer-school.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { ServiceReport } from '../entities/service-report.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { TalkExchange } from '../entities/talk-exchange.entity';
import { Territory } from '../entities/territory.entity';
import { PioneerSchoolHelper } from '../entities/pioneer-school-helper.entity';
import { PublicTalk } from '../entities/public-talk.entity';
import { Song } from '../entities/song.entity';
import { TerritoryAssignment } from '../entities/territory-assignment.entity';
import { VisitingSpeaker } from '../entities/visiting-speaker.entity';

/**
 * WHOM and WHAT an entry is about, for the kinds that did not say (journal
 * R-03, 28 December 2026). 190 of the 221 changed cards read «changed ·
 * Publishers» and named nobody: whose card it was stood in `entity_id`, and
 * nothing looked there.
 *
 * Read from the record as it is now, never written back: the journal's rows
 * stay as they were made (R-01).
 */
export interface JournalAbout {
  /** The person, when the entry itself names none. A card's or account's id. */
  personId?: string | null;
  context?: JournalContext;
}

type Row = Record<string, unknown>;
const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;
const day = (v: unknown): string | undefined =>
  v instanceof Date ? v.toISOString().slice(0, 10) : text(v)?.slice(0, 10);
const join = (...v: unknown[]): string | undefined =>
  v.map(text).filter(Boolean).join(' ') || undefined;
const titled = (field: string) => (r: Row) => ({
  context: { title: text(r[field]) },
});

/** «№ 12. …», as the lists show a song and a talk. */
const numbered = (entity: EntityTarget<ObjectLiteral>) => ({
  entity,
  fields: ['number', 'title'],
  read: (r: Row) => ({
    context: { title: join(`№ ${String(r.number)}.`, r.title) },
  }),
});

interface Reader {
  entity: EntityTarget<ObjectLiteral>;
  fields: string[];
  read: (r: Row) => JournalAbout;
  /** One catalogue for every congregation: its rows name none. */
  shared?: boolean;
}

/** A kind joins with one line here. Only what the journal already may say. */
const READERS: Record<string, Reader> = {
  service_report: {
    entity: ServiceReport,
    fields: ['publisherId', 'reportMonth'],
    read: (r) => ({
      personId: text(r.publisherId),
      context: { month: day(r.reportMonth)?.slice(0, 7) },
    }),
  },
  absence: {
    entity: Absence,
    fields: ['publisherId', 'startDate'],
    read: (r) => ({
      personId: text(r.publisherId),
      context: { date: day(r.startDate) },
    }),
  },
  auxiliary_pioneer: {
    entity: AuxiliaryPioneer,
    fields: ['publisherId', 'startMonth'],
    read: (r) => ({
      personId: text(r.publisherId),
      context: { month: day(r.startMonth)?.slice(0, 7) },
    }),
  },
  talk_exchange: {
    entity: TalkExchange,
    fields: ['date', 'speakerName'],
    read: (r) => ({
      context: { date: day(r.date), title: text(r.speakerName) },
    }),
  },
  special_event: {
    entity: SpecialEvent,
    fields: ['date', 'title'],
    read: (r) => ({ context: { date: day(r.date), title: text(r.title) } }),
  },
  visiting_speaker: {
    entity: VisitingSpeaker,
    fields: ['firstName', 'lastName'],
    read: (r) => ({ context: { title: join(r.lastName, r.firstName) } }),
  },
  circuit_overseer: {
    entity: CircuitOverseer,
    fields: ['firstName', 'lastName'],
    read: (r) => ({ context: { title: join(r.lastName, r.firstName) } }),
  },
  external_congregation: {
    entity: ExternalCongregation,
    fields: ['name'],
    read: titled('name'),
  },
  aux_application: {
    entity: AuxPioneerApplication,
    fields: ['publisherId'],
    read: (r) => ({ personId: text(r.publisherId) }),
  },
  local_need: {
    entity: LocalNeedsTopic,
    fields: ['title'],
    read: titled('title'),
  },
  hall: { entity: Hall, fields: ['name'], read: titled('name') },
  song: { ...numbered(Song), shared: true },
  public_talk_catalog: { ...numbered(PublicTalk), shared: true },
  pioneer_school_helper: {
    entity: PioneerSchoolHelper,
    fields: ['firstName', 'lastName', 'publisherId'],
    read: (r) => ({
      personId: text(r.publisherId),
      context: { title: join(r.lastName, r.firstName) },
    }),
  },
  cart_location: {
    entity: CartLocation,
    fields: ['name'],
    read: titled('name'),
  },
  service_group: {
    entity: ServiceGroup,
    fields: ['name'],
    read: titled('name'),
  },
  memorial_item: {
    entity: MemorialItem,
    fields: ['label'],
    read: titled('label'),
  },
  co_visit_item: {
    entity: CoVisitItem,
    fields: ['itemDate', 'placeText', 'kind'],
    // A shepherding call's place is somebody's home: kept out of the journal
    // where it is written (co-visit-items), so out of here as well.
    read: (r) => ({
      context: {
        date: day(r.itemDate),
        title: r.kind === 'pastoral' ? undefined : text(r.placeText),
      },
    }),
  },
  meeting_announcement: {
    entity: MeetingAnnouncement,
    // Its words stay out: the journal is read by more than the platform.
    fields: ['weekStartDate', 'eventType'],
    read: (r) => ({
      context: { date: day(r.weekStartDate), eventType: text(r.eventType) },
    }),
  },
  pioneer_school: {
    entity: PioneerSchool,
    fields: ['startDate', 'title'],
    read: (r) => ({
      context: { date: day(r.startDate), title: text(r.title) },
    }),
  },
  pioneer_meeting: {
    entity: PioneerMeeting,
    fields: ['date'],
    read: (r) => ({ context: { date: day(r.date) } }),
  },
  elders_meeting: {
    entity: EldersMeeting,
    fields: ['date'],
    read: (r) => ({ context: { date: day(r.date) } }),
  },
};

/** Kinds written under two names over the years, read under one. */
export const kindOf = (entityType: string): string =>
  entityType === 'servicereport' ? 'service_report' : entityType;

const WORKED: ReadonlySet<string> = new Set([
  'territory',
  'territory_assignment',
]);

export async function aboutFor(
  manager: EntityManager | undefined,
  tenantId: string,
  rows: AuditLog[],
): Promise<Map<string, JournalAbout>> {
  const out = new Map<string, JournalAbout>();
  const idsOf = new Map<string, Set<string>>();
  for (const row of rows) {
    const kind = kindOf(row.entityType);
    // The entry IS a card or an account: whose, is its own id.
    if (kind === 'publisher' || kind === 'user') {
      // A line over the whole section (a map looked at) is about nobody.
      if (row.entityId !== row.congregationId) {
        out.set(row.id, { personId: row.entityId });
      }
      continue;
    }
    if (!READERS[kind] && !WORKED.has(kind)) continue;
    const set = idsOf.get(kind) ?? new Set<string>();
    set.add(row.entityId);
    idsOf.set(kind, set);
  }
  if (idsOf.size === 0 || typeof manager?.getRepository !== 'function') {
    return out;
  }

  const byEntity = new Map<string, JournalAbout>();
  const load = async (
    entity: EntityTarget<ObjectLiteral>,
    fields: string[],
    ids: string[],
    shared = false,
  ): Promise<Row[]> => {
    if (ids.length === 0) return [];
    return manager.getRepository(entity).find({
      where: {
        ...(shared ? {} : { congregationId: tenantId }),
        id: In(ids),
      },
      select: Object.fromEntries(['id', ...fields].map((f) => [f, true])),
      // What was deleted is asked about most of all.
      withDeleted: true,
    });
  };
  await Promise.all(
    [...idsOf]
      .filter(([kind]) => READERS[kind])
      .map(async ([kind, ids]) => {
        const { entity, fields, read, shared } = READERS[kind];
        for (const r of await load(entity, fields, [...ids], shared)) {
          byEntity.set(`${kind}:${r.id as string}`, read(r));
        }
      }),
  );

  // A territory by its number, a line of its card also by who held it.
  const lines = await load(
    TerritoryAssignment,
    ['territoryId', 'publisherId'],
    [...(idsOf.get('territory_assignment') ?? [])],
  );
  const numbers = new Map(
    (
      await load(
        Territory,
        ['number'],
        [
          ...new Set([
            ...(idsOf.get('territory') ?? []),
            ...lines.map((l) => l.territoryId as string),
          ]),
        ],
      )
    ).map((r) => [r.id as string, text(r.number)]),
  );
  for (const id of idsOf.get('territory') ?? []) {
    const n = numbers.get(id);
    if (n) byEntity.set(`territory:${id}`, { context: { title: `№ ${n}` } });
  }
  for (const l of lines) {
    const n = numbers.get(l.territoryId as string);
    byEntity.set(`territory_assignment:${l.id as string}`, {
      personId: text(l.publisherId),
      context: n ? { title: `№ ${n}` } : undefined,
    });
  }

  for (const row of rows) {
    const about = byEntity.get(`${kindOf(row.entityType)}:${row.entityId}`);
    if (!about) continue;
    // Most territory lines carry their number already: not said twice.
    const told =
      WORKED.has(row.entityType) && !!row.afterJson?.includes('"number"');
    out.set(row.id, told ? { personId: about.personId } : about);
  }
  return out;
}
