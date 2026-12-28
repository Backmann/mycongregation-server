import { ConductLive } from '../entities/conduct-live.entity';
import { ConductRun } from '../entities/conduct-run.entity';
import { MeetingSettings } from '../entities/meeting-settings.entity';
import { CartLocation } from '../entities/cart-location.entity';
import { CircuitOverseer } from '../entities/circuit-overseer.entity';
import { Hall } from '../entities/hall.entity';
import { IsNull } from 'typeorm';
import type {
  DataSource,
  EntityTarget,
  FindOperator,
  ObjectLiteral,
} from 'typeorm';
import { Absence } from '../entities/absence.entity';
import { Assignment } from '../entities/assignment.entity';
import { AssignmentNotice } from '../entities/assignment-notice.entity';
import { AuxPioneerApplication } from '../entities/aux-pioneer-application.entity';
import { AuxiliaryPioneer } from '../entities/auxiliary-pioneer.entity';
import { CartWeek } from '../entities/cart-week.entity';
import { CleaningAssignment } from '../entities/cleaning-assignment.entity';
import { CoVisitItem } from '../entities/co-visit-item.entity';
import { ElderTask } from '../entities/elder-task.entity';
import { PioneerSpell } from '../entities/pioneer-spell.entity';
import { TerritoryNoCall } from '../entities/territory-no-call.entity';
import { Duty } from '../entities/duty.entity';
import { ExternalCongregation } from '../entities/external-congregation.entity';
import { FieldServiceMeeting } from '../entities/field-service-meeting.entity';
import { FieldServiceRemovedDay } from '../entities/field-service-removed-day.entity';
import { LocalNeedsTopic } from '../entities/local-needs-topic.entity';
import { MeetingAttendance } from '../entities/meeting-attendance.entity';
import { MemorialItem } from '../entities/memorial-item.entity';
import { PioneerMeeting } from '../entities/pioneer-meeting.entity';
import { PioneerSchool } from '../entities/pioneer-school.entity';
import { PioneerSchoolHelper } from '../entities/pioneer-school-helper.entity';
import { ProgrammeNotice } from '../entities/programme-notice.entity';
import { Publisher } from '../entities/publisher.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { ServiceReport } from '../entities/service-report.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { TalkExchange } from '../entities/talk-exchange.entity';
import { TerritoryRequest } from '../entities/territory-request.entity';
import { TerritoryAssignment } from '../entities/territory-assignment.entity';
import { TerritoryBusiness } from '../entities/territory-business.entity';
import { TerritorySplit } from '../entities/territory-split.entity';
import { TerritoryRecutProposal } from '../entities/territory-recut.entity';
import {
  anonymiseNamesBefore,
  countLinesBefore,
  countNamedLinesBefore,
  deleteLinesBefore,
  countClosedRequestsBefore,
  deleteClosedRequestsBefore,
  requestsKeptFrom,
  linesKeptFrom,
  namesKeptFrom,
} from '../territories/territory-retention';
import { User } from '../entities/user.entity';
import { MeetingAnnouncement } from '../entities/meeting-announcement.entity';
import { keptFromWeek } from '../announcements/announcement-rights';
import { VisitingSpeaker } from '../entities/visiting-speaker.entity';

/**
 * How long the server keeps what it keeps (decided 31 October 2026).
 *
 * The periods come from the branch's supplement to «Shepherd the Flock»
 * (sfga-U Ge 9/25, §19) where it names one, and from Lionel's decisions
 * where it says «do not keep» but the app needs a short memory to work:
 * assignment history is kept twelve months so the next part still goes to
 * the one who has waited longest.
 *
 * This list is the ONE place a period lives. Each rule says what it removes,
 * which line of the supplement or which decision stands behind it, and from
 * which date on. Records that will leave the server altogether (S-21, the
 * elders' meetings) are not here: they move to the elders' own devices.
 *
 * A rule begins by only COUNTING (RetentionService.preview) and is switched
 * on, one by one, once its counts have been looked at on the live data.
 */
