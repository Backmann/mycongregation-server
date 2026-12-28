import { SPECIAL_MEETING_TYPE } from '../common/week-rules';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, IsNull, Repository } from 'typeorm';
import { SpecialEvent } from '../entities/special-event.entity';
import { User } from '../entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { MemorialService } from '../memorial/memorial.service';
import { CongregationClock } from '../common/congregation-clock.service';
import { minutesOfDayIn, todayIn } from '../common/congregation-clock';
import { addDaysISO } from '../common/week-rules';
import {
  coerceLanguage,
  SupportedLanguage,
} from '../common/i18n/supported-languages';
import {
  eventMessage,
  reminderDayOf,
  reminderMessage,
  weekBeforeMessage,
} from './event-messages';
import { toldOf, whatToSay } from './event-told';
import { inviteesOf } from './invitations';
import { InvitationsService } from './invitations.service';

/** The invited are reminded a week ahead too: a school is a journey. */
export const WEEK_BEFORE_DAYS = 7;

/** The reminder goes out from this hour on the evening before … */
export const REMINDER_FROM_HOUR = 18;
/**
 * … and not after this one. A reminder that missed the evening (a server that
 * was down) would otherwise wait for the morning and arrive on the day itself
 * saying «tomorrow». Better none than a wrong one.
 */
export const REMINDER_UNTIL_HOUR = 21;

/** Left alone this long after the last change, an event is told … */
export const EVENT_SETTLE_MS = 5 * 60 * 1000;
/**
 * … and this long when it is today or tomorrow, or was removed: soon enough
 * to matter, long enough for «Вернуть» after a removal by mistake.
 */
export const EVENT_SOON_SETTLE_MS = 60 * 1000;
/** The last minutes before the quiet hours, when what is near does not wait. */
export const EVENT_LAST_CALL_MS = 5 * 60 * 1000;

/** From here on a reminder is not put off to the next quarter of an hour. */
const REMINDER_LAST_MINUTE = REMINDER_UNTIL_HOUR * 60 - 15;

/** The notification kind — its category, «События собрания», can be turned off. */
export const EVENT_KIND = 'special_event';

/**
 * Tells the whole congregation about its events (27 September).
 *
 * An event is the one thing that changes every member's week — a convention
 * takes the meetings away, a visit moves one — and it used to be learned by
 * opening the right screen at the right time. Now a new event, a change to
 * its days, hours or place, and a cancellation are announced to everyone —
 * once, when the keeper has finished (28 December 2026, event-told.ts); and
 * the evening before, everyone is reminded.
 *
 * Only what is still ahead: an event entered for the record, or corrected
 * afterwards, is told to nobody.
 */
