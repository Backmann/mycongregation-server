import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Optional,
  NotFoundException,
} from '@nestjs/common';
import { assertAssignable } from '../common/inactive';
import { AuditLogService } from '../audit-log/audit-log.service';
import { InjectRepository } from '@nestjs/typeorm';
import { SpecialEvent } from '../entities/special-event.entity';
import {
  Between,
  In,
  IsNull,
  LessThan,
  MoreThanOrEqual,
  Not,
  Repository,
} from 'typeorm';
import { Duty } from '../entities/duty.entity';
import { MemorialItem } from '../entities/memorial-item.entity';
import { AuditLog } from '../entities/audit-log.entity';
import { Assignment } from '../entities/assignment.entity';
import { Publisher } from '../entities/publisher.entity';
import { Congregation } from '../entities/congregation.entity';
import {
  coerceLanguage,
  type SupportedLanguage,
} from '../common/i18n/supported-languages';
import { MeetingSettings } from '../entities/meeting-settings.entity';
import { EventType } from '../common/enums/event-type.enum';
import {
  DutyType,
  MEMORIAL_DUTIES_BY_LANGUAGE,
} from '../common/enums/duty-type.enum';
import { QueryDutiesDto } from './dto/query-duties.dto';
import { GenerateWeekDutiesDto } from './dto/generate-week-duties.dto';
import { AssignDutyDto } from './dto/assign-duty.dto';
import { CreateCustomDutyDto } from './dto/create-custom-duty.dto';
import {
  MEMORIAL_CHANGES,
  type MemorialChanges,
} from '../memorial/memorial-changes';
import { CongregationClock } from '../common/congregation-clock.service';
import {
  versionForWeek,
  MeetingKind,
  WeekRules,
  SPECIAL_MEETING_TYPE,
} from '../common/week-rules';
import {
  loadWeekRulesContext,
  rulesFromContext,
} from '../common/week-rules.service';
import { refusal } from '../common/errors/refusal';
import {
  countProgramme,
  type ProgrammeReadiness,
} from '../readiness/readiness.service';
import { WeekRulesService } from '../common/week-rules.service';
import { addDaysISO } from '../common/week-rules';
import { mondayOf } from '../common/week';
import { AssignmentStatus } from '../common/enums/assignment-status.enum';
import {
  DutyPlacesService,
  effectivePlaces,
} from '../duty-places/duty-places.service';
import {
  PlaceKind,
  PlaceSpec,
  SheetRow,
  capabilityOfPlace,
  defaultPlaces,
  normalisePlaces,
  placeKey,
  placesProblem,
  planIsEmpty,
  planSheet,
  rowsOfPlaces,
} from './duty-places';

/**
 * Non-blocking conflict warning codes returned when a publisher is assigned to
 * a duty. The app localizes these; the assignment is always allowed.
 */
export type DutyWarning =
  | 'already_on_duty' // already holds another duty in the same meeting
  | 'has_program_part' // has a program part assignment in the same meeting
  | 'capability_off'; // the duty_<type> capability is not enabled

export interface DutyWithWarnings {
  duty: Duty;
  warnings: DutyWarning[];
}

export interface MicRuleWarning {
  code: 'mic_taken' | 'mic_capability_off';
  publisherName: string;
}

@Injectable()
export class DutiesService {
  constructor(
    private readonly auditLog: AuditLogService,
    @InjectRepository(Duty)
    private readonly repo: Repository<Duty>,
    @InjectRepository(Assignment)
    private readonly assignmentRepo: Repository<Assignment>,
    @InjectRepository(Publisher)
    private readonly publisherRepo: Repository<Publisher>,
    @InjectRepository(MeetingSettings)
    private readonly meetingRepo: Repository<MeetingSettings>,
    @InjectRepository(Congregation)
    private readonly congregationRepo: Repository<Congregation>,
    @InjectRepository(SpecialEvent)
    private readonly specialEventRepo: Repository<SpecialEvent>,
    private readonly clock: CongregationClock,
    /** The congregation's places — what a new sheet is cut from. */
    private readonly places: DutyPlacesService,
    private readonly weekRules: WeekRulesService,
    /** A place at the Memorial changed after publishing is told (M5). */
    @Optional()
    @Inject(MEMORIAL_CHANGES)
    private readonly memorial?: MemorialChanges,
  ) {}

  /**
   * Duties of a meeting that has already taken place are history and must stay
   * untouched: they freeze at midnight following the meeting's own day, so the
   * meeting stays editable right through it. The day comes from the settings
   * version in force for that week, and a circuit-overseer visit that moves the
   * midweek meeting moves the deadline with it.
   */
  /**
   * What that week actually holds, asked of the one authority.
   *
   * This used to be fifteen lines of hand-written rule right here — the FOURTH
   * copy of "which day is the midweek meeting, and does the visit move it". It
   * agreed with the others by luck rather than by construction, and nothing
   * tested it. The rule now lives in common/week-rules.ts, and this only asks.
   *
   * The events are re-tagged with the type they were QUERIED by rather than
   * read off the row: each is fetched by an explicit filter, so the kind is
   * already known, and the rules must not depend on a column a caller might
   * not have selected.
   */
  private async rulesOfWeek(
    congregationId: string,
    weekStartDate: string,
  ): Promise<WeekRules> {
    return rulesFromContext(
      await loadWeekRulesContext(
        this.meetingRepo,
        this.specialEventRepo,
        congregationId,
      ),
      weekStartDate,
    );
  }

  private async assertEditable(
    congregationId: string,
    weekStartDate: string,
    eventType: string,
  ): Promise<void> {
    if (
      eventType !== 'midweek' &&
      eventType !== 'weekend' &&
      eventType !== 'memorial' &&
      eventType !== 'special'
    ) {
      return;
    }

    const rules = await this.rulesOfWeek(congregationId, weekStartDate);
    // The Memorial is not IN the week's meetings — it takes one away — so it
    // is absent from `meetings` by construction and its day has to come from
    // the event. Without this the evening never froze at all: last year's
    // places stayed editable for ever, while the programme printed beside
    // them was already a record nobody could touch.
    const held =
      eventType === 'memorial'
        ? rules.memorial
          ? { date: rules.memorial.date }
          : undefined
        : eventType === 'special'
          ? rules.special
            ? { date: rules.special.date }
            : undefined
          : rules.meetings.find((m) => m.kind === eventType);
    // No such meeting that week — a convention, or the Memorial took it. There
    // is nothing to freeze, and editing STAYS ALLOWED on purpose: duties made
    // before the event was entered must remain removable, or a mistake would
    // be locked in forever. Creating new ones is refused separately, in
    // generateWeek.
    if (!held) return;

    if (held.date < (await this.clock.todayFor(congregationId))) {
      // The refusal itself is worth recording: "who tried to change last
      // week's duties" is exactly the question the journal gets asked, and
      // until now every rejection vanished without trace.
      await this.auditLog.logEvent({
        tenantId: congregationId,
        entityType: 'duty',
        entityId: congregationId,
        action: 'DENY',
        detail: { reason: 'past_frozen', weekStartDate, eventType },
      });
      throw new ConflictException(
        refusal(
          'DUTIES_PAST_LOCKED',
          'This meeting has already taken place; its duties are part of the record and can no longer be changed.',
          { date: held.date },
        ),
      );
    }
  }

  list(congregationId: string, query: QueryDutiesDto): Promise<Duty[]> {
    const qb = this.repo
      .createQueryBuilder('d')
      .where('d.congregationId = :congregationId', { congregationId });
    if (query.weekStart) {
      qb.andWhere('d.weekStartDate >= :weekStart', {
        weekStart: query.weekStart,
      });
    }
    if (query.weekEnd) {
      qb.andWhere('d.weekStartDate < :weekEnd', { weekEnd: query.weekEnd });
    }
    if (query.eventType) {
      qb.andWhere('d.eventType = :eventType', { eventType: query.eventType });
    }
    return (
      qb
        .orderBy('d.weekStartDate', 'ASC')
        .addOrderBy('d.eventType', 'ASC')
        // The place's own position, kept and moved by hand. `dutyType` stays as
        // a tie-break for rows written before the column existed, and `slotIndex`
        // keeps the microphones in their numbered order inside a place.
        .addOrderBy('d.sortOrder', 'ASC')
        .addOrderBy('d.dutyType', 'ASC')
        .addOrderBy('d.slotIndex', 'ASC')
        .getMany()
    );
  }