export type RetentionKeep = { months?: number; days?: number };

export interface DatedRule {
  kind: 'dated';
  key: string;
  /** Plain words for the preview screen and the night log. */
  what: string;
  /** The supplement's line or the decision this rests on. */
  basis: string;
  entity: EntityTarget<ObjectLiteral>;
  /** Property holding the record's own date (a 'YYYY-MM-DD' column). */
  column: string;
  keep: RetentionKeep;
  /** Extra condition, as a property → value pair. */
  only?: Record<string, string>;
  /**
   * A row whose `column` is empty is dated by this property instead (an
   * absence without an end is one day long: it ends on its start).
   */
  emptyMeans?: string;
  /** Rows that leave with this one through ON DELETE CASCADE. */
  cascades?: string[];
  /**
   * Switched on: removed every night, not only counted (R-20, 28 November
   * 2026: switched on one by one, each once its counts were seen).
   */
  on?: true;
}

export interface SoftDeletedRule {
  kind: 'soft-deleted';
  key: string;
  what: string;
  basis: string;
  entity: EntityTarget<ObjectLiteral>;
  keep: RetentionKeep;
  /**
   * Why erasing may fail and must be looked at first — a foreign key that
   * RESTRICTs, or rows that reference this one and would lose their name.
   */
  caution?: string;
  /**
   * What still holds the row, whatever its age: the row stays while this
   * says so (property → operator, joined with AND to the age).
   */
  keepWhile?: Record<string, FindOperator<unknown>>;
  /**
   * The ids still held by living rows, read in plain SQL with the tables
   * named: they stay whatever their age.
   */
  heldIds?: (ds: DataSource, congregationId: string) => Promise<string[]>;
  /** Plain words for what keepWhile keeps, for the preview. */
  kept?: string;
  /** Switched on: erased every night (R-20), see DatedRule.on. */
  on?: true;
}

/**
 * A rule whose date is not one column and whose period is not a plain count
 * of months (12 November 2026: the S-13 keeps by service years, and a line
 * ends on whichever of two days it ended). It also says what removal will do:
 * clear a name and keep the record, or take the record away.
 */
export interface CountedRule {
  kind: 'counted';
  key: string;
  what: string;
  basis: string;
  entity: EntityTarget<ObjectLiteral>;
  does: 'anonymise' | 'delete';
  /** The first day still kept, seen from the congregation's today. */
  keptFrom: (today: string) => string;
  count: (
    ds: DataSource,
    congregationId: string,
    before: string,
  ) => Promise<number>;
  /**
   * Switched on: what it counts is done every night
   * (RetentionService.applyCounted). Absent: it only counts.
   */
  apply?: (
    ds: DataSource,
    congregationId: string,
    before: string,
  ) => Promise<number>;
}

export type RetentionRule = DatedRule | SoftDeletedRule | CountedRule;

/**
 * An event that has not passed yet stands behind this source key
 * («convention:ahead:<id>», «rule:assembly_screens:<id>.midweek»).
 */
const EVENT_AHEAD = (key: string) =>
  `EXISTS (SELECT 1 FROM special_events e
     WHERE e.congregation_id = $1 AND e.deleted_at IS NULL
       AND coalesce(e.end_date, e.date) >= $2::date
       AND position(e.id::text in ${key}) > 0)`;

/**
 * Announcements of weeks before `before`: the removal, every night.
 *
 * The words go; that an event was announced early does not, while it is
 * still ahead: it would otherwise be offered as early news a second time
 * (review, 28 December 2026). What stays is a dismissal: a key and a week, no
 * words. Only the early ones: the reminder just before an event, and what the
 * guidelines' rule puts there, belong to the event's date and must come again
 * when the event is postponed.
 */
