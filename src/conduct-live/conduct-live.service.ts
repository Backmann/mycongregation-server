import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import { ConductLive } from '../entities/conduct-live.entity';
import { MAIN_ROOM } from '../entities/conduct-room';
import { Assignment } from '../entities/assignment.entity';
import { Publisher } from '../entities/publisher.entity';
import { Duty } from '../entities/duty.entity';
import { UserRole } from '../common/enums/user-role.enum';
import { EventType } from '../common/enums/event-type.enum';
import { runsIt, timekeeperOf } from '../common/timekeeper';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { refusal } from '../common/errors/refusal';
import { AuditLogService } from '../audit-log/audit-log.service';
import { AssignmentStatus } from '../common/enums/assignment-status.enum';
import {
  CLOSING_PRAYER_PART,
  PUBLIC_TALK_PART,
  closingPrayerOf,
  guestKeyOf,
} from '../common/closing-prayer';
import { isUniqueViolation } from '../common/un-delete';
import {
  isCongregationElder,
  isConductOverseer,
} from '../common/conduct-overseer';
import {
  CHAIRMAN_PART_KEY,
  conductKind,
  type ConductKind,
} from '../common/conduct-kind';
import { MeetingDayService } from '../conduct-runs/meeting-day.service';

/** How long a live row is kept — a day; the meeting is long over by then. */
export const CONDUCT_LIVE_KEEP_MS = 24 * 60 * 60 * 1000;
/**
 * A rehearsal (R-73) left alone this long is over: the stage screen stops
 * showing it and the nightly clean-up removes it.
 */
export const CONDUCT_PRACTICE_KEEP_MS = 2 * 60 * 60 * 1000;
/** The largest state the screen may store (a run is a few hundred bytes). */
const MAX_STATE_CHARS = 32_000;
/** No part lasts longer between two taps: the study's hour, and as much again. */
const HOLDS_MS = 2 * 60 * 60 * 1000;

export interface ConductLiveView {
  weekStartDate: string;
  epoch: number;
  state: Record<string, unknown>;
  controllerUserId: string;
  controllerName: string | null;
  /** Whether the asking DEVICE is the one whose taps count. */
  mine: boolean;
  /**
   * The asking account runs it — on another of its devices (18 October
   * 2026): this one watches and says «вы ведёте время на другом устройстве».
   */
  mineElsewhere: boolean;
  controllerSeenAt: string;
  chairmanSeenAt: string | null;
  updatedAt: string;
}

/**
 * Who the asker is for this meeting — so the screen knows, without reading
 * the duties itself, whether he may run it and whether a timekeeper is named
 * (the chairman then opens watching, not running).
 */
export interface ConductLiveRoles {
  mayRun: boolean;
  isChairman: boolean;
  isTimekeeper: boolean;
  hasTimekeeper: boolean;
  timekeeperName: string | null;
  /** Nobody is named: the brother on the Zoom stands in (R-86). */
  timekeeperReserve: boolean;
  /**
   * When the screen on the stage last asked for this meeting (R-84): the one
   * who is to run it sees, before it begins, that the screen is on the line.
   * Null: not since this server started, or the asker does not run it.
   */
  stageSeenAt: string | null;
}

/**
 * A midweek meeting while it runs (entities/conduct-live.entity.ts).
 *
 * WHO RUNS IT: the chairman of that week, the timekeeper named for that
 * meeting (duty «Ведущий времени»), and an admin — one of them at a time.
 * The first to start becomes the controller; any of the three may take over
 * (`take`), and from then on only the new one's writes are accepted.
 * One DEVICE of that account, too (18 October 2026): the account's other
 * devices watch until they take over (entities/conduct-live.entity.ts).
 *
 * WHO WATCHES: those three, every elder (18 October 2026), and those who
 * oversee how the meeting runs —
 * the admins, the counsel brother and the Life and Ministry overseer
 * (common/conduct-overseer.ts; Lionel, 16 October 2026 — on 15 October it
 * was every appointed brother). It shows who has which part and how long it
 * is taking; nobody else has a task that needs it.
 *
 * EVERY ANSWER CARRIES THE SERVER'S TIME. The devices' clocks disagree by
 * seconds; times in the state are server time, and each device corrects by
 * the difference.
 *
 * A READ IS ALSO A SIGN OF LIFE. The controller's device asks every few
 * seconds anyway (to learn of a take-over), so its asking is what tells the
 * chairman «ведущий на связи». The same for the chairman, the other way.
 */