  /** The meeting-settings version in force on a date (default today). */
  private async effectiveSettings(
    congregationId: string,
    onDate: string,
  ): Promise<MeetingSettings | null> {
    // By the WEEK, as the week rules read it (a version takes effect on the
    // Monday on or after its date) — by the day, a version dated this
    // Wednesday already set this week's microphones while the week itself
    // still ran on the old one.
    return versionForWeek(
      await this.meetingRepo.find({ where: { congregationId } }),
      onDate,
    );
  }

  /** Microphone-slot count effective for a date (default 2). */
  private async micCount(
    congregationId: string,
    onDate: string,
  ): Promise<number> {
    const settings = await this.effectiveSettings(congregationId, onDate);
    return settings?.microphoneSlots ?? 2;
  }

  /**
   * Update the microphone-slot count on the currently effective meeting-settings
   * version (in place — the count reflects the hall, not a dated change). New
   * microphone slots appear next time a week's duties are generated.
   */
  async setMicrophoneSlots(
    congregationId: string,
    microphoneSlots: number,
  ): Promise<MeetingSettings> {
    // This picks the version it is about to SAVE onto, so an off-by-one day
    // does not merely display wrong — it edits the wrong row.
    const today = await this.clock.todayFor(congregationId);
    const settings = await this.effectiveSettings(congregationId, today);
    if (!settings) {
      throw new NotFoundException('No meeting settings to update');
    }
    const before = settings.microphoneSlots;
    settings.microphoneSlots = microphoneSlots;
    const saved = await this.meetingRepo.save(settings);
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'meeting_settings',
      entityId: saved.id,
      before: { microphoneSlots: before },
      after: { microphoneSlots },
      fields: ['microphoneSlots'],
    });
    return saved;
  }

  /** The first microphone went with the Treasures speaker, by the rule. */
  private async logMicFollowed(
    mic: Duty,
    before: string | null,
  ): Promise<void> {
    await this.auditLog.logUpdate({
      tenantId: mic.congregationId,
      entityType: 'duty',
      entityId: mic.id,
      subjectId: mic.publisherId ?? before,
      before: { publisherId: before },
      after: { publisherId: mic.publisherId },
      fields: ['publisherId'],
      computed: true,
    });
  }

  /**
   * Idempotently create the standard duty slots for one meeting. Existing rows
   * are kept (ON CONFLICT DO NOTHING via the unique slot constraint), so this
   * can be re-run after the microphone count changes to add the new slots.
   * Returns the meeting's duties afterwards.
   */
  async generateWeek(
    congregationId: string,
    dto: GenerateWeekDutiesDto,
  ): Promise<Duty[]> {
    await this.assertEditable(congregationId, dto.weekStartDate, dto.eventType);
    // A meeting an EVENT took away has no duties to fill.
    //
    // Until now nothing on the server said so: the app generates these by
    // itself when the schedule screen opens, and «на неделе конгресса
    // обязанностей нет» rested entirely on one line in one client effect. Any
    // other way in — a second screen, a retry, a future caller — walked
    // straight past it.
    //
    // Judged by the EVENT, not by "is it in the list of meetings": a
    // congregation whose meeting settings are not filled in yet also has no
    // meetings in that list, and refusing there would stop a new congregation
    // from setting itself up. The tests caught exactly that.
    // The Memorial is asked about differently: it is not one of the two
    // ordinary meetings that an event can take away — it IS the event, and it
    // is held exactly on the week that holds it.
    if (dto.eventType === EventType.MEMORIAL) {
      const rules = await this.rulesOfWeek(congregationId, dto.weekStartDate);
      if (!rules.memorial) {
        throw new ConflictException(
          refusal(
            'DUTIES_NO_MEMORIAL',
            'There is no Memorial that week, so it has no duties.',
          ),
        );
      }
    }

    // A special meeting (R-12) is asked about as the Memorial is: it IS the
    // event, held exactly on the week that holds it.
    if (dto.eventType === EventType.SPECIAL) {
      const rules = await this.rulesOfWeek(congregationId, dto.weekStartDate);
      if (!rules.special) {
        throw new ConflictException(
          refusal(
            'DUTIES_NO_SPECIAL_MEETING',
            'There is no special meeting that week, so it has no duties.',
          ),
        );
      }
    }

    const kind: MeetingKind | null =
      dto.eventType === EventType.MIDWEEK
        ? 'midweek'
        : dto.eventType === EventType.WEEKEND
          ? 'weekend'
          : null;
    if (kind) {
      const rules = await this.rulesOfWeek(congregationId, dto.weekStartDate);
      const takenBy = !rules.meetingsHeld
        ? 'congress'
        : rules.memorialTakes === kind
          ? 'memorial'
          : rules.replacedBy(kind) || rules.specialTakes === kind
            ? 'event'
            : null;
      if (takenBy) {
        throw new ConflictException(
          refusal(
            'DUTIES_MEETING_NOT_HELD',
            'That meeting is not held this week, so it has no duties.',
          ),
        );
      }
    }
    const mics = await this.micCount(congregationId, dto.weekStartDate);
    const rows: Partial<Duty>[] = [];
    const base = {
      congregationId,
      weekStartDate: dto.weekStartDate,
      eventType: dto.eventType,
      customLabel: null,
      publisherId: null,
    };

    // The Memorial wants a different evening's hands: the main hall and the
    // foyer rather than one attendant, several brothers at the parking, and
    // the places the emblems pass. They are CUSTOM duties, so the labels are
    // the congregation's own and can be renamed or removed — nothing here is
    // a rule, only a first sheet so that nobody starts from an empty one.
    if (dto.eventType === EventType.MEMORIAL) {
      // FROM LAST YEAR'S MEMORIAL, and only from the code when there is no
      // last year. The congregation renames the places for its own hall, adds
      // one and drops another; without this all of that would be undone every
      // spring and done again by hand. The same rule the programme follows —
      // labels, counts and notes travel, PEOPLE do not.
      const previous = await this.previousMemorialDuties(
        congregationId,
        dto.weekStartDate,
      );
      const places =
        previous.length > 0
          ? previous
          : MEMORIAL_DUTIES_BY_LANGUAGE[
              await this.congregationLanguage(congregationId)
            ].map((p) => ({
              label: p.label,
              count: p.count,
              notes: p.notes ?? null,
            }));
      let slot = 0;
      let order = 0;
      for (const place of places) {
        // One position per PLACE: its rows move together, because the number
        // inside a place means nothing to anybody.
        order += 1;
        for (let n = 0; n < place.count; n++) {
          rows.push({
            ...base,
            dutyType: DutyType.CUSTOM,
            customLabel: place.label,
            sortOrder: order,
            // The reminder belongs to the PLACE, so every row of it carries
            // the same words: the jackets are for all three at the parking.
            notes: place.notes ?? null,
            slotIndex: slot++,
          });
        }
      }
      await this.repo
        .createQueryBuilder()
        .insert()
        .into(Duty)
        .values(rows)
        .orIgnore()
        .execute();
      return this.list(congregationId, {
        weekStart: dto.weekStartDate,
        eventType: dto.eventType,
      });
    }

    // Cut from the congregation's places (27 October 2026) — while it keeps
    // none, the code's list with the settings' microphones, which is exactly
    // what every sheet got before. Sheets made earlier got the timekeeper
    // from migrations 1903 (midweek) and 1906 (weekend).
    // A special meeting takes the places of an ordinary meeting (R-12: «как
    // на обычной встрече») — the weekend's, the fuller set.
    const placeKind: PlaceKind =
      dto.eventType === EventType.MIDWEEK ? 'midweek' : 'weekend';
    const places = effectivePlaces(
      await this.places.stored(congregationId, placeKind),
      mics,
    );
    rows.push(...rowsOfPlaces(places).map((r) => ({ ...base, ...r })));

    await this.repo
      .createQueryBuilder()
      .insert()
      .into(Duty)
      .values(rows)
      .orIgnore()
      .execute();

    // Trigger B: if the Treasures talk speaker is already set, mirror them onto
    // microphone slot 0 (fills the gap when the program precedes duty generation).
    await this.reconcileTreasuresMic(
      congregationId,
      dto.weekStartDate,
      dto.eventType,
    );

    return this.list(congregationId, {
      weekStart: dto.weekStartDate,
      eventType: dto.eventType,
    });
  }

  /**
   * Congregation rule (Stage 2): the Treasures-talk speaker also carries
   * microphone #1 (slot 0) of the same midweek meeting. Called from both the
   * assignment editor (when the speaker changes) and `generateWeek` (when the
   * mic slots are created), so it works whichever is set up first.
   *
   * Smart default: fill slot 0 when empty or still holding the previous
   * speaker; clear it when the speaker is removed; leave it alone (with a soft
   * "already taken" hint) when someone else was placed there manually. The
   * `duty_microphone` capability is advisory only — same as a manual assign.
   */
  async reconcileTreasuresMic(
    congregationId: string,
    weekStartDate: string,
    eventType: EventType,
    prevSpeakerId?: string | null,
  ): Promise<MicRuleWarning[]> {
    if (eventType !== EventType.MIDWEEK) return [];
    const congregation = await this.congregationRepo.findOne({
      where: { id: congregationId },
    });
    if (!congregation?.assignmentAutomationEnabled) return [];

    const mic = await this.repo.findOne({
      where: {
        congregationId,
        weekStartDate,
        eventType,
        dutyType: DutyType.MICROPHONE,
        slotIndex: 0,
      },
    });
    if (!mic) return [];

    const speaker = await this.assignmentRepo.findOne({
      where: {
        congregationId,
        weekStartDate,
        eventType,
        partKey: 'treasures_talk',
      },
    });
    const speakerId = speaker?.publisherId ?? null;
    const micHolder = mic.publisherId;

    // Speaker removed -> clear the mic only if it mirrored that speaker.
    if (speakerId == null) {
      if (prevSpeakerId != null && micHolder === prevSpeakerId) {
        mic.publisherId = null;
        await this.repo.save(mic);
        await this.logMicFollowed(mic, micHolder);
      }
      return [];
    }

    const micIsAutoOrEmpty =
      micHolder == null ||
      (prevSpeakerId != null && micHolder === prevSpeakerId);

    if (!micIsAutoOrEmpty) {
      if (micHolder !== speakerId) {
        const holder = await this.publisherRepo.findOne({
          where: { id: micHolder as string, congregationId },
        });
        return [
          { code: 'mic_taken', publisherName: holder?.displayName ?? '' },
        ];
      }
      return [];
    }

    if (micHolder !== speakerId) {
      mic.publisherId = speakerId;
      await this.repo.save(mic);
      await this.logMicFollowed(mic, micHolder);
    }

    // Advisory capability flag, mirroring the manual-assign behaviour.
    const speakerPub = await this.publisherRepo.findOne({
      where: { id: speakerId, congregationId },
    });
    const caps = (speakerPub?.capabilities ?? {}) as Record<string, boolean>;
    if (caps['duty_microphone'] !== true) {
      return [
        {
          code: 'mic_capability_off',
          publisherName: speakerPub?.displayName ?? '',
        },
      ];
    }
    return [];
  }

  private async getOne(congregationId: string, id: string): Promise<Duty> {
    const duty = await this.repo.findOne({ where: { id, congregationId } });
    if (!duty) {
      throw new NotFoundException('Duty not found');
    }
    return duty;
  }

  /** Non-blocking conflict checks for assigning a publisher to a duty. */
  private async conflicts(
    congregationId: string,
    duty: Duty,
    publisherId: string,
  ): Promise<DutyWarning[]> {
    const warnings: DutyWarning[] = [];

    const otherDuty = await this.repo.count({
      where: {
        congregationId,
        weekStartDate: duty.weekStartDate,
        eventType: duty.eventType,
        publisherId,
        id: Not(duty.id),
      },
    });
    if (otherDuty > 0) warnings.push('already_on_duty');

    // The Memorial's and a special meeting's programme is their sheet, not
    // `assignments` — whose kind cannot even say «special»: asking it there
    // failed every place of the visit's meeting with a 500 after the place
    // was already saved (11 December 2026).
    const sheetKind =
      duty.eventType === EventType.MEMORIAL
        ? 'memorial'
        : duty.eventType === EventType.SPECIAL
          ? SPECIAL_MEETING_TYPE
          : null;
    const programPart = sheetKind
      ? await this.sheetLinesOf(congregationId, duty, sheetKind, publisherId)
      : await this.assignmentRepo.count({
          where: [
            {
              congregationId,
              weekStartDate: duty.weekStartDate,
              eventType: duty.eventType,
              publisherId,
            },
            {
              congregationId,
              weekStartDate: duty.weekStartDate,
              eventType: duty.eventType,
              assistantPublisherId: publisherId,
            },
          ],
        });
    if (programPart > 0) warnings.push('has_program_part');

    // A predefined place asks its own `duty_<type>`; a place of the
    // congregation's own asks what its template says, if anything.
    const wanted =
      duty.dutyType !== DutyType.CUSTOM
        ? `duty_${duty.dutyType}`
        : duty.eventType === EventType.MIDWEEK ||
            duty.eventType === EventType.WEEKEND
          ? capabilityOfPlace(
              duty.dutyType,
              duty.customLabel,
              await this.places.stored(
                congregationId,
                duty.eventType === EventType.MIDWEEK ? 'midweek' : 'weekend',
              ),
            )
          : null;
    if (wanted) {
      const publisher = await this.publisherRepo.findOne({
        where: { id: publisherId, congregationId },
      });
      const caps = (publisher?.capabilities ?? {}) as Record<string, boolean>;
      if (caps[wanted] !== true) {
        warnings.push('capability_off');
      }
    }

    return warnings;
  }

  /** His lines on the sheet of that week's Memorial or special meeting. */
  private async sheetLinesOf(
    congregationId: string,
    duty: Duty,
    type: string,
    publisherId: string,
  ): Promise<number> {
    const events = await this.specialEventRepo.find({
      where: {
        congregationId,
        type,
        date: Between(duty.weekStartDate, addDaysISO(duty.weekStartDate, 6)),
      },
      select: { id: true },
    });
    if (events.length === 0) return 0;
    return this.repo.manager.getRepository(MemorialItem).count({
      where: {
        congregationId,
        specialEventId: In(events.map((e) => e.id)),
        publisherId,
        // The programme only: lines of the old «duty»/«emblems» sections
        // were left on some sheets on purpose (migration 1878), and naming
        // somebody they are no part of the meeting.
        section: 'programme',
      },
    });
  }

  /** Assign (or clear, with publisherId null) a publisher on a duty slot. */
  async assign(
    congregationId: string,
    id: string,
    dto: AssignDutyDto,
  ): Promise<DutyWithWarnings> {
    const duty = await this.getOne(congregationId, id);
    await this.assertEditable(
      congregationId,
      duty.weekStartDate,
      duty.eventType,
    );
    const previousPublisherId = duty.publisherId ?? null;
    await assertAssignable(
      this.repo.manager,
      congregationId,
      [dto.publisherId],
      [previousPublisherId],
    );
    duty.publisherId = dto.publisherId ?? null;
    if (dto.notes !== undefined) duty.notes = dto.notes;
    const saved = await this.repo.save(duty);
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'duty',
      entityId: saved.id,
      subjectId: saved.publisherId ?? previousPublisherId,
      before: { publisherId: previousPublisherId },
      after: { publisherId: saved.publisherId ?? null },
      fields: ['publisherId'],
    });
    if (
      saved.eventType === EventType.MEMORIAL ||
      saved.eventType === EventType.SPECIAL
    ) {
      await this.memorial?.tellChange(
        congregationId,
        saved.weekStartDate,
        {
          added: saved.publisherId ?? null,
          removed: previousPublisherId,
          label: saved.customLabel || saved.dutyType,
        },
        saved.eventType,
      );
    }
    const warnings = duty.publisherId
      ? await this.conflicts(congregationId, saved, duty.publisherId)
      : [];
    return { duty: saved, warnings };
  }

  /** Add a one-week custom duty (free label, any publisher). */
  async createCustom(
    congregationId: string,
    dto: CreateCustomDutyDto,
  ): Promise<DutyWithWarnings> {
    await this.assertEditable(congregationId, dto.weekStartDate, dto.eventType);
    await assertAssignable(this.repo.manager, congregationId, [
      dto.publisherId,
    ]);
    const raw = await this.repo
      .createQueryBuilder('d')
      .select('MAX(d.slotIndex)', 'max')
      .where('d.congregationId = :congregationId', { congregationId })
      .andWhere('d.weekStartDate = :weekStartDate', {
        weekStartDate: dto.weekStartDate,
      })
      .andWhere('d.eventType = :eventType', { eventType: dto.eventType })
      .andWhere('d.dutyType = :dutyType', { dutyType: DutyType.CUSTOM })
      .getRawOne<{ max: number | null }>();
    const slotIndex = (raw?.max == null ? -1 : Number(raw.max)) + 1;

    // A new place goes to the END of the sheet — and «Ещё брат» joins the
    // place it belongs to, so it takes that place's position rather than a new
    // one at the bottom.
    const sibling = await this.repo.findOne({
      where: {
        congregationId,
        weekStartDate: dto.weekStartDate,
        eventType: dto.eventType,
        dutyType: DutyType.CUSTOM,
        customLabel: dto.customLabel,
      },
    });
    let sortOrder: number;
    if (sibling) {
      sortOrder = sibling.sortOrder;
    } else {
      const last = await this.repo
        .createQueryBuilder('d')
        .select('MAX(d.sortOrder)', 'max')
        .where('d.congregationId = :congregationId', { congregationId })
        .andWhere('d.weekStartDate = :weekStartDate', {
          weekStartDate: dto.weekStartDate,
        })
        .andWhere('d.eventType = :eventType', { eventType: dto.eventType })
        .getRawOne<{ max: number | null }>();
      sortOrder = (last?.max == null ? 0 : Number(last.max)) + 1;
    }

    const duty = this.repo.create({
      congregationId,
      weekStartDate: dto.weekStartDate,
      eventType: dto.eventType,
      dutyType: DutyType.CUSTOM,
      slotIndex,
      customLabel: dto.customLabel,
      publisherId: dto.publisherId ?? null,
      sortOrder,
    });
    const saved = await this.repo.save(duty);
    await this.auditLog.logFact({
      tenantId: congregationId,
      entityType: 'duty',
      entityId: saved.id,
      action: 'CREATE',
      subjectId: saved.publisherId,
      detail: {
        weekStartDate: saved.weekStartDate,
        eventType: saved.eventType,
        label: saved.customLabel,
      },
    });
    const warnings = saved.publisherId
      ? await this.conflicts(congregationId, saved, saved.publisherId)
      : [];
    return { duty: saved, warnings };
  }

  /**
   * The places of the LAST Memorial that had any, newest first.
   *
   * Gathered into places rather than rows: how many stand at each is part of
   * what the congregation decided, so three at the parking stay three.
   */
  /** The congregation's own language, for the words it is given to start with. */
  private async congregationLanguage(
    congregationId: string,
  ): Promise<SupportedLanguage> {
    const c = await this.congregationRepo.findOne({
      where: { id: congregationId },
      select: { id: true, language: true },
    });
    return coerceLanguage(c?.language);
  }

  private async previousMemorialDuties(
    congregationId: string,
    weekStartDate: string,
  ): Promise<{ label: string; count: number; notes: string | null }[]> {
    const rows = await this.repo.find({
      where: {
        congregationId,
        eventType: EventType.MEMORIAL,
        weekStartDate: LessThan(weekStartDate),
      },
      order: { weekStartDate: 'DESC', slotIndex: 'ASC' },
    });
    if (rows.length === 0) return [];
    const latest = rows[0].weekStartDate;
    const places: { label: string; count: number; notes: string | null }[] = [];
    for (const r of rows) {
      if (r.weekStartDate !== latest) break;
      const label = r.customLabel ?? '';
      const last = places[places.length - 1];
      if (last && last.label === label) last.count += 1;
      else places.push({ label, count: 1, notes: r.notes ?? null });
    }
    return places;
  }

  /**
   * Move a place up or down the sheet.
   *
   * The caller sends one row of the place and which way it goes; the whole
   * place moves, because its rows are one thing to everybody who reads the
   * sheet. Positions are then renumbered from one, so no gap or duplicate can
   * accumulate over years of moving.
   *
   * Arrows rather than dragging: dragging is fiddly on a phone, would pull
   * another library into the Expo fingerprint, and cannot be checked by a
   * test. If dragging is ever wanted it lands on the same column.
   */
  async movePlace(
    congregationId: string,
    id: string,
    direction: 'up' | 'down',
  ): Promise<Duty[]> {
    const duty = await this.getOne(congregationId, id);
    await this.assertEditable(
      congregationId,
      duty.weekStartDate,
      duty.eventType,
    );
    const all = await this.repo.find({
      where: {
        congregationId,
        weekStartDate: duty.weekStartDate,
        eventType: duty.eventType,
      },
      order: { sortOrder: 'ASC', dutyType: 'ASC', slotIndex: 'ASC' },
    });

    // The places in their present order, each with the rows that belong to it.
    const places: { key: string; rows: Duty[] }[] = [];
    for (const r of all) {
      const key = `${r.dutyType}|${r.customLabel ?? ''}`;
      const last = places[places.length - 1];
      if (last && last.key === key) last.rows.push(r);
      else places.push({ key, rows: [r] });
    }

    const from = places.findIndex((p) => p.rows.some((r) => r.id === id));
    const to = direction === 'up' ? from - 1 : from + 1;
    // Already at the edge: nothing to do, and nothing to complain about — the
    // arrow is simply spent.
    if (from < 0 || to < 0 || to >= places.length) return all;

    const [moved] = places.splice(from, 1);
    places.splice(to, 0, moved);

    let order = 0;
    const toSave: Duty[] = [];
    for (const place of places) {
      order += 1;
      for (const r of place.rows) {
        if (r.sortOrder !== order) {
          r.sortOrder = order;
          toSave.push(r);
        }
      }
    }
    if (toSave.length > 0) await this.repo.save(toSave);
    return this.list(congregationId, {
      weekStart: duty.weekStartDate,
      eventType: duty.eventType,
    });
  }

  /**
   * Rename a place — ALL of its rows at once.
   *
   * «Стоянка» is three rows sharing a label; renaming one would split the
   * group in two and the screen would show two places where the congregation
   * has one. So the label is changed for every row of that place in that week
   * and that meeting.
   *
   * ONLY a place the congregation named itself. A predefined duty takes its
   * name from the translations — «Сцена» in Russian, «Bühne» in German — and
   * writing over it would break the language for everybody else. That is the
   * same line the delete button already draws.
   *
   * Nothing here can reach the starting lists: those live in the code, and
   * duties are keyed by week and meeting, so a rename touches one week only.
   */
  async renamePlace(
    congregationId: string,
    id: string,
    label: string,
  ): Promise<Duty[]> {
    const duty = await this.getOne(congregationId, id);
    await this.assertEditable(
      congregationId,
      duty.weekStartDate,
      duty.eventType,
    );
    if (duty.dutyType !== DutyType.CUSTOM) {
      throw new ConflictException(
        refusal(
          'DUTY_ONLY_OWN_RENAME',
          'Only a duty the congregation added itself can be renamed.',
        ),
      );
    }
    const rows = await this.repo.find({
      where: {
        congregationId,
        weekStartDate: duty.weekStartDate,
        eventType: duty.eventType,
        dutyType: DutyType.CUSTOM,
        // A place without a name is that place, not «every place» (27.11.2026).
        customLabel: duty.customLabel ?? IsNull(),
      },
    });
    const before = duty.customLabel;
    for (const r of rows) r.customLabel = label;
    await this.repo.save(rows);
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'duty',
      entityId: id,
      before: { customLabel: before },
      after: { customLabel: label },
      fields: ['customLabel'],
    });
    return rows;
  }

  /**
   * Remove a place with everybody standing at it.
   *
   * The bin on a row takes ONE person off a place — replacing one of the three
   * at the parking is ordinary work. Removing the parking itself meant
   * pressing it three times, so this does the whole place in one go.
   *
   * Own places only, for the same reason as the rename.
   */
  async removePlace(congregationId: string, id: string): Promise<void> {
    const duty = await this.getOne(congregationId, id);
    await this.assertEditable(
      congregationId,
      duty.weekStartDate,
      duty.eventType,
    );
    if (duty.dutyType !== DutyType.CUSTOM) {
      throw new ConflictException(
        refusal(
          'DUTY_ONLY_OWN_REMOVE',
          'Only a duty the congregation added itself can be removed this way.',
        ),
      );
    }
    const rows = await this.repo.find({
      where: {
        congregationId,
        weekStartDate: duty.weekStartDate,
        eventType: duty.eventType,
        dutyType: DutyType.CUSTOM,
        // A place without a name is that place, not «every place» (27.11.2026).
        customLabel: duty.customLabel ?? IsNull(),
      },
    });
    const kept = rows.map(snapshotOf);
    await this.repo.remove(rows);
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'duty',
      entityId: id,
      action: 'DELETE',
      detail: {
        weekStartDate: duty.weekStartDate,
        eventType: duty.eventType,
        label: duty.customLabel ?? null,
        rows: rows.length,
      },
      kept: { rows: kept, whole: true },
    });
    await this.tellMemorialRemoved(congregationId, kept, duty);
  }

  async remove(congregationId: string, id: string): Promise<void> {
    const duty = await this.getOne(congregationId, id);
    await this.assertEditable(
      congregationId,
      duty.weekStartDate,
      duty.eventType,
    );
    const kept = [snapshotOf(duty)];
    // The last row of its place: the bin took the place away whole.
    const siblings = await this.repo.count({
      where: {
        congregationId,
        weekStartDate: duty.weekStartDate,
        eventType: duty.eventType,
        dutyType: duty.dutyType,
        customLabel: duty.customLabel ?? IsNull(),
        id: Not(duty.id),
      },
    });
    await this.repo.remove(duty);
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'duty',
      entityId: id,
      action: 'DELETE',
      subjectId: duty.publisherId ?? null,
      detail: {
        weekStartDate: duty.weekStartDate,
        eventType: duty.eventType,
        label: duty.customLabel ?? null,
      },
      kept: { rows: kept, whole: siblings === 0 },
    });
    await this.tellMemorialRemoved(congregationId, kept, duty);
  }

  /**
   * Taken off an announced Memorial by the bin, the brother hears it — as
   * he does when someone is put in his place (assign). Until 1 December 2026
   * only a replacement told him; a removal left him expecting to serve.
   */
  private async tellMemorialRemoved(
    congregationId: string,
    rows: DutySnapshot[],
    duty: { weekStartDate: string; eventType: EventType },
  ): Promise<void> {
    if (
      duty.eventType !== EventType.MEMORIAL &&
      duty.eventType !== EventType.SPECIAL
    )
      return;
    for (const r of rows) {
      if (!r.publisherId) continue;
      await this.memorial?.tellChange(
        congregationId,
        duty.weekStartDate,
        {
          added: null,
          removed: r.publisherId,
          label: r.customLabel || r.dutyType,
        },
        duty.eventType,
      );
    }
  }

  /**
   * The rows, back in one go — or none. A place of its own whose number was
   * given to a new place since takes the next free one (the number only
   * keeps rows apart); a place of the code's list whose slot is filled is
   * refused. Nor does it come back into a sheet whose order has moved under
   * it: a row at its old position must be its own place, and its own place
   * must still stand where it stood.
   */
  private putBack(
    congregationId: string,
    rows: DutySnapshot[],
    /** The deletion took the place away whole, not one row of it. */
    whole: boolean,
  ): Promise<Duty[]> {
    const { weekStartDate, eventType } = rows[0];
    return this.repo.manager.transaction(async (m) => {
      const sheet = await m.find(Duty, {
        where: { congregationId, weekStartDate, eventType },
      });
      const samePlace = (a: DutySnapshot | Duty, b: DutySnapshot | Duty) =>
        a.dutyType === b.dutyType &&
        (a.customLabel ?? null) === (b.customLabel ?? null);
      // A place of its own gone whole (no row of it left) whose position a
      // new place took since goes to the end; anything else at its old
      // position, or its own place standing elsewhere, means the sheet moved
      // under it.
      const wholeCustomGone =
        whole &&
        rows.every(
          (r) =>
            r.dutyType === DutyType.CUSTOM &&
            !sheet.some((c) => samePlace(c, r)),
        );
      let order = rows;
      if (
        wholeCustomGone &&
        sheet.some((c) => rows.some((r) => c.sortOrder === r.sortOrder))
      ) {
        const end = Math.max(0, ...sheet.map((c) => c.sortOrder)) + 1;
        order = rows.map((r) => ({ ...r, sortOrder: end }));
      }
      const moved = order.some((r) =>
        sheet.some((c) =>
          c.sortOrder === r.sortOrder
            ? !samePlace(c, r)
            : r.dutyType === DutyType.CUSTOM && samePlace(c, r),
        ),
      );
      if (moved) {
        throw new ConflictException(
          refusal(
            'DUTY_SHEET_CHANGED',
            'The sheet has changed since; nothing was brought back.',
          ),
        );
      }
      const used = new Set(sheet.map((c) => `${c.dutyType}:${c.slotIndex}`));
      const taken = order.some((r) => used.has(`${r.dutyType}:${r.slotIndex}`));
      // A slot filled since is refused — a refilled sheet, a brother added
      // to the same place — except for a place of its own deleted whole,
      // whose number only kept rows apart: it comes back under fresh
      // numbers, in its old order (review, 1 December 2026).
      if (taken && !wholeCustomGone) {
        throw new ConflictException(
          refusal(
            'DUTY_SLOT_TAKEN',
            'That place has been filled since; nothing was brought back.',
          ),
        );
      }
      let values = order;
      if (taken) {
        let next =
          Math.max(
            -1,
            ...sheet
              .filter((c) => c.dutyType === DutyType.CUSTOM)
              .map((c) => c.slotIndex),
          ) + 1;
        values = [...order]
          .sort((a, b) => a.slotIndex - b.slotIndex)
          .map((r) => ({ ...r, slotIndex: next++ }));
      }
      await m.insert(
        Duty,
        values.map((r) => ({ ...r, congregationId })),
      );
      return m.find(Duty, {
        where: { congregationId, id: In(rows.map((r) => r.id)) },
        order: { sortOrder: 'ASC', slotIndex: 'ASC' },
      });
    });
  }

  /**
   * «Отменить» after the bin (1 December 2026): the very rows come back —
   * same ids, places, order, people, notes — from the snapshot the deletion
   * kept in the journal. Not soft deletion: a kept row would hold its slot
   * (uq_duty_slot), and «Заполнить неделю» inserts with ON CONFLICT DO
   * NOTHING, so the sheet would silently lack the place.
   *
   * Only the last word on that duty, and only a person's deletion; not into
   * a frozen week; not over a slot someone has filled since (all or none);
   * not with a person who may no longer serve. The warnings of an ordinary
   * assignment come back with it, and an announced Memorial tells the
   * brother he is on again.
   */
  async restore(
    congregationId: string,
    id: string,
  ): Promise<{ duties: Duty[]; warnings: DutyWarning[] }> {
    // Through the entity, not raw SQL: «before» is stored encrypted.
    const last = await this.repo.manager.findOne(AuditLog, {
      where: {
        congregationId,
        entityType: 'duty',
        entityId: id,
        action: Not('DENY'),
      },
      order: { createdAt: 'DESC' },
    });
    const snapshot = last?.beforeJson
      ? (JSON.parse(last.beforeJson) as {
          rows?: DutySnapshot[];
          whole?: boolean;
        })
      : null;
    const rows = snapshot?.rows ?? [];
    if (last?.action === 'RESTORE') {
      // Twice is once — while the rows are still there to show it.
      const back = await this.repo.find({
        where: { congregationId, id: In(rows.map((r) => r.id)) },
      });
      if (back.length === rows.length) return { duties: back, warnings: [] };
    }
    if (
      last?.action !== 'DELETE' ||
      last.source !== 'user' ||
      rows.length === 0
    ) {
      throw new ConflictException(
        refusal('DUTY_NOT_RESTORABLE', 'This duty cannot be brought back.'),
      );
    }
    // «Отменить» is for the moment after the bin, not for weeks later: the
    // sheet keeps changing without a word on this duty — a place renamed,
    // moved, dropped from the template — and an old row put back into it
    // would split a place or bring back one nobody keeps (review,
    // 1 December 2026).
    if (Date.now() - last.createdAt.getTime() > DUTY_UNDO_WINDOW_MS) {
      throw new ConflictException(
        refusal(
          'DUTY_UNDO_EXPIRED',
          'Too late to bring this duty back; add it again.',
        ),
      );
    }
    const { weekStartDate, eventType } = rows[0];
    await this.assertEditable(congregationId, weekStartDate, eventType);
    await assertAssignable(
      this.repo.manager,
      congregationId,
      rows.map((r) => r.publisherId),
    );
    const ids = rows.map((r) => r.id);
    let restored: Duty[];
    try {
      restored = await this.putBack(congregationId, rows, !!snapshot?.whole);
    } catch (e) {
      // Two taps at once: the other one put them back first.
      if ((e as { code?: string }).code !== '23505') throw e;
      const back = await this.repo.find({
        where: { congregationId, id: In(ids) },
      });
      if (back.length !== ids.length) {
        // Or a sheet filled in that very moment took a slot.
        throw new ConflictException(
          refusal(
            'DUTY_SLOT_TAKEN',
            'That place has been filled since; nothing was brought back.',
          ),
        );
      }
      return { duties: back, warnings: [] };
    }
    await this.auditLog.logEvent({
      tenantId: congregationId,
      entityType: 'duty',
      entityId: id,
      action: 'RESTORE',
      subjectId: rows.length === 1 ? (rows[0].publisherId ?? null) : null,
      detail: {
        weekStartDate,
        eventType,
        label: rows[0].customLabel ?? null,
        ...(rows.length > 1 ? { rows: rows.length } : {}),
      },
      kept: { rows, whole: !!snapshot?.whole },
    });
    const warnings = new Set<DutyWarning>();
    for (const d of restored) {
      if (!d.publisherId) continue;
      for (const w of await this.conflicts(congregationId, d, d.publisherId)) {
        warnings.add(w);
      }
      if (
        d.eventType === EventType.MEMORIAL ||
        d.eventType === EventType.SPECIAL
      ) {
        await this.memorial?.tellChange(
          congregationId,
          d.weekStartDate,
          {
            added: d.publisherId,
            removed: null,
            label: d.customLabel || d.dutyType,
          },
          d.eventType,
        );
      }
    }
    return { duties: restored, warnings: [...warnings] };
  }

  // ─── The congregation's places ───────────────────────────────────────────

  /**
   * The places of one kind of meeting, for the screen that keeps them: the
   * kept ones (or the code's list while none are kept), and the places of the
   * latest meeting held, for «взять с последней встречи» — the places a
   * congregation added by hand before it could keep them are on its sheets.
   */
  async getPlaces(
    congregationId: string,
    kind: PlaceKind,
  ): Promise<{
    stored: boolean;
    places: PlaceSpec[];
    latestSheet: { weekStartDate: string; places: PlaceSpec[] } | null;
  }> {
    const today = await this.clock.todayFor(congregationId);
    const stored = await this.places.stored(congregationId, kind);
    const places = effectivePlaces(
      stored,
      await this.micCount(congregationId, today),
    );
    const eventType =
      kind === 'midweek' ? EventType.MIDWEEK : EventType.WEEKEND;
    const latest = await this.repo.findOne({
      where: {
        congregationId,
        eventType,
        weekStartDate: LessThan(addDaysISO(mondayOf(today), 7)),
      },
      order: { weekStartDate: 'DESC' },
    });
    let latestSheet: { weekStartDate: string; places: PlaceSpec[] } | null =
      null;
    if (latest) {
      const rows = await this.repo.find({
        where: {
          congregationId,
          eventType,
          weekStartDate: latest.weekStartDate,
        },
        order: { sortOrder: 'ASC', slotIndex: 'ASC' },
      });
      latestSheet = {
        weekStartDate: latest.weekStartDate,
        places: placesOfSheet(rows, stored),
      };
    }
    return { stored: stored.length > 0, places, latestSheet };
  }

  /**
   * What saving these places would do to the sheets already made for meetings
   * still ahead — and, with `write`, doing it. A meeting already held is never
   * touched (its duties are history from the midnight after it).
   */
  async changePlaces(
    congregationId: string,
    kind: PlaceKind,
    input: PlaceSpec[],
    write: boolean,
  ): Promise<{
    meetings: number;
    kept: {
      weekStartDate: string;
      date: string | null;
      label: string;
      dutyType: DutyType;
      customLabel: string | null;
      publisherId: string;
      publisherName: string | null;
    }[];
    places: PlaceSpec[];
  }> {
    const problem = placesProblem(input);
    if (problem) {
      throw new BadRequestException(refusal('DUTY_PLACES_INVALID', problem));
    }
    const next = normalisePlaces(input);
    const stored = await this.places.stored(congregationId, kind);

    // A place of the congregation's own, renamed: known by its id.
    const renames = new Map<string, string>();
    for (const p of next) {
      if (!p.id || p.dutyType !== DutyType.CUSTOM) continue;
      const was = stored.find((s) => s.id === p.id);
      if (
        was?.customLabel &&
        p.customLabel &&
        was.customLabel.trim() !== p.customLabel
      ) {
        renames.set(was.customLabel.trim(), p.customLabel);
      }
    }

    const today = await this.clock.todayFor(congregationId);
    const eventType =
      kind === 'midweek' ? EventType.MIDWEEK : EventType.WEEKEND;
    const rows = await this.repo.find({
      where: {
        congregationId,
        eventType,
        weekStartDate: MoreThanOrEqual(addDaysISO(today, -6)),
      },
      order: { weekStartDate: 'ASC', sortOrder: 'ASC', slotIndex: 'ASC' },
    });
    const byWeek = new Map<string, Duty[]>();
    for (const r of rows) {
      byWeek.set(r.weekStartDate, [...(byWeek.get(r.weekStartDate) ?? []), r]);
    }
    const weeks = [...byWeek.keys()];
    const rules = await this.weekRules.forWeeks(congregationId, weeks);

    const plans: {
      week: string;
      date: string | null;
      plan: ReturnType<typeof planSheet>;
    }[] = [];
    for (const week of weeks) {
      const r = rules.get(week);
      const date = r?.dateOf(kind) ?? null;
      // Still ahead, or today: the same line assertEditable draws.
      if (date && date < today) continue;
      const old =
        stored.length > 0
          ? stored
          : defaultPlaces(r?.version?.microphoneSlots ?? null);
      const plan = planSheet(
        (byWeek.get(week) ?? []).map(toSheetRow),
        old,
        next,
        renames,
      );
      if (!planIsEmpty(plan) || plan.kept.length > 0) {
        plans.push({ week, date, plan });
      }
    }

    const keptIds = [
      ...new Set(
        plans.flatMap((p) => p.plan.kept.map((k) => k.publisherId as string)),
      ),
    ];
    const names = new Map<string, string>();
    if (keptIds.length > 0) {
      for (const p of await this.publisherRepo.find({
        where: { congregationId, id: In(keptIds) },
        select: { id: true, displayName: true },
      })) {
        names.set(p.id, p.displayName);
      }
    }
    const kept = plans.flatMap((p) =>
      p.plan.kept.map((k) => ({
        weekStartDate: p.week,
        date: p.date,
        label:
          k.dutyType === DutyType.CUSTOM ? (k.customLabel ?? '') : k.dutyType,
        dutyType: k.dutyType,
        customLabel: k.customLabel,
        publisherId: k.publisherId as string,
        publisherName: names.get(k.publisherId as string) ?? null,
      })),
    );
    const meetings = plans.filter((p) => !planIsEmpty(p.plan)).length;

    if (!write) return { meetings, kept, places: next };

    await this.repo.manager.transaction(async (m) => {
      for (const { week, plan } of plans) {
        if (plan.remove.length > 0) {
          await m.delete(Duty, { congregationId, id: In(plan.remove) });
        }
        for (const u of plan.update) {
          const { id, ...fields } = u;
          await m.update(Duty, { congregationId, id }, fields);
        }
        if (plan.insert.length > 0) {
          await m
            .createQueryBuilder()
            .insert()
            .into(Duty)
            .values(
              plan.insert.map((r) => ({
                ...r,
                congregationId,
                weekStartDate: week,
                eventType,
                publisherId: null,
              })),
            )
            .orIgnore()
            .execute();
        }
      }
    });
    const saved = await this.places.replace(congregationId, kind, next);
    await this.auditLog.logUpdate({
      tenantId: congregationId,
      entityType: 'duty_places',
      entityId: congregationId,
      before: { [kind]: describePlaces(stored) },
      after: { [kind]: describePlaces(next) },
      fields: [kind],
    });
    return { meetings, kept, places: saved };
  }

  // ─── A month on one screen ───────────────────────────────────────────────

  /**
   * Every meeting of a month with its places — the sheet where one was made,
   * the congregation's places where none was (nothing is written for a week
   * nobody touched) — and how much each person already carries that month.
   *
   * «Carries» counts duties AND parts of the programme (Lionel, 27 October
   * 2026: cleaning and the carts are not counted). It answers both of the
   * coordinator's questions: who has nothing this month, and who is still
   * free at one meeting.
   */
  async month(congregationId: string, month: string): Promise<MonthOfDuties> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException(
        refusal('MONTH_INVALID', 'Month must be YYYY-MM.'),
      );
    }
    const first = `${month}-01`;
    const next = new Date(`${first}T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const after = next.toISOString().slice(0, 10);
    const weeks: string[] = [];
    for (let w = mondayOf(first); w < after; w = addDaysISO(w, 7)) {
      weeks.push(w);
    }
    const lastWeek = weeks[weeks.length - 1];
    const today = await this.clock.todayFor(congregationId);

    const [rules, duties, parts, stored] = await Promise.all([
      this.weekRules.forWeeks(congregationId, weeks),
      this.repo.find({
        where: {
          congregationId,
          weekStartDate: Between(weeks[0], lastWeek),
          eventType: In([
            EventType.MIDWEEK,
            EventType.WEEKEND,
            EventType.SPECIAL,
          ]),
        },
        order: { sortOrder: 'ASC', slotIndex: 'ASC' },
      }),
      this.assignmentRepo.find({
        where: {
          congregationId,
          weekStartDate: Between(weeks[0], lastWeek),
          eventType: In([EventType.MIDWEEK, EventType.WEEKEND]),
        },
        select: {
          id: true,
          weekStartDate: true,
          eventType: true,
          partKey: true,
          publisherId: true,
          assistantPublisherId: true,
          speakerName: true,
          status: true,
        },
      }),
      this.places.storedAll(congregationId),
    ]);

    const key = (w: string, e: string) => `${w}|${e}`;
    const dutyRows = new Map<string, Duty[]>();
    for (const d of duties) {
      const k = key(d.weekStartDate, d.eventType);
      dutyRows.set(k, [...(dutyRows.get(k) ?? []), d]);
    }
    const partPeople = new Map<string, Set<string>>();
    const partRows = new Map<string, Assignment[]>();
    for (const a of parts) {
      const pk = key(a.weekStartDate, a.eventType);
      partRows.set(pk, [...(partRows.get(pk) ?? []), a]);
      if (a.status === AssignmentStatus.CANCELLED) continue;
      const k = key(a.weekStartDate, a.eventType);
      const set = partPeople.get(k) ?? new Set<string>();
      if (a.publisherId) set.add(a.publisherId);
      if (a.assistantPublisherId) set.add(a.assistantPublisherId);
      partPeople.set(k, set);
    }

    const meetings: MonthMeeting[] = [];
    const load = new Map<string, { duties: number; parts: number }>();
    const bump = (id: string, field: 'duties' | 'parts') => {
      const l = load.get(id) ?? { duties: 0, parts: 0 };
      l[field] += 1;
      load.set(id, l);
    };

    for (const week of weeks) {
      const r = rules.get(week);
      if (!r) continue;
      if (!r.meetingsHeld) {
        const days = r.congressDays.filter((d) => d >= first && d < after);
        if (days.length > 0) {
          meetings.push({
            weekStartDate: week,
            eventType: null,
            date: days[0],
            time: null,
            held: false,
            notHeld: 'congress',
            locked: true,
            hasSheet: false,
            rows: [],
            partPublisherIds: [],
            programme: null,
          });
        }
        continue;
      }
      for (const kind of ['midweek', 'weekend'] as const) {
        const date = r.dateOf(kind);
        if (!date || date < first || date >= after) continue;
        const eventType =
          kind === 'midweek' ? EventType.MIDWEEK : EventType.WEEKEND;
        // The meeting's own hour, an event «with changes» included.
        const time = r.timeOf(kind);
        const notHeld =
          r.memorialTakes === kind
            ? ('memorial' as const)
            : r.replacedBy(kind) || r.specialTakes === kind
              ? ('event' as const)
              : null;
        if (notHeld) {
          meetings.push({
            weekStartDate: week,
            eventType,
            date,
            time,
            held: false,
            notHeld,
            locked: true,
            hasSheet: false,
            rows: [],
            partPublisherIds: [],
            programme: null,
          });
          continue;
        }
        const existing = dutyRows.get(key(week, eventType)) ?? [];
        const kindPlaces = effectivePlaces(
          stored[kind],
          r.version?.microphoneSlots ?? null,
        );
        const rows: MonthRow[] =
          existing.length > 0
            ? existing.map((d) => ({
                id: d.id,
                dutyType: d.dutyType,
                customLabel: d.customLabel,
                slotIndex: d.slotIndex,
                sortOrder: d.sortOrder,
                notes: d.notes,
                publisherId: d.publisherId,
                capability: capabilityOfPlace(
                  d.dutyType,
                  d.customLabel,
                  kindPlaces,
                ),
                inTemplate: kindPlaces.some((p) => placeKey(p) === placeKey(d)),
              }))
            : rowsOfPlaces(kindPlaces).map((d) => ({
                id: null,
                ...d,
                publisherId: null,
                capability: capabilityOfPlace(
                  d.dutyType,
                  d.customLabel,
                  kindPlaces,
                ),
                inTemplate: true,
              }));
        const people = partPeople.get(key(week, eventType)) ?? new Set();
        for (const d of rows) if (d.publisherId) bump(d.publisherId, 'duties');
        for (const id of people) bump(id, 'parts');
        meetings.push({
          weekStartDate: week,
          eventType,
          date,
          time,
          held: true,
          notHeld: null,
          locked: date < today,
          hasSheet: existing.length > 0,
          rows,
          partPublisherIds: [...people],
          programme: countProgramme(partRows.get(key(week, eventType)) ?? []),
        });
      }

      // A special meeting of a visit (R-12): its places stand in the same
      // table, as an ordinary meeting's do — with the weekend's set until its
      // sheet is made. Its programme is its own sheet, not counted here.
      const sp = r.special;
      if (sp && sp.date >= first && sp.date < after) {
        const existing = dutyRows.get(key(week, EventType.SPECIAL)) ?? [];
        const kindPlaces = effectivePlaces(
          stored.weekend,
          r.version?.microphoneSlots ?? null,
        );
        const rows: MonthRow[] =
          existing.length > 0
            ? existing.map((d) => ({
                id: d.id,
                dutyType: d.dutyType,
                customLabel: d.customLabel,
                slotIndex: d.slotIndex,
                sortOrder: d.sortOrder,
                notes: d.notes,
                publisherId: d.publisherId,
                capability: capabilityOfPlace(
                  d.dutyType,
                  d.customLabel,
                  kindPlaces,
                ),
                inTemplate: kindPlaces.some((p) => placeKey(p) === placeKey(d)),
              }))
            : rowsOfPlaces(kindPlaces).map((d) => ({
                id: null,
                ...d,
                publisherId: null,
                capability: capabilityOfPlace(
                  d.dutyType,
                  d.customLabel,
                  kindPlaces,
                ),
                inTemplate: true,
              }));
        for (const d of rows) if (d.publisherId) bump(d.publisherId, 'duties');
        meetings.push({
          weekStartDate: week,
          eventType: EventType.SPECIAL,
          date: sp.date,
          time: sp.time ? sp.time.slice(0, 5) : null,
          held: true,
          notHeld: null,
          locked: sp.date < today,
          hasSheet: existing.length > 0,
          rows,
          partPublisherIds: [],
          programme: null,
        });
      }
    }

    // When each person last stood at a meeting, before this month — so the
    // picker can float up whoever has waited longest.
    const lastRows: {
      publisher_id: string;
      week: string;
      event_type: string;
    }[] = await this.repo.query(
      `SELECT DISTINCT ON (publisher_id) publisher_id, to_char(week_start_date, 'YYYY-MM-DD') AS week, event_type
           FROM duties
          WHERE congregation_id = $1 AND publisher_id IS NOT NULL
            AND event_type IN ('midweek', 'weekend') AND week_start_date < $2
          ORDER BY publisher_id, week_start_date DESC, event_type DESC`,
      [congregationId, weeks[0]],
    );
    const lastWeeks = [...new Set(lastRows.map((r) => r.week))];
    const lastRules =
      lastWeeks.length > 0
        ? await this.weekRules.forWeeks(congregationId, lastWeeks)
        : new Map<string, WeekRules>();
    const lastDuty = new Map<string, string>();
    for (const r of lastRows) {
      const date =
        lastRules
          .get(r.week)
          ?.dateOf(r.event_type === 'midweek' ? 'midweek' : 'weekend') ??
        r.week;
      lastDuty.set(r.publisher_id, date);
    }

    const ids = new Set([...load.keys(), ...lastDuty.keys()]);
    return {
      month,
      meetings: meetings.sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          String(a.eventType).localeCompare(String(b.eventType)),
      ),
      load: [...ids].map((publisherId) => ({
        publisherId,
        duties: load.get(publisherId)?.duties ?? 0,
        parts: load.get(publisherId)?.parts ?? 0,
        lastDutyBefore: lastDuty.get(publisherId) ?? null,
      })),
    };
  }

  /**
   * Put a person at a place of a meeting that may have no sheet yet — a cell
   * of the month table. The sheet is cut first (the same way opening the
   * meeting would), then the place's `ordinal`-th row is assigned.
   */
  async assignPlace(
    congregationId: string,
    dto: {
      weekStartDate: string;
      eventType: EventType;
      dutyType: DutyType;
      customLabel?: string | null;
      ordinal: number;
      publisherId: string | null;
    },
  ): Promise<DutyWithWarnings> {
    const where = {
      congregationId,
      weekStartDate: dto.weekStartDate,
      eventType: dto.eventType,
    };
    if ((await this.repo.count({ where })) === 0) {
      await this.generateWeek(congregationId, {
        weekStartDate: dto.weekStartDate,
        eventType: dto.eventType,
      });
    }
    const wanted = placeKey({
      dutyType: dto.dutyType,
      customLabel: dto.customLabel ?? null,
    });
    const rows = (
      await this.repo.find({ where, order: { slotIndex: 'ASC' } })
    ).filter((r) => placeKey(r) === wanted);
    const row = rows[dto.ordinal];
    if (!row) {
      throw new ConflictException(
        refusal(
          'DUTY_PLACE_NOT_FOUND',
          'That place is not on this meeting’s sheet.',
        ),
      );
    }
    return this.assign(congregationId, row.id, {
      publisherId: dto.publisherId,
    });
  }
}

/** A template as the journal keeps it: short, readable, enough to compare. */
function describePlaces(places: PlaceSpec[]): string {
  return places
    .map(
      (p) =>
        `${p.dutyType === DutyType.CUSTOM ? p.customLabel : p.dutyType}×${p.count}`,
    )
    .join(', ');
}

function toSheetRow(d: Duty): SheetRow {
  return {
    id: d.id,
    dutyType: d.dutyType,
    customLabel: d.customLabel,
    slotIndex: d.slotIndex,
    sortOrder: d.sortOrder,
    notes: d.notes,
    publisherId: d.publisherId,
  };
}

/**
 * The places a sheet holds, in its order — what «взять с последней встречи»
 * offers. A congregation's own place keeps the capability its template gave
 * it, if the template still has it.
 */
function placesOfSheet(rows: Duty[], stored: PlaceSpec[]): PlaceSpec[] {
  const out: PlaceSpec[] = [];
  const index = new Map<string, PlaceSpec>();
  for (const r of rows) {
    const key = placeKey(r);
    const have = index.get(key);
    if (have) {
      have.count += 1;
      continue;
    }
    const place: PlaceSpec = {
      id: null,
      dutyType: r.dutyType,
      customLabel: r.dutyType === DutyType.CUSTOM ? r.customLabel : null,
      count: 1,
      notes: r.notes ?? null,
      capability:
        r.dutyType === DutyType.CUSTOM
          ? capabilityOfPlace(r.dutyType, r.customLabel, stored)
          : null,
    };
    index.set(key, place);
    out.push(place);
  }
  return out;
}

export interface MonthRow {
  /** Null for a place of a meeting whose sheet is not made yet. */
  id: string | null;
  dutyType: DutyType;
  customLabel: string | null;
  slotIndex: number;
  sortOrder: number;
  notes: string | null;
  publisherId: string | null;
  /** Whose card qualifies; null — anybody. */
  capability: string | null;
  /** False for a place only this meeting has (added for it, or since removed from the template). */
  inTemplate: boolean;
}

export interface MonthMeeting {
  weekStartDate: string;
  /** Null for a convention week, which has no meetings at all. */
  eventType: EventType | null;
  date: string;
  time: string | null;
  held: boolean;
  notHeld: 'congress' | 'memorial' | 'event' | null;
  /** The day is past: its duties are history. */
  locked: boolean;
  hasSheet: boolean;
  rows: MonthRow[];
  /** Who has a part of the programme at this meeting. */
  partPublisherIds: string[];
  /**
   * How far its programme is filled — the same count as «Собрание». The
   * empty places are filled by turns only where it is complete (Lionel,
   * 27 October 2026: «почти готова» is exactly where a clash would come).
   * Null for a meeting not held.
   */
  programme: ProgrammeReadiness | null;
}

export interface MonthOfDuties {
  month: string;
  meetings: MonthMeeting[];
  load: {
    publisherId: string;
    duties: number;
    parts: number;
    /** The day of the last duty before this month, or null. */
    lastDutyBefore: string | null;
  }[];
}

/** How long after the bin «Отменить» may put a duty back. */
const DUTY_UNDO_WINDOW_MS = 10 * 60 * 1000;

/** A deleted duty row, whole — enough to put the very row back. */
interface DutySnapshot {
  id: string;
  weekStartDate: string;
  eventType: EventType;
  dutyType: DutyType;
  slotIndex: number;
  sortOrder: number;
  customLabel: string | null;
  publisherId: string | null;
  notes: string | null;
}

function snapshotOf(d: Duty): DutySnapshot {
  return {
    id: d.id,
    weekStartDate: d.weekStartDate,
    eventType: d.eventType,
    dutyType: d.dutyType,
    slotIndex: d.slotIndex,
    sortOrder: d.sortOrder,
    customLabel: d.customLabel ?? null,
    publisherId: d.publisherId ?? null,
    notes: d.notes ?? null,
  };
}