export async function deleteAnnouncementsBefore(
  ds: DataSource,
  congregationId: string,
  before: string,
): Promise<number> {
  return ds.transaction(async (m) => {
    const args = [congregationId, before];
    await m.query(
      `INSERT INTO announcement_dismissals (congregation_id, source_key, week_start_date)
       SELECT a.congregation_id, regexp_replace(a.source_key, '\\.(midweek|weekend)$', ''), min(a.week_start_date)
         FROM meeting_announcements a
        WHERE a.congregation_id = $1 AND a.week_start_date < $2::date
          AND a.deleted_at IS NULL AND NOT a.by_rule AND a.source_key LIKE '%:ahead:%'
          AND ${EVENT_AHEAD('a.source_key')}
        GROUP BY 1, 2
       ON CONFLICT DO NOTHING`,
      args,
    );
    const res = (await m.query(
      `DELETE FROM meeting_announcements /* deleted_at: kept ones go with their week too */ WHERE congregation_id = $1 AND week_start_date < $2::date`,
      args,
    )) as [unknown, number];
    // The «not needed» marks of suggestions leave with their weeks (R-09) —
    // once their event has passed.
    await m.query(
      `DELETE FROM announcement_dismissals d WHERE d.congregation_id = $1 AND d.week_start_date < $2::date
         AND NOT ${EVENT_AHEAD('d.source_key')}`,
      args,
    );
    return res[1] ?? 0;
  });
}

const SCHEDULE =
  '§19: «Расписание встреч и список назначений — хранить не следует»; ' +
  'решение 31.10.2026 — 12 месяцев, ради очерёдности';
const TWELVE_MONTHS: RetentionKeep = { months: 12 };

/** The soft-deleted kinds erased every night (R-20) — keys without «deleted:». */
const ERASED_NOW: ReadonlySet<string> = new Set([
  'assignments',
  'absences',
  // Kept when deleted only since 30 November 2026, for «Отменить»; nothing
  // points at either row, so there was nothing old to look at first.
  'auxiliary-pioneers',
  'field-service-meetings',
  // Kept when deleted only since 2 December 2026, for «Отменить»; nothing
  // points at any of them (a task's brothers go with it).
  'elder-tasks',
  'pioneer-spells',
  'territory-no-calls',
  // A removed S-13 line: its own walk marks go with it (CASCADE); nothing
  // else points at a line.
  'territory-lines',
  // Undo stage 2 (3 December 2026): nothing points at any of them that a
  // delete did not already let go of (an elders' meeting's hall is a plain
  // id; a place is deleted only unused; a wiped run is the week's own).
  'announcements',
  'halls',
  'circuit-overseers',
  'cart-locations',
  'meeting-settings',
  'conduct-runs',
  'conduct-live',
  'special-events',
  'talk-exchange',
  'visiting-speakers',
  // A line taken out of a circuit overseer's week: nothing points at it —
  // what a person was told of it is kept as text (co_visit_told) — and a
  // call's line names a family (28 December 2026).
  'co-visit-items',
  // Undo stage 3 (3 December 2026): a business's marks are its own
  // (CASCADE); nothing points at a division; a proposal's remarks go with
  // it (CASCADE).
  'territory-businesses',
  'territory-splits',
  'territory-recut-proposals',
]);

/**
 * A deleted row is not always rubbish (review of R-20 step 1, 28 November
 * 2026): `deleted_at` also holds what a living visit took away and will give
 * back. The column of the row itself stays outside every subquery, so no
 * column of the subquery can stand in for it.
 */
const ids = async (
  ds: DataSource,
  sql: string,
  congregationId: string,
): Promise<string[]> =>
  ((await ds.query(sql, [congregationId])) as { id: string }[]).map(
    (r) => r.id,
  );

/**
 * Deleted kinds whose undo is short and whose content is personal: kept no
 * longer than the undo needs (review of undo stage 1, 2 December 2026). A
 * «do not call» address comes back for ten minutes only; before stage 1 a
 * delete erased it at once, as the review of addresses expects.
 */
const SHORT_KEEP: Readonly<
  Record<string, Pick<SoftDeletedRule, 'keep' | 'basis'>>