@Injectable()
export class ConductLiveService {
  constructor(
    @InjectRepository(ConductLive)
    private readonly live: Repository<ConductLive>,
    @InjectRepository(Assignment)
    private readonly assignments: Repository<Assignment>,
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    @InjectRepository(Duty)
    private readonly duties: Repository<Duty>,
    private readonly meetingDay: MeetingDayService,
    @Optional()
    private readonly auditLog?: AuditLogService,
  ) {}

  /**
   * When each congregation's stage screen last asked, and for which meeting.
   * In memory on purpose: it asks every two seconds, so a new server knows
   * it again at once, and nothing of it is worth keeping.
   */
  private readonly stageSeen = new Map<string, { of: string; at: Date }>();

  /**
   * When the meeting's programme last changed (22 October 2026): the newest
   * edit, removal included, of its rows. Every watching screen asks every two
   * seconds anyway; with this in the answer a brother put in at the last
   * minute is on every screen at the next ask, instead of whenever the screen
   * happened to read the programme again.
   */
  async programmeStamp(
    congregationId: string,
    weekStartDate: string,
    kind: ConductKind,
  ): Promise<string | null> {
    const row = await this.assignments
      .createQueryBuilder('a')
      .withDeleted()
      .select('greatest(max(a.updated_at), max(a.deleted_at))', 'stamp')
      .where('a.congregation_id = :congregationId', { congregationId })
      .andWhere('a.week_start_date = :week', {
        week: this.monday(weekStartDate),
      })
      .andWhere('a.event_type = :kind', { kind })
      .getRawOne<{ stamp: Date | string | null }>();
    const stamp = row?.stamp ?? null;
    return stamp ? new Date(stamp).toISOString() : null;
  }