@Injectable()
export class EventNotificationsService {
  private readonly logger = new Logger(EventNotificationsService.name);

  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(SpecialEvent)
    private readonly events: Repository<SpecialEvent>,
    private readonly clock: CongregationClock,
    private readonly notifications: NotificationsService,
    private readonly memorial: MemorialService,
    /** Who is invited to an event for the invited only (10 November 2026). */
    @Optional()
    private readonly invitations?: InvitationsService,
  ) {}

  /**
   * Whom an event is told to, by language: the whole congregation, or for an
   * event for the invited only the invited (10 November 2026). With no way
   * to know who is invited, nobody — never everybody.
   */
  private async audienceByLanguage(
    e: SpecialEvent,
  ): Promise<Map<SupportedLanguage, string[]>> {
    if (!inviteesOf(e.type)) return this.membersByLanguage(e.congregationId);
    const out = new Map<SupportedLanguage, string[]>();
    if (!this.invitations) return out;
    const ids = await this.invitations.invitedUserIds(e);
    for (const u of await this.invitations.usersByIds(ids)) {
      const lang = coerceLanguage(u.uiLanguage);
      out.set(lang, [...(out.get(lang) ?? []), u.id]);
    }
    return out;
  }

  /** Everyone in the congregation who can sign in, by language. */
  private async membersByLanguage(
    congregationId: string,
  ): Promise<Map<SupportedLanguage, string[]>> {
    const rows = await this.users.find({
      where: { congregationId, isActive: true, deletedAt: IsNull() },
      select: { id: true, uiLanguage: true },
    });
    const out = new Map<SupportedLanguage, string[]>();
    for (const u of rows) {
      const lang = coerceLanguage(u.uiLanguage);
      out.set(lang, [...(out.get(lang) ?? []), u.id]);
    }
    return out;
  }

  /**
   * An event is about to be changed: its people are told once it settles.
   *
   * Called BEFORE the change is saved, so a server that stops in between
   * looks at an event with nothing new rather than keeping silent about a
   * change. `ask`: also tell a new name, note or programme link.
   *
   * And called AGAIN once it is saved (`saved`): in the last minutes before
   * the night what is near does not wait, and a pass between the two would
   * have looked at the event as it was and settled it.
   */
  async touch(eventId: string, ask = false, saved = false): Promise<void> {
    // An event nobody wrote down as told and that is not waiting either was
    // entered by the server before this one, which announced it at once: as
    // it stands is how people know it.
    const e = saved
      ? null
      : await this.events
          .createQueryBuilder('e')
          .addSelect(['e.told', 'e.tellChangedAt'])
          .where('e.id = :id', { id: eventId })
          .getOne();
    if (
      e &&
      !e.told &&
      !e.tellChangedAt &&
      (e.endDate ?? e.date).slice(0, 10) >=
        addDaysISO(todayIn(new Date(), 'UTC'), -1)
    ) {
      await this.events.query(
        `UPDATE special_events SET told = $2::jsonb WHERE id = $1 AND told IS NULL AND tell_changed_at IS NULL`,
        [eventId, JSON.stringify(toldOf(e, true))],
      );
    }
    await this.events.query(
      `UPDATE special_events SET tell_changed_at = $2, tell_asked = tell_asked OR $3 WHERE id = $1`,
      [eventId, new Date(), ask],
    );
  }

  /** Every minute: the events left alone since their last change are told. */
  async tellSettled(at: Date = new Date()): Promise<number> {
    const due = await this.events
      .createQueryBuilder('e')
      .withDeleted()
      .addSelect(['e.tellChangedAt', 'e.told'])
      .where('e.tell_changed_at <= :at', { at })
      .getMany();
    let said = 0;
    for (const e of due) {
      try {
        if (await this.tellOne(e, at)) said += 1;
      } catch (err) {
        // Nothing was written down: the next minute tries again.
        this.logger.error(`event ${e.id}: not told: ${(err as Error).message}`);
      }
    }
    return said;
  }

  /**
   * Says one event as it stands against what its people were told, and
   * remembers it as told — in one transaction, so that a failure leaves
   * neither. Whoever is to be told is looked up before it: inside, every
   * read goes over the one connection.
   */
  private async tellOne(seen: SpecialEvent, at: Date): Promise<boolean> {
    const tz = await this.clock.timezoneOf(seen.congregationId);
    // At night nothing is said, and nothing is settled either: an evening of
    // changes is one message in the morning, not a pile of them.
    if (NotificationsService.computeNotBefore(at, tz)) return false;
    const today = todayIn(at, tz);
    // By the day it has now, or by the day people still expect it on: moved
    // from tomorrow to next month is as urgent as moved to tomorrow.
    const first = [seen.date.slice(0, 10), seen.told?.date ?? '9999'].sort()[0];
    const soon = !!seen.deletedAt || first <= addDaysISO(today, 1);
    // Something for tomorrow morning, changed in the last minutes before the
    // night, does not wait: after eight it could be too late.
    const beforeNight =
      soon &&
      !!NotificationsService.computeNotBefore(
        new Date(at.getTime() + EVENT_LAST_CALL_MS),
        tz,
      );
    const wait = beforeNight
      ? 0
      : soon
        ? EVENT_SOON_SETTLE_MS
        : EVENT_SETTLE_MS;
    if (seen.tellChangedAt!.getTime() + wait > at.getTime()) return false;
    const userIds = [...(await this.audienceByLanguage(seen)).values()].flat();

    const rows = await this.events.manager.transaction(async (em) => {
      const e = await em
        .getRepository(SpecialEvent)
        .createQueryBuilder('e')
        .withDeleted()
        .addSelect(['e.told', 'e.tellChangedAt', 'e.tellAsked'])
        .where('e.id = :id', { id: seen.id })
        .setLock('pessimistic_write')
        .getOne();
      // Changed again meanwhile: that is another moment, still to settle.
      if (
        !e?.tellChangedAt ||
        e.tellChangedAt.getTime() !== seen.tellChangedAt!.getTime()
      )
        return null;
      const on = !e.deletedAt;
      // Only what is still ahead: an event entered for the record, or put
      // right afterwards, is told to nobody.
      // Ahead for the people, too: a convention cut short on its last evening
      // is over by its own days, while they still mean to come tomorrow.
      const last = [
        (e.endDate ?? e.date).slice(0, 10),
        e.told?.on ? (e.told.endDate ?? e.told.date) : '',
      ].sort()[1];
      const over = last < today;
      const say = over ? null : whatToSay(e.told, e, on, e.tellAsked);
      const out = say
        ? await this.notifications.prepare(
            {
              tenantId: e.congregationId,
              userIds,
              text: (lang) =>
                eventMessage(say.change, say.about, lang, say.extras),
              kind: EVENT_KIND,
              key: `event:${e.id}:${say.change}:${e.tellChangedAt.getTime()}`,
              data: { type: 'special_event', eventId: e.id },
            },
            em,
          )
        : [];
      await em.query(
        `UPDATE special_events SET told = COALESCE($2::jsonb, told), tell_changed_at = NULL, tell_asked = false WHERE id = $1`,
        [e.id, say ? JSON.stringify(toldOf(e, on)) : null],
      );
      return { out, said: !!say };
    });
    if (!rows) return false;
    await this.notifications.deliverPrepared(rows.out);
    return rows.said;
  }

  /**
   * The events with a change still to be told: their reminder waits for the
   * next quarter of an hour, or «Tomorrow — …» came before «New event: …».
   */
  private async waitingIds(): Promise<Set<string>> {
    const rows = await this.events
      .createQueryBuilder('e')
      .where('e.tell_changed_at IS NOT NULL')
      .getMany();
    return new Set(rows.map((r) => r.id));
  }

  /**
   * «Tomorrow — …», on the evening before, from 18:00 to 21:00 by the
   * congregation's own clock. Called every quarter of an hour; the key carries
   * the day, so a repeated tick says nothing new.
   */
  async remindEveningBefore(now: Date = new Date()): Promise<number> {
    // Wide enough for every timezone's «tomorrow»; the exact day is checked
    // per congregation below. A visit is reminded on its midweek meeting,
    // which can fall up to six days after its first day.
    const from = addDaysISO(todayIn(now, 'UTC'), -7);
    const to = addDaysISO(todayIn(now, 'UTC'), 2);
    const candidates = await this.events.find({
      where: { date: Between(from, to), deletedAt: IsNull() },
    });

    const waiting = await this.waitingIds();
    let sent = 0;
    for (const e of candidates) {
      const tz = await this.clock.timezoneOf(e.congregationId);
      const tomorrow = todayIn(new Date(now.getTime() + 86400000), tz);
      if (reminderDayOf(e) !== tomorrow) continue;
      const minutes = minutesOfDayIn(now, tz);
      if (minutes < REMINDER_FROM_HOUR * 60) continue;
      if (minutes >= REMINDER_UNTIL_HOUR * 60) continue;
      if (waiting.has(e.id) && minutes < REMINDER_LAST_MINUTE) continue;

      const byLang = await this.audienceByLanguage(e);
      // Those with a part at the Memorial are told at 19:00 with their part.
      const told =
        e.type === 'memorial' || e.type === SPECIAL_MEETING_TYPE
          ? new Set(await this.memorial.assigneeUserIds(e))
          : new Set<string>();
      for (const [lang, all] of byLang) {
        const userIds = all.filter((id) => !told.has(id));
        if (userIds.length === 0) continue;
        const msg = reminderMessage(e, lang);
        await this.notifications.notify({
          tenantId: e.congregationId,
          userIds,
          title: msg.title,
          body: msg.body,
          kind: EVENT_KIND,
          key: `event:${e.id}:eve:${tomorrow}`,
          data: { type: 'special_event', eventId: e.id },
        });
      }
      sent += 1;
    }
    if (sent > 0) this.logger.log(`event reminders: ${sent}`);
    return sent;
  }

  /**
   * «Через неделю — …» to the invited of an event for the invited only, in
   * the same evening hours, seven days ahead (10 November 2026): a school
   * at an assembly hall is a journey, and a day's notice is too little.
   */
  async remindWeekBefore(now: Date = new Date()): Promise<number> {
    const from = addDaysISO(todayIn(now, 'UTC'), WEEK_BEFORE_DAYS - 1);
    const to = addDaysISO(todayIn(now, 'UTC'), WEEK_BEFORE_DAYS + 1);
    const candidates = await this.events.find({
      where: { date: Between(from, to), deletedAt: IsNull() },
    });
    const waiting = await this.waitingIds();
    let sent = 0;
    for (const e of candidates) {
      if (!inviteesOf(e.type)) continue;
      const tz = await this.clock.timezoneOf(e.congregationId);
      const day = todayIn(
        new Date(now.getTime() + WEEK_BEFORE_DAYS * 86400000),
        tz,
      );
      if (e.date.slice(0, 10) !== day) continue;
      const minutes = minutesOfDayIn(now, tz);
      if (minutes < REMINDER_FROM_HOUR * 60) continue;
      if (minutes >= REMINDER_UNTIL_HOUR * 60) continue;
      if (waiting.has(e.id) && minutes < REMINDER_LAST_MINUTE) continue;
      for (const [lang, userIds] of await this.audienceByLanguage(e)) {
        if (userIds.length === 0) continue;
        const msg = weekBeforeMessage(e, lang);
        await this.notifications.notify({
          tenantId: e.congregationId,
          userIds,
          title: msg.title,
          body: msg.body,
          kind: EVENT_KIND,
          key: `event:${e.id}:week:${day}`,
          data: { type: 'special_event', eventId: e.id },
        });
      }
      sent += 1;
    }
    if (sent > 0) this.logger.log(`event week-before reminders: ${sent}`);
    return sent;
  }
}