> = {
  'territory-no-calls': {
    keep: { days: 1 },
    basis:
      'Снятый адрес «не посещать» не хранят; день — только ради «Отменить» (10 минут)',
  },
  // A wiped meeting run: kept only for «Отменить»; a result itself lives
  // four days.
  'conduct-runs': {
    keep: { days: 1 },
    basis: 'Стёртая проба ведения встречи; день — только ради «Отменить»',
  },
  'conduct-live': {
    keep: { days: 1 },
    basis: 'Стёртая проба ведения встречи; день — только ради «Отменить»',
  },
  'territory-recut-proposals': {
    keep: { days: 1 },
    basis:
      'Удалённое предложение перенарезки с замечаниями братьев; день — только ради «Отменить» (10 минут)',
  },
  'territory-splits': {
    keep: { days: 1 },
    basis: 'Деление участка на день, снятое; день — только ради «Отменить»',
  },
  'territory-lines': {
    keep: { days: 1 },
    basis:
      'Строка S-13, удалённая как ошибочная; день — только ради «Отменить» (10 минут)',
  },
};

const STILL_NEEDED: Readonly<
  Record<string, Pick<SoftDeletedRule, 'keepWhile' | 'heldIds' | 'kept'>>
> = {
  // A part hidden by a circuit overseer's visit (co-visit-template hidePart)
  // comes back when the visit is moved or taken away (revert, restore by id);
  // any part a visit's revert data names stays, as an older visit without
  // meeting marks tells the meetings it shaped from those rows (appliedKinds).
  // A part someone was told about (a mark in assignment_notices) is how he
  // learns it was taken off him (staleMarks); a removal still waiting for the
  // programme notice of a meeting not yet held is said in it (changed). Both
  // let go by themselves: marks of a past meeting go every evening.
  // (Review of the readers, 28 November 2026.)
  assignments: {
    heldIds: (ds, congregationId) =>
      ids(
        ds,
        `SELECT DISTINCT op->>'id' AS id FROM special_events e,
           jsonb_array_elements(CASE WHEN jsonb_typeof(e.co_revert_data) = 'array'
             THEN e.co_revert_data ELSE '[]'::jsonb END) op
         WHERE e.congregation_id = $1
           AND op->>'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         UNION SELECT item_id::text FROM assignment_notices
         WHERE congregation_id = $1 AND item_type = 'part'
         UNION SELECT id::text FROM assignments
         WHERE congregation_id = $1 AND deleted_at IS NOT NULL
           AND changed_since_publish AND week_start_date >= current_date - 7`,
        congregationId,
      ),
    kept: 'кроме частей, которые скрыл визит районного, и снятых частей, о которых ещё не сказали',
  },
  // An entry set aside by a visit, or the overseer's own, comes back with
  // its note and host when the visit leaves the week or returns
  // (returnEntry, circuitVisitApplied); one removed with its programme line
  // comes back with the line. The visit links are foreign keys: a set one
  // points at an event that still exists, and erasing the event clears it.
  'talk-exchange': {
    keepWhile: { setAsideBy: IsNull(), circuitVisitId: IsNull() },
    heldIds: (ds, congregationId) =>
      ids(
        ds,
        `SELECT DISTINCT talk_exchange_id AS id FROM assignments
         WHERE congregation_id = $1 AND talk_exchange_id IS NOT NULL`,
        congregationId,
      ),
    kept: 'кроме записей, которые отложил визит или на которые ещё указывает строка программы',
  },
  // A card still named by an entry, a part, a card merged into it, or the
  // speaker a visit took off his slot and puts back on revert (op 'speaker':
  // erased, the put-back breaks its foreign key and the visit cannot be
  // taken away). An entry may carry only the card, and merged cards would
  // come back as duplicates.
  'visiting-speakers': {
    heldIds: (ds, congregationId) =>
      ids(
        ds,
        `SELECT visiting_speaker_id AS id FROM talk_exchange
           WHERE congregation_id = $1 AND visiting_speaker_id IS NOT NULL
         UNION SELECT visiting_speaker_id FROM assignments
           WHERE congregation_id = $1 AND visiting_speaker_id IS NOT NULL
         UNION SELECT merged_into_id FROM visiting_speakers
           WHERE congregation_id = $1 AND merged_into_id IS NOT NULL
         UNION SELECT (op->'prev'->>'visitingSpeakerId')::uuid FROM special_events e,
           jsonb_array_elements(CASE WHEN jsonb_typeof(e.co_revert_data) = 'array'
             THEN e.co_revert_data ELSE '[]'::jsonb END) op
         WHERE e.congregation_id = $1 AND op->>'op' = 'speaker'
           AND op->'prev'->>'visitingSpeakerId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
        congregationId,
      ),
    kept: 'кроме карточек, на которые ещё ссылаются записи, части, объединённые карточки или визит районного',
  },
};

export const RETENTION_RULES: RetentionRule[] = [
  {
    kind: 'dated',
    key: 'assignments',
    what: 'Назначения на встречах',
    basis: SCHEDULE,
    entity: Assignment,
    column: 'weekStartDate',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'duties',
    what: 'Обязанности на встречах',
    basis: SCHEDULE,
    entity: Duty,
    column: 'weekStartDate',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'cleaning',
    what: 'Уборка',
    basis: SCHEDULE,
    entity: CleaningAssignment,
    column: 'weekStartDate',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'field-service-meetings',
    what: 'Встречи для проповеди',
    basis: SCHEDULE,
    entity: FieldServiceMeeting,
    column: 'weekStartDate',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'field-service-removed-days',
    what: 'Снятые дни встреч для проповеди',
    basis: SCHEDULE,
    entity: FieldServiceRemovedDay,
    column: 'date',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'cart-weeks',
    what: 'Недели стенда (со сменами, записями и пожеланиями)',
    basis: SCHEDULE,
    entity: CartWeek,
    column: 'weekStartDate',
    keep: TWELVE_MONTHS,
    cascades: [
      'cart_days',
      'cart_cancellations',
      'cart_assignments',
      'cart_requests',
    ],
  },
  {
    kind: 'dated',
    key: 'talk-exchange',
    what: 'Обмен докладчиками',
    basis: SCHEDULE,
    entity: TalkExchange,
    column: 'date',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'special-events',
    what: 'События и визиты районного (с программой визита и Вечерей)',
    basis: SCHEDULE,
    entity: SpecialEvent,
    column: 'date',
    keep: TWELVE_MONTHS,
    cascades: ['co_visit_items', 'co_visit_told', 'memorial_items'],
  },
  {
    kind: 'dated',
    key: 'pioneer-meetings',
    what: 'Встречи пионеров',
    basis: SCHEDULE,
    entity: PioneerMeeting,
    column: 'date',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'pioneer-schools',
    what: 'Школы пионеров (с днями и обязанностями)',
    basis: SCHEDULE,
    entity: PioneerSchool,
    column: 'endDate',
    keep: TWELVE_MONTHS,
    cascades: ['pioneer_school_days', 'pioneer_school_duties'],
  },
  {
    kind: 'dated',
    key: 'assignment-notices',
    what: 'Извещения о назначениях',
    basis: SCHEDULE,
    entity: AssignmentNotice,
    column: 'meetingDate',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'programme-notices',
    what: 'Рассылки о программе',
    basis: SCHEDULE,
    entity: ProgrammeNotice,
    column: 'weekStartDate',
    keep: TWELVE_MONTHS,
  },
  {
    kind: 'dated',
    key: 'absences',
    what: 'Отсутствия',
    basis:
      'Решение 31.10.2026 — месяц после окончания; 28.11.2026 (Р-21) — три месяца: недавнее видно при разговоре с братом',
    entity: Absence,
    column: 'endDate',
    emptyMeans: 'startDate',
    keep: { months: 3 },
    on: true,
  },
  {
    kind: 'dated',
    key: 'attendance',
    what: 'Посещаемость встреч',
    basis:
      '§19: S-88 — не меньше 13 и не больше 36 месяцев; решение 31.10.2026 — 36',
    entity: MeetingAttendance,
    column: 'date',
    keep: { months: 36 },
  },
  {
    kind: 'dated',
    key: 'aux-applications',
    what: 'Рассмотренные заявления на подсобное пионерское служение (S-205b)',
    basis: '§19: «Заявления и анкеты — хранить не следует»',
    entity: AuxPioneerApplication,
    // Once approved the application has done its work: the months it asked
    // for live on as auxiliary-pioneer periods. A week's grace, so a slip of
    // the finger can still be seen and put right.
    column: 'approvedAt',
    keep: { days: 7 },
    only: { status: 'approved' },
    cascades: ['aux_pioneer_application_seats'],
  },

  // The S-13 (12 November 2026): names for the current and the previous
  // service year, the lines themselves for five.
  {
    kind: 'counted',
    key: 'territory-names',
    what: 'Имена держателей в записях об участках (S-13)',
    basis:
      'Бланк S-13: записи хранятся за текущий и прошлый служебный год; ' +
      'решение 12.11.2026 — имя заменяется на «—», строка остаётся',
    entity: TerritoryAssignment,
    does: 'anonymise',
    keptFrom: namesKeptFrom,
    count: countNamedLinesBefore,
    // Switched on 17 November 2026 (decision of Lionel; 0 on the live data).
    apply: anonymiseNamesBefore,
  },
  {
    kind: 'counted',
    key: 'territory-lines',
    what: 'Строки истории участков старше пяти служебных лет',
    basis:
      'Решение 12.11.2026 — история участков 5 служебных лет, без имён; ' +
      'последний день, когда участок пройден, переходит на сам участок',
    entity: TerritoryAssignment,
    does: 'delete',
    keptFrom: linesKeptFrom,
    count: countLinesBefore,
    apply: deleteLinesBefore,
  },
  {
    kind: 'counted',
    key: 'territory-requests',
    what: 'Закрытые просьбы об участке старше 30 дней',
    basis:
      'Решение 17.11.2026 — просьба хранится до ответа и ещё 30 дней, ' +
      'без причин и текста',
    entity: TerritoryRequest,
    does: 'delete',
    keptFrom: requestsKeptFrom,
    count: countClosedRequestsBefore,
    apply: deleteClosedRequestsBefore,
  },
  // Announcements (R-03, 24 November 2026): kept whole and encrypted, then
  // gone 30 days after their week — what was said aloud needs no archive.
  {
    kind: 'counted',
    key: 'announcements',
    what: 'Объявления на встречах старше 30 дней',
    basis:
      'Решение 24.11.2026 (R-03) — объявление удаляется через 30 дней ' +
      'после недели встречи',
    entity: MeetingAnnouncement,
    does: 'delete',
    keptFrom: keptFromWeek,
    count: async (ds, congregationId, before) =>
      Number(
        (
          await ds.query(
            `SELECT COUNT(*)::int AS n FROM meeting_announcements /* deleted_at: kept ones go with their week too */ WHERE congregation_id = $1 AND week_start_date < $2::date`,
            [congregationId, before],
          )
        )[0]?.n ?? 0,
      ),
    // Switched on 28 December 2026: 0 on the live data, the first
    // announcements (24 November) come of age in the next nights.
    apply: deleteAnnouncementsBefore,
  },

  // «Deleted» rows stay in the table so a deletion can be undone. After
  // thirty days the undo window is over and the row goes for good
  // (decision of 31 October 2026).
  //
  // Erased every night since R-20 (28 November 2026) — those whose counts
  // were seen on the live data. What a living row still leans on stays
  // (STILL_NEEDED); the rest goes with what is its own:
  //  - assignments: nothing points at one; a part hidden by a visit stays;
  //  - absences: nothing points at one;
  //  - special-events: its own visit items, folder, Memorial rows and the
  //    absences made for it go with it (CASCADE); a talk set aside for it
  //    or tied to its visit is freed (SET NULL) and goes the next night;
  //  - talk-exchange: an absence only loses the link; one a programme line
  //    or a visit still holds stays;
  //  - visiting-speakers: only cards nothing names any more; pairs said to
  //    be two people go with them.
  // The others stay counted until rows appear and are looked at: groups and
  // external congregations still referenced by living rows (SET NULL), and
  // cards and sign-ins (R-20 step 3).
  ...(
    [
      [Assignment, 'assignments'],
      [Absence, 'absences'],
      [AuxiliaryPioneer, 'auxiliary-pioneers'],
      [CoVisitItem, 'co-visit-items'],
      [ElderTask, 'elder-tasks'],
      [ExternalCongregation, 'external-congregations'],
      [FieldServiceMeeting, 'field-service-meetings'],
      [LocalNeedsTopic, 'local-needs-topics'],
      [MemorialItem, 'memorial-items'],
      [PioneerMeeting, 'pioneer-meetings'],
      [PioneerSchool, 'pioneer-schools'],
      [PioneerSchoolHelper, 'pioneer-school-helpers'],
      [PioneerSpell, 'pioneer-spells'],
      [ServiceGroup, 'service-groups'],
      [ServiceReport, 'service-reports'],
      [SpecialEvent, 'special-events'],
      [TalkExchange, 'talk-exchange'],
      [TerritoryNoCall, 'territory-no-calls'],
      [TerritoryAssignment, 'territory-lines'],
      [TerritoryBusiness, 'territory-businesses'],
      [TerritorySplit, 'territory-splits'],
      [TerritoryRecutProposal, 'territory-recut-proposals'],
      [MeetingAnnouncement, 'announcements'],
      [Hall, 'halls'],
      [CircuitOverseer, 'circuit-overseers'],
      [CartLocation, 'cart-locations'],
      [MeetingSettings, 'meeting-settings'],
      [ConductRun, 'conduct-runs'],
      [ConductLive, 'conduct-live'],
      [VisitingSpeaker, 'visiting-speakers'],
    ] as const
  ).map(
    ([entity, key]): SoftDeletedRule => ({
      kind: 'soft-deleted',
      key: `deleted:${key}`,
      what: 'Удалённые записи',
      basis:
        SHORT_KEEP[key]?.basis ??
        'Решение 31.10.2026 — окончательно стирать через 30 дней',
      entity,
      keep: SHORT_KEEP[key]?.keep ?? { days: 30 },
      ...(STILL_NEEDED[key] ?? {}),
      ...(ERASED_NOW.has(key) ? { on: true as const } : {}),
    }),
  ),
  {
    kind: 'soft-deleted',
    key: 'deleted:publishers',
    what: 'Удалённые карточки возвещателей',
    basis: 'Решение 31.10.2026 — окончательно стирать через 30 дней',
    entity: Publisher,
    keep: { days: 30 },
    caution:
      'Отчёты о служении и встречи пионеров не дают удалить карточку ' +
      '(RESTRICT): сначала они уходят по своим срокам',
  },
  {
    kind: 'soft-deleted',
    key: 'deleted:users',
    what: 'Удалённые учётные записи',
    basis: 'Решение 31.10.2026 — окончательно стирать через 30 дней',
    entity: User,
    keep: { days: 30 },
    caution:
      'На запись ссылаются «кто внёс» в отчётах, посещаемости и закрытиях ' +
      'месяца — при стирании там останется пусто',
  },
];

/** `today` minus the period, as 'YYYY-MM-DD'. Month ends clamp (31 Mar − 1 month = 28/29 Feb). */
export function cutoffDate(today: string, keep: RetentionKeep): string {
  const [y, m, d] = today.split('-').map(Number);
  const months = keep.months ?? 0;
  const total = y * 12 + (m - 1) - months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const shifted = new Date(Date.UTC(year, month - 1, Math.min(d, lastDay)));
  shifted.setUTCDate(shifted.getUTCDate() - (keep.days ?? 0));
  return shifted.toISOString().slice(0, 10);
}