  /** The Monday, or a refusal. */
  private monday(value: string): string {
    const day = (value ?? '').slice(0, 10);
    const d = new Date(`${day}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      Number.isNaN(d.getTime()) ||
      d.getUTCDay() !== 1
    ) {
      throw new BadRequestException(
        refusal('WEEK_NOT_MONDAY', 'weekStartDate must be a Monday.'),
      );
    }
    return day;
  }

  /** The account behind a card, or null. */
  private async userOfPublisher(
    congregationId: string,
    publisherId: string | null | undefined,
  ): Promise<string | null> {
    if (!publisherId) return null;
    const p = await this.publishers.findOne({
      where: { id: publisherId, congregationId },
    });
    return p?.userId ?? null;
  }

  /** The chairman's account for that week's meeting of this kind, or null. */
  async chairmanUser(
    congregationId: string,
    week: string,
    kind: ConductKind = EventType.MIDWEEK,
  ): Promise<string | null> {
    const chair = await this.assignments.findOne({
      where: {
        congregationId,
        weekStartDate: week,
        eventType: kind,
        partKey: CHAIRMAN_PART_KEY[kind],
        deletedAt: IsNull(),
      },
    });
    return this.userOfPublisher(congregationId, chair?.publisherId);
  }

  /**
   * The account of whoever keeps the time at that week's meeting of this
   * kind (common/timekeeper.ts: the Zoom stands in), or null.
   */
  async timekeeperUser(
    congregationId: string,
    week: string,
    kind: ConductKind = EventType.MIDWEEK,
  ): Promise<string | null> {
    const keeper = await timekeeperOf(
      this.duties,
      this.publishers,
      congregationId,
      week,
      kind,
    );
    return keeper?.userId ?? null;
  }

  /** Chairman, timekeeper, admin — the hands that may run the meeting. */
  async mayRun(
    user: AuthenticatedUser,
    week: string,
    kind: ConductKind = EventType.MIDWEEK,
  ): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    const [chair, keeper] = await Promise.all([
      this.chairmanUser(user.congregationId, week, kind),
      this.timekeeperUser(user.congregationId, week, kind),
    ]);
    return chair === user.id || keeper === user.id;
  }

  /**
   * THE HAND THAT RUNS IT KEEPS IT (R-86, review of 29 December 2026). The
   * duties may change while the meeting is held — a timekeeper named at last,
   * another brother put on the Zoom — and the one who has been tapping since
   * the song must not be shut out in the middle of a talk, nor his result
   * lost. Until somebody takes the meeting over, it is his.
   */
  private holds(
    row: ConductLive | null,
    user: AuthenticatedUser,
    now: Date,
  ): boolean {
    // Touched lately: a run tried out at noon gives nobody the evening.
    return (
      runsIt(row, user.id) &&
      now.getTime() - new Date(row!.updatedAt).getTime() < HOLDS_MS
    );
  }

  /** Who oversees how the meeting runs (common/conduct-overseer.ts). */
  private isOverseer(
    user: AuthenticatedUser,
    kind: ConductKind,
  ): Promise<boolean> {
    return isConductOverseer(user, this.publishers, kind);
  }

  /** A meeting whose day has passed is not run any more (16 October 2026). */
  private async refuseIfOver(
    congregationId: string,
    week: string,
    kind: ConductKind,
  ) {
    if (await this.meetingDay.isOver(congregationId, week, kind)) {
      throw new ConflictException(
        refusal(
          'CONDUCT_MEETING_OVER',
          'This meeting is over; it is not run again after its day.',
        ),
      );
    }
  }

  /**
   * The meeting itself is run only on its day (R-73, 22 November 2026: a run
   * started days before showed on no stage screen and could leave a result
   * for a meeting not yet held). Before it, the screen offers a rehearsal.
   */
  private async refuseIfBefore(
    congregationId: string,
    week: string,
    kind: ConductKind,
  ) {
    if (await this.meetingDay.isBefore(congregationId, week, kind)) {
      throw new ConflictException(
        refusal(
          'CONDUCT_NOT_TODAY',
          'The meeting is run on its day; before it, run a rehearsal.',
        ),
      );
    }
  }

  /**
   * Before the meeting, or on its day before the meeting starts (R-14): once
   * the meeting runs, no rehearsal of it.
   */
  private async refusePracticeAfterStart(
    congregationId: string,
    week: string,
    kind: ConductKind,
  ) {
    if (await this.findRow(congregationId, week, kind, false)) {
      throw new ConflictException(
        refusal(
          'CONDUCT_PRACTICE_AFTER_START',
          'This meeting runs now; a rehearsal is for before it starts.',
        ),
      );
    }
  }

  /**
   * The checks before a tap: the meeting on its day, a rehearsal before it
   * starts. `practice` is what the app SENT: `true` a rehearsal, `false` the
   * meeting itself — and absent from an app installed before R-73, which
   * knows neither and would ask again after every refusal (independent
   * review, 22 November 2026: a request loop into the rate limit). Such an
   * app is kept as it was until the phones have the update; its result
   * before the day is refused all the same (conduct-runs), and a refused
   * result is dropped, not resent (app lib/conduct-resend.ts).
   */
  private async refuseOutOfTime(
    congregationId: string,
    week: string,
    kind: ConductKind,
    practice: boolean | undefined,
  ) {
    await this.refuseIfOver(congregationId, week, kind);
    if (practice === true)
      await this.refusePracticeAfterStart(congregationId, week, kind);
    else if (practice === false)
      await this.refuseIfBefore(congregationId, week, kind);
  }

  private forbidden(): ForbiddenException {
    return new ForbiddenException(
      refusal(
        'CONDUCT_LIVE_FORBIDDEN',
        'The meeting as it runs is watched by those who oversee how it runs, and run by its chairman or timekeeper.',
      ),
    );
  }

  private async nameOf(
    congregationId: string,
    userId: string,
  ): Promise<string | null> {
    const p = await this.publishers.findOne({
      where: { congregationId, userId },
    });
    return p?.displayName ?? null;
  }

  /**
   * Whether this account on this device is the hand whose taps count. A row
   * from an app before devices (no device on it), or an app that names none,
   * is the account's on any device — as it was until 18 October 2026.
   */
  private isHand(
    row: ConductLive,
    user: AuthenticatedUser,
    deviceId: string | null,
  ): boolean {
    if (row.controllerUserId !== user.id) return false;
    return (
      !row.controllerDeviceId ||
      !deviceId ||
      row.controllerDeviceId === deviceId
    );
  }

  private async view(
    row: ConductLive,
    user: AuthenticatedUser,
    deviceId: string | null = null,
  ): Promise<ConductLiveView> {
    const mine = this.isHand(row, user, deviceId);
    return {
      weekStartDate: row.weekStartDate,
      epoch: row.epoch,
      state: row.state,
      controllerUserId: row.controllerUserId,
      controllerName: await this.nameOf(
        row.congregationId,
        row.controllerUserId,
      ),
      mine,
      mineElsewhere: !mine && row.controllerUserId === user.id,
      controllerSeenAt: new Date(row.controllerSeenAt).toISOString(),
      chairmanSeenAt: row.chairmanSeenAt
        ? new Date(row.chairmanSeenAt).toISOString()
        : null,
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  private findRow(
    congregationId: string,
    week: string,
    kind: ConductKind,
    practice = false,
  ) {
    return this.live.findOne({
      where: {
        congregationId,
        weekStartDate: week,
        eventType: kind,
        room: MAIN_ROOM,
        practice,
      },
    });
  }

  /** How long a row is shown: a day for the meeting, two hours for a rehearsal. */
  private keepMs(row: ConductLive): number {
    return row.practice ? CONDUCT_PRACTICE_KEEP_MS : CONDUCT_LIVE_KEEP_MS;
  }

  /**
   * The meeting as it runs (or null), and who the asker is for it. Asking is
   * also the asker's sign of life: the controller's and the chairman's —
   * saved without touching updatedAt, which says when the MEETING last
   * changed.
   */
  async find(
    user: AuthenticatedUser,
    weekStartDate: string,
    now = new Date(),
    kind: ConductKind = EventType.MIDWEEK,
    deviceId: string | null = null,
    practice = false,
  ): Promise<{ live: ConductLiveView | null; roles: ConductLiveRoles }> {
    const week = this.monday(weekStartDate);
    const [chair, timekeeper] = await Promise.all([
      this.chairmanUser(user.congregationId, week, kind),
      timekeeperOf(
        this.duties,
        this.publishers,
        user.congregationId,
        week,
        kind,
      ),
    ]);
    const keeper = timekeeper?.userId ?? null;
    const isChairman = !!chair && chair === user.id;
    const isTimekeeper = !!keeper && keeper === user.id;
    const found = await this.findRow(user.congregationId, week, kind, practice);
    const mayRun =
      user.role === UserRole.ADMIN ||
      isChairman ||
      isTimekeeper ||
      (!practice && this.holds(found, user, now));
    // A rehearsal is its runner's and the stage screen's — nobody watches it.
    if (practice && !mayRun && user.role !== UserRole.STAGE)
      throw this.forbidden();
    // The screen on the stage watches (common/stage.ts); it never runs.
    if (
      !mayRun &&
      user.role !== UserRole.STAGE &&
      !(await this.isOverseer(user, kind)) &&
      !(await isCongregationElder(user, this.publishers))
    )
      throw this.forbidden();
    const of = `${week}|${kind}`;
    if (user.role === UserRole.STAGE && !practice)
      this.stageSeen.set(user.congregationId, { of, at: now });
    const stage = mayRun ? this.stageSeen.get(user.congregationId) : undefined;
    const roles: ConductLiveRoles = {
      mayRun,
      isChairman,
      isTimekeeper,
      hasTimekeeper: !!timekeeper,
      timekeeperReserve: !!timekeeper?.reserve,
      timekeeperName: keeper
        ? await this.nameOf(user.congregationId, keeper)
        : null,
      stageSeenAt: stage && stage.of === of ? stage.at.toISOString() : null,
    };

    // After the meeting's day there is no meeting «as it runs» to show — only
    // its result (conduct-runs). A row left from a run started after the
    // day is not shown to anybody (16 October 2026).
    if (await this.meetingDay.isOver(user.congregationId, week, kind)) {
      return { live: null, roles };
    }
    const row = found;
    if (
      !row ||
      now.getTime() - new Date(row.updatedAt).getTime() > this.keepMs(row)
    ) {
      return { live: null, roles };
    }
    // Only the device that taps is the controller's sign of life: the same
    // account watching on its phone must not hide that the iPad went quiet.
    if (this.isHand(row, user, deviceId)) {
      await this.live.update({ id: row.id }, {
        controllerSeenAt: now,
        updatedAt: () => '"updated_at"',
      } as never);
      row.controllerSeenAt = now;
    } else if (isChairman) {
      await this.live.update({ id: row.id }, {
        chairmanSeenAt: now,
        updatedAt: () => '"updated_at"',
      } as never);
      row.chairmanSeenAt = now;
    }
    return { live: await this.view(row, user, deviceId), roles };
  }

  /**
   * «Останется ли докладчик?» (R-87, 29 December 2026). Said on the
   * meeting's day by whoever runs it — the chairman, who receives the guest,
   * or the timekeeper — and may be said again: he stays, he leaves, or not
   * known after all (null). It is kept on the prayer's line, so every screen
   * of the meeting has it at its next ask (programmeStamp).
   *
   * No name and no notice goes out: the second brother sits in the hall with
   * his telephone silent; he was told beforehand to be ready.
   */
  async guestStays(
    user: AuthenticatedUser,
    weekStartDate: string,
    stays: boolean | null,
    about: string,
    now = new Date(),
  ): Promise<{ stays: boolean | null }> {
    const week = this.monday(weekStartDate);
    const kind = EventType.WEEKEND;
    if (
      !(await this.mayRun(user, week, kind)) &&
      !this.holds(
        await this.findRow(user.congregationId, week, kind, false),
        user,
        now,
      )
    )
      throw this.forbidden();
    await this.refuseIfOver(user.congregationId, week, kind);
    await this.refuseIfBefore(user.congregationId, week, kind);
    const rows = await this.assignments.find({
      where: {
        congregationId: user.congregationId,
        weekStartDate: week,
        eventType: kind,
      },
    });
    const lives = (key: string) =>
      rows.find(
        (r) => r.partKey === key && r.status !== AssignmentStatus.CANCELLED,
      );
    const prayer = lives(CLOSING_PRAYER_PART);
    const talk = lives(PUBLIC_TALK_PART);
    const closing = closingPrayerOf(rows);
    if (closing?.who !== 'guest' || !prayer || !talk) {
      throw new ConflictException(
        refusal(
          'CLOSING_PRAYER_NO_GUEST',
          'No guest speaker says the closing prayer at this meeting.',
        ),
      );
    }
    // Another guest was put on the talk while the question stood on the
    // screen: what was said of the first is not said of him.
    if (about !== guestKeyOf(talk)) {
      throw new ConflictException(
        refusal(
          'CLOSING_PRAYER_OTHER_GUEST',
          'The speaker has been replaced since; look again and answer about him.',
        ),
      );
    }
    if (closing.stays === stays) return { stays };
    await this.assignments.update(
      { id: prayer.id, congregationId: user.congregationId },
      {
        speakerStays: stays,
        speakerStaysFor: stays === null ? null : guestKeyOf(talk),
      },
    );
    await this.auditLog?.logUpdate({
      tenantId: user.congregationId,
      entityType: 'assignment',
      entityId: prayer.id,
      subjectId: prayer.publisherId ?? null,
      before: { speakerStays: closing.stays },
      after: { speakerStays: stays },
      fields: ['speakerStays'],
    });
    return { stays };
  }

  private checkState(state: unknown): Record<string, unknown> {
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new BadRequestException(
        refusal('INVALID_FIELD', 'state must be an object.', {
          fields: [{ field: 'state', rules: ['isObject'] }],
        }),
      );
    }
    if (JSON.stringify(state).length > MAX_STATE_CHARS) {
      throw new BadRequestException(
        refusal('INVALID_FIELD', 'state is too large.', {
          fields: [{ field: 'state', rules: ['maxLength'] }],
        }),
      );
    }
    return state as Record<string, unknown>;
  }

  /**
   * A tap of the controller. With no row yet, the first of the three hands
   * to start becomes the controller. Otherwise only the controller, with the
   * current epoch, is heard; anybody else — or the controller with an epoch
   * that a take-over has passed — is told who runs it now.
   */
  async write(
    user: AuthenticatedUser,
    weekStartDate: string,
    epoch: number,
    stateIn: unknown,
    now = new Date(),
    kind: ConductKind = EventType.MIDWEEK,
    deviceId: string | null = null,
    practice?: boolean,
  ): Promise<ConductLiveView> {
    const week = this.monday(weekStartDate);
    const state = this.checkState(stateIn);
    if (
      !(await this.mayRun(user, week, kind)) &&
      (practice === true ||
        !this.holds(
          await this.findRow(user.congregationId, week, kind, false),
          user,
          now,
        ))
    )
      throw this.forbidden();
    await this.refuseOutOfTime(user.congregationId, week, kind, practice);
    let row = await this.findRow(
      user.congregationId,
      week,
      kind,
      practice === true,
    );
    if (!row) {
      // The meeting starts: its rehearsal of the day ends, and the stage
      // screen shows the meeting.
      if (practice !== true) {
        await this.live.delete({
          congregationId: user.congregationId,
          weekStartDate: week,
          eventType: kind,
          room: MAIN_ROOM,
          practice: true,
        });
      }
      try {
        const created = await this.live.save(
          this.live.create({
            congregationId: user.congregationId,
            weekStartDate: week,
            eventType: kind,
            room: MAIN_ROOM,
            practice: practice === true,
            state,
            epoch: 1,
            controllerUserId: user.id,
            controllerDeviceId: deviceId,
            controllerSeenAt: now,
            chairmanSeenAt: null,
          }),
        );
        return this.view(created, user, deviceId);
      } catch (e) {
        // TWO BROTHERS IN THE SAME SECOND (R-84): both found no row, and one
        // of them has made it by now. The other is told who runs the meeting,
        // as with any later tap — not that the server broke.
        if (!isUniqueViolation(e)) throw e;
        row = await this.findRow(
          user.congregationId,
          week,
          kind,
          practice === true,
        );
        if (!row) throw e;
      }
    }
    if (!this.isHand(row, user, deviceId) || row.epoch !== epoch) {
      throw new ConflictException(
        refusal(
          'CONDUCT_LIVE_NOT_YOURS',
          'Somebody else runs this meeting now.',
          {
            controllerName: await this.nameOf(
              user.congregationId,
              row.controllerUserId,
            ),
            epoch: row.epoch,
          },
        ),
      );
    }
    row.state = state;
    row.controllerSeenAt = now;
    // A row from an app before devices is bound to the first that names itself.
    if (!row.controllerDeviceId && deviceId) row.controllerDeviceId = deviceId;
    const saved = await this.live.save(row);
    return this.view(saved, user, deviceId);
  }

  /**
   * Take the meeting over: from now on this account's taps count, and the
   * previous controller's are refused. The state goes on from where the
   * server has it — or, given, from the taker's own (the chairman's iPad that
   * kept counting through a gap in the signal).
   */
  async take(
    user: AuthenticatedUser,
    weekStartDate: string,
    stateIn: unknown,
    now = new Date(),
    kind: ConductKind = EventType.MIDWEEK,
    deviceId: string | null = null,
    practice?: boolean,
    seenUpdatedAt: Date | null = null,
  ): Promise<ConductLiveView> {
    const week = this.monday(weekStartDate);
    if (
      !(await this.mayRun(user, week, kind)) &&
      (practice === true ||
        !this.holds(
          await this.findRow(user.congregationId, week, kind, false),
          user,
          now,
        ))
    )
      throw this.forbidden();
    await this.refuseOutOfTime(user.congregationId, week, kind, practice);
    const row = await this.findRow(
      user.congregationId,
      week,
      kind,
      practice === true,
    );
    if (!row) {
      return this.write(
        user,
        week,
        0,
        stateIn ?? {},
        now,
        kind,
        deviceId,
        practice,
      );
    }
    if (seenUpdatedAt) {
      // One statement, so a tap landing between a look and a write counts:
      // the row is taken only as the taker saw it (to the millisecond, which
      // is all the wire carries).
      const taken = await this.live
        .createQueryBuilder()
        .update()
        .set({ epoch: () => 'epoch + 1' })
        .where('id = :id', { id: row.id })
        .andWhere(
          'abs(extract(epoch from (updated_at - :seen::timestamptz))) < 0.0015',
          { seen: seenUpdatedAt.toISOString() },
        )
        .execute();
      if (!taken.affected) {
        throw new ConflictException(
          refusal(
            'CONDUCT_LIVE_NOT_YOURS',
            'Somebody else runs this meeting now.',
            {
              controllerName: await this.nameOf(
                user.congregationId,
                row.controllerUserId,
              ),
              epoch: row.epoch,
            },
          ),
        );
      }
    }
    row.epoch += 1;
    row.controllerUserId = user.id;
    row.controllerDeviceId = deviceId;
    row.controllerSeenAt = now;
    if (stateIn !== undefined && stateIn !== null)
      row.state = this.checkState(stateIn);
    const saved = await this.live.save(row);
    return this.view(saved, user, deviceId);
  }

  /** Every live row older than a day, in every congregation. Returns how many. */
  async deleteExpired(now = new Date()): Promise<number> {
    const res = await this.live.delete({
      updatedAt: LessThan(new Date(now.getTime() - CONDUCT_LIVE_KEEP_MS)),
    });
    const rehearsals = await this.live.delete({
      practice: true,
      updatedAt: LessThan(new Date(now.getTime() - CONDUCT_PRACTICE_KEEP_MS)),
    });
    return (res.affected ?? 0) + (rehearsals.affected ?? 0);
  }

  /**
   * The rehearsal the stage screen shows when no meeting runs today (R-73):
   * the congregation's latest, if it is younger than two hours — whatever
   * week it rehearses.
   */
  async stagePractice(
    user: AuthenticatedUser,
    now = new Date(),
  ): Promise<{
    weekStartDate: string;
    kind: ConductKind;
    live: ConductLiveView;
  } | null> {
    if (user.role !== UserRole.STAGE && user.role !== UserRole.ADMIN)
      throw this.forbidden();
    const row = await this.live.findOne({
      where: { congregationId: user.congregationId, practice: true },
      order: { updatedAt: 'DESC' },
    });
    if (
      !row ||
      now.getTime() - new Date(row.updatedAt).getTime() >
        CONDUCT_PRACTICE_KEEP_MS
    )
      return null;
    // A meeting running today comes first, whichever week the rehearsal is
    // of: a rehearsal at home never takes the hall's screen from it.
    if (await this.realMeetingToday(user.congregationId, now)) return null;
    const view = await this.view(row, user, null);
    return {
      weekStartDate: row.weekStartDate,
      kind: conductKind(row.eventType),
      // The stage only watches: nobody's taps are «mine» here.
      live: { ...view, mine: false, mineElsewhere: false },
    };
  }

  /** Whether a meeting held today has its run on the server now. */
  private async realMeetingToday(
    congregationId: string,
    now: Date,
  ): Promise<boolean> {
    const rows = await this.live.find({
      where: {
        congregationId,
        practice: false,
        updatedAt: MoreThan(new Date(now.getTime() - CONDUCT_LIVE_KEEP_MS)),
      },
    });
    for (const r of rows) {
      const kind = conductKind(r.eventType);
      if (await this.meetingDay.isToday(congregationId, r.weekStartDate, kind))
        return true;
    }
    return false;
  }
}
