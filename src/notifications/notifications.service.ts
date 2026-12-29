import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { InjectRepository } from '@nestjs/typeorm';
import {
  EntityManager,
  In,
  IsNull,
  LessThanOrEqual,
  Repository,
} from 'typeorm';
import { NotificationOutbox } from '../entities/notification-outbox.entity';
import { NotificationPreference } from '../entities/notification-preference.entity';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { CongregationClock } from '../common/congregation-clock.service';
import { User } from '../entities/user.entity';
import { Publisher } from '../entities/publisher.entity';
import { MailService } from '../mail/mail.service';
import { isKnownNotificationType } from './notification-types';
import {
  coerceLanguage,
  SupportedLanguage,
} from '../common/i18n/supported-languages';

/**
 * The congregation's waking hours. Nothing automatic goes out before or after;
 * it waits for the morning instead. These are deliberately generous — the aim
 * is to never wake anybody, not to ration the day.
 */
/** How long a row taken to be sent is left to whoever took it. */
const CLAIM_MS = 10 * 60 * 1000;

export const QUIET_UNTIL_HOUR = 8; // nothing before 08:00 local
export const QUIET_FROM_HOUR = 21; // nothing after 21:00 local

/**
 * The categories a person can switch off, and which kinds belong to each.
 *
 * They are named after the person's life in the congregation, not after our
 * modules — someone deciding what to hear about thinks in terms of "my
 * assignments" and "cleaning", not in terms of which service sends what.
 * A kind nobody mapped falls into `other`, which cannot be switched off:
 * better an occasional unexpected message than silently losing a new kind
 * because nobody remembered to map it.
 */
export const NOTIFICATION_CATEGORIES = [
  'assignments',
  'ministry',
  'cleaning',
  'reports',
  'admin',
  // The congregation's events — new, changed, cancelled, and tomorrow's.
  'events',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/**
 * Categories nobody can switch off: one's own assignments and one's own
 * group's cleaning (notifications R-37, 6 December 2026). A brother must not
 * miss that he was given a talk because he once silenced the noise (R-33);
 * the honest way to silence the app altogether is the phone's own settings.
 * The app reads this list from here (its gate compares them), so keep one
 * per line, in quotes.
 */
export const ALWAYS_ON_CATEGORIES: readonly NotificationCategory[] = [
  'assignments',
  'cleaning',
];

export function isAlwaysOn(category: string): boolean {
  return (ALWAYS_ON_CATEGORIES as readonly string[]).includes(category);
}

/**
 * Whether a kind goes by letter when no device can take it, unless the
 * sender said otherwise. What is one's own — an assignment, one's report —
 * must reach the person by some road; each sender deciding it for itself
 * left five of them without a letter (notifications R-39, 6 December 2026).
 */
export function letterByDefault(kind: string): boolean {
  // Assignments, not the whole always-on list: the cleaning pushes go to a
  // whole group, twice a week for the one after a meeting, and each of them
  // says by itself whether it is worth a letter (cleaning R-03; review of
  // 6 December 2026).
  return categoryOfKind(kind) === 'assignments' || kind === 'report_reminder';
}

const PERSONAL_CART: ReadonlySet<string> = new Set([
  'cart_published',
  'cart_assigned',
  'cart_changed',
  'cart_unassigned',
  'cart_crew_changed',
  'cart_partner_cancel',
  'cart_shift_cancelled',
  'cart_shift_restored',
]);

export function categoryOfKind(kind: string): NotificationCategory | 'other' {
  if (
    kind === 'schedule' ||
    kind === 'memorial' ||
    kind === 'assignment_reminder' ||
    // A talk one of ours gives in another congregation is his assignment as
    // much as a part at home is.
    kind === 'outgoing_talk' ||
    // The lunch bag one brings for the guest speaker (25 October 2026).
    kind === 'guest_lunch' ||
    // What is his at a circuit overseer's visit (18 November 2026).
    kind === 'co_visit' ||
    // The elder who conducts the meeting with the pioneers.
    kind === 'pioneer_meeting_conduct' ||
    // Entering the attendance figure is the brother's own duty.
    kind === 'attendance_due' ||
    // …and so is keeping the time of the meeting (R-86).
    kind === 'timekeeper_soon' ||
    // A territory given to him, and its day coming (11 November 2026).
    kind === 'territory_assigned' ||
    kind === 'territory_due' ||
    // The territory he held went on to someone else (17 November 2026).
    kind === 'territory_transferred' ||
    // The answer to his «Попросить участок» (17 November 2026).
    kind === 'territory_request_answer' ||
    // The border of the territory he holds moved (13 November 2026).
    kind === 'territory_outline_changed' ||
    // One's own time at the stand is one's assignment: nobody learns too late
    // that his shift was called off because he switched «Служение» off
    // (2 November 2026).
    PERSONAL_CART.has(kind)
  ) {
    return 'assignments';
  }
  if (
    kind === 'field_service_meeting' ||
    // The notice for everyone the meeting concerns — his own Saturday.
    kind === 'field_service_notice' ||
    // A meeting moved, called off, or on again — the same Saturday.
    kind === 'field_service_change' ||
    kind.startsWith('cart') ||
    // A pioneer invited to the annual meeting with the elders.
    kind === 'pioneer_meeting' ||
    // The territory servant: a territory to take back, or to hand on to a
    // group's new overseer.
    kind === 'territory_return' ||
    kind === 'territory_hand_on' ||
    // Monday's word to the keepers (4 December 2026).
    kind === 'territory_week' ||
    // A publisher asks the keepers for a territory (17 November 2026).
    kind === 'territory_request' ||
    // His meeting's territory left his hands (12 November 2026).
    kind === 'territory_meeting_dropped'
  ) {
    return 'ministry';
  }
  if (kind.startsWith('cleaning')) return 'cleaning';
  if (kind === 'report_reminder') return 'reports';
  if (
    kind === 'status_change' ||
    kind === 'meeting_gaps' ||
    kind === 'client_error' ||
    // Assignments standing without a meeting: the editors' work (6 December
    // 2026), not their own assignment.
    kind === 'not_held_editors' ||
    // «Не посещать» addresses up for review: keepers and service committee.
    kind === 'territory_no_call_review'
  )
    return 'admin';
  if (kind === 'special_event') return 'events';
  return 'other';
}

/** The outbox column that holds the key. */
const KEY_MAX = 96;

/**
 * A key that fits the column, whatever the caller built.
 *
 * Callers compose keys out of ids, and two uuids with a few words between
 * them are already past 96 characters. The insert then failed on length, the
 * failure was read as «already said» — and the Memorial's notices, whose key
 * is 99–100 characters, were never sent at all. A caller should not have to
 * count: a long key keeps its readable head and ends in a digest of the whole,
 * which is as unique as the key was and always fits.
 */
export function fitKey(key: string): string {
  if (key.length <= KEY_MAX) return key;
  const digest = createHash('sha1').update(key).digest('hex');
  return `${key.slice(0, KEY_MAX - digest.length - 1)}:${digest}`;
}

/** Postgres: unique_violation — the one refusal that means «already said». */
function isDuplicate(err: unknown): boolean {
  const e = err as { code?: string; driverError?: { code?: string } } | null;
  return e?.code === '23505' || e?.driverError?.code === '23505';
}

/** What became of one notification for one person. */
export interface DeliveryOutcome {
  status: 'sent' | 'no_device' | 'failed';
  channel: 'phone' | 'web' | 'email' | null;
}

const TEST_STRINGS: Record<string, { title: string; body: string }> = {
  ru: {
    title: 'Пробное уведомление',
    body: 'Это устройство получает уведомления.',
  },
  en: {
    title: 'Test notification',
    body: 'This device receives notifications.',
  },
  de: {
    title: 'Testbenachrichtigung',
    body: 'Dieses Gerät erhält Benachrichtigungen.',
  },
};

export interface NotifyInput {
  tenantId: string;
  userIds: string[];
  /**
   * The words, when they are the same for everybody. A caller that already
   * wrote them in each person's language (the digest does) passes them here.
   */
  title?: string;
  body?: string;
  /**
   * The words IN THE READER'S OWN LANGUAGE, written by the gateway for each
   * person from the language they chose in the app.
   *
   * Half the senders used the CONGREGATION's language for everybody, and the
   * cart's wrote plain Russian: a brother who reads the app in German got his
   * report reminder in Russian (3 October 2026). Who reads what is the same
   * question for every sender, so it is answered here once, not in each of
   * them. Takes precedence over `title` and `body`.
   */
  text?: (lang: SupportedLanguage) => { title: string; body: string };
  /** Payload the app uses to open the right screen. */
  data: Record<string, any>;
  /** What this is — `report_reminder`, `cleaning`, `cart`, … */
  kind: string;
  /**
   * Identifies the announcement so it is made once. Two calls with the same
   * key for the same person are one notification. Leave it out only for
   * things that may legitimately repeat.
   */
  key?: string;
  /**
   * Deliver even outside waking hours. Reserved for things that lose their
   * meaning by morning; nothing uses it yet, and that is the point.
   */
  urgent?: boolean;
  /**
   * When no device takes it, send it as a letter instead. Left out, it
   * follows letterByDefault (one's assignments and one's report); a sender
   * whose message goes to many — the cleaning reminders to a whole group —
   * says yes or no itself.
   */
  emailFallback?: boolean;
}

/**
 * One door for every automatic notification.
 *
 * Six modules used to call the push service directly, each with its own idea
 * of who should get a thing and when — so the same rule lived in several
 * places and drifted, quiet hours existed nowhere, and only the cleaning
 * reminders bothered to make a repeat impossible. Deciding all of that in one
 * place is the whole point of this service: callers say WHAT and to WHOM, and
 * this decides WHEN, WHETHER IT WAS ALREADY SAID, and writes down that it
 * happened.
 *
 * Recipient resolution deliberately stays with the callers — only they know
 * what "the group's overseer" or "whoever has a part this week" means.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(NotificationOutbox)
    private readonly outboxRepo: Repository<NotificationOutbox>,
    @InjectRepository(NotificationPreference)
    private readonly preferencesRepo: Repository<NotificationPreference>,
    private readonly push: PushNotificationsService,
    private readonly clock: CongregationClock,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    @InjectRepository(Publisher)
    private readonly publishersRepo: Repository<Publisher>,
    private readonly mailService: MailService,
  ) {}

  /** Wall-clock hour and minute for an instant in an IANA timezone. */
  static localHourMinute(
    at: Date,
    timezone: string,
  ): { hour: number; minute: number } {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(at);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    let hour = get('hour');
    if (hour === 24) hour = 0;
    return { hour, minute: get('minute') };
  }

  /**
   * When this may go out: now, or the next 08:00 in the congregation's own
   * time. Returns null for "now".
   */
  static computeNotBefore(
    at: Date,
    timezone: string,
    urgent = false,
  ): Date | null {
    if (urgent) return null;
    const { hour } = NotificationsService.localHourMinute(at, timezone);
    if (hour >= QUIET_UNTIL_HOUR && hour < QUIET_FROM_HOUR) return null;

    // Walk forward in whole hours until the local clock reads 08:00. Doing it
    // by stepping rather than by arithmetic keeps it correct across the days
    // the clocks change, when a local day is not 24 hours long.
    const next = new Date(at.getTime());
    next.setUTCMinutes(0, 0, 0);
    for (let i = 0; i < 48; i += 1) {
      next.setUTCHours(next.getUTCHours() + 1);
      const local = NotificationsService.localHourMinute(next, timezone);
      if (local.hour === QUIET_UNTIL_HOUR) return next;
    }
    return null; // pathological timezone: better late than never
  }

  /**
   * Hand a notification to the outbox. Sends it straight away when the hour is
   * decent, otherwise leaves it for the morning. Never throws: a notification
   * that cannot be delivered must not break whatever was being done.
   */
  async notify(input: NotifyInput): Promise<void> {
    try {
      for (const row of await this.compose(input)) {
        try {
          await this.outboxRepo.insert(row);
        } catch (err: any) {
          // Unique violation on the dedupe key: already said. Not an error.
          if (isDuplicate(err)) continue;
          // Anything else is a notification that was NOT sent and must not
          // pass for one that was said before. Every insert failure used to
          // land in the branch above, which is how a whole kind stayed silent
          // for months without one line in the log.
          this.logger.error(
            `outbox insert failed for tenant=${input.tenantId} ` +
              `kind=${input.kind}: ${err?.message ?? err}`,
          );
          continue;
        }
        if (!row.notBefore) await this.deliver(row);
      }
    } catch (err: any) {
      this.logger.warn(
        `notify failed for tenant=${input.tenantId} kind=${input.kind}: ${
          err?.message ?? err
        }`,
      );
    }
  }

  /**
   * Write a notification down inside the caller's own transaction (28
   * December 2026): it exists exactly when what it tells of does. Unlike
   * notify() it THROWS — the caller's work rolls back with it — and sends
   * nothing: hand what it returns to deliverPrepared() after the commit.
   * What is not handed over is sent by the next sweep. Every read goes
   * through the caller's connection: one that holds a connection and waits
   * for another can stop the whole server when enough do it at once.
   */
  async prepare(
    input: NotifyInput,
    em: EntityManager,
  ): Promise<NotificationOutbox[]> {
    const due: NotificationOutbox[] = [];
    for (const row of await this.compose(input, em)) {
      const res = await em
        .createQueryBuilder()
        .insert()
        .into(NotificationOutbox)
        .values(row)
        .orIgnore()
        .returning('id')
        .execute();
      const id = (res.raw as { id: string }[])[0]?.id;
      if (!id) continue; // said before under this key
      row.id = id;
      if (!row.notBefore) due.push(row);
    }
    return due;
  }

  /** Send what prepare() wrote, once it is committed. Never throws. */
  async deliverPrepared(rows: NotificationOutbox[]): Promise<void> {
    for (const row of rows) await this.deliver(row);
  }

  /** The rows of one notification: whom, in whose language, when. */
  private async compose(
    input: NotifyInput,
    em?: EntityManager,
  ): Promise<NotificationOutbox[]> {
    const recipients = [...new Set(input.userIds.filter(Boolean))];
    if (recipients.length === 0) return [];

    // A type the app has no destination for is a notification whose tap leads
    // nowhere. It is still sent — the words are worth having — but it is said
    // out loud, here and in every test that runs the real gateway.
    if (!isKnownNotificationType(input.data?.type)) {
      this.logger.error(
        `notification type «${String(input.data?.type)}» (kind=${input.kind}) ` +
          'is not in NOTIFICATION_TYPES: its tap leads nowhere',
      );
    }

    const tz = await this.clock.timezoneOf(input.tenantId, em);
    const notBefore = NotificationsService.computeNotBefore(
      new Date(),
      tz,
      input.urgent,
    );

    const category = categoryOfKind(input.kind);
    const switchedOff =
      category === 'other' || isAlwaysOn(category)
        ? new Set<string>()
        : new Set(
            (
              await (
                em?.getRepository(NotificationPreference) ??
                this.preferencesRepo
              ).find({
                where: {
                  userId: In(recipients),
                  category,
                  enabled: false,
                },
                select: { userId: true },
              })
            ).map((p) => p.userId),
          );

    // Each person's own language, read once for the whole call.
    const langOf = new Map<string, SupportedLanguage>();
    if (input.text) {
      const users = await (em?.getRepository(User) ?? this.usersRepo).find({
        where: { id: In(recipients) },
        select: { id: true, uiLanguage: true },
      });
      for (const u of users) langOf.set(u.id, coerceLanguage(u.uiLanguage));
    } else if (input.title === undefined || input.body === undefined) {
      this.logger.error(
        `notify without words for tenant=${input.tenantId} kind=${input.kind}`,
      );
      return [];
    }

    const rows: NotificationOutbox[] = [];
    for (const userId of recipients) {
      // Asked not to hear about this. Nothing is written: an outbox row for
      // something deliberately not sent would make the ledger lie about
      // what the congregation actually receives.
      if (switchedOff.has(userId)) continue;
      const said = input.text
        ? input.text(langOf.get(userId) ?? coerceLanguage(null))
        : { title: input.title as string, body: input.body as string };
      rows.push(
        this.outboxRepo.create({
          congregationId: input.tenantId,
          userId,
          title: said.title,
          body: said.body,
          data: input.data,
          kind: input.kind,
          dedupeKey: input.key ? fitKey(input.key) : null,
          notBefore,
          status: 'pending',
          channel: null,
          emailFallback: input.emailFallback ?? letterByDefault(input.kind),
          sentAt: null,
        }),
      );
    }
    return rows;
  }

  /** Send one row and record what happened. */
  private async deliver(
    row: NotificationOutbox,
    now = new Date(),
  ): Promise<DeliveryOutcome> {
    const held = row.notBefore ?? null;
    if (!(await this.claim(row, now))) {
      return { status: 'sent', channel: null }; // another hand has it
    }
    try {
      // The dedupe key travels WITH the message.
      //
      // A browser groups notifications by a `tag`, and one with a tag already
      // on screen REPLACES it. The service worker had no way to tell two
      // messages apart — everything without a publisherId shared the tag
      // 'notification' — so a cleaning reminder followed by a task assignment
      // left only the task, and the first was gone before it was read.
      //
      // The key that keeps this row from being sent twice is exactly the
      // right name for it: the same announcement replaces itself, different
      // ones sit side by side. It was already computed and stored here; it
      // simply never left the database.
      const reach = await this.push.sendToUsers(
        row.congregationId,
        [row.userId],
        row.title,
        row.body,
        row.dedupeKey
          ? { ...row.data, notificationKey: row.dedupeKey }
          : row.data,
      );
      // The row says what happened to THIS person, not that a send was
      // attempted. «sent» for somebody with no device made the ledger useless
      // for the one question it exists to answer.
      const where = reach?.get(row.userId) ?? 'no_device';
      let outcome: DeliveryOutcome =
        where === 'phone' || where === 'web'
          ? { status: 'sent', channel: where }
          : { status: where, channel: null };
      if (outcome.status === 'no_device' && row.emailFallback) {
        if (await this.mailUndelivered(row)) {
          outcome = { status: 'sent', channel: 'email' };
        }
      }
      await this.outboxRepo.update(
        { id: row.id },
        {
          status: outcome.status,
          channel: outcome.channel,
          sentAt: outcome.status === 'sent' ? new Date() : null,
          notBefore: held,
        },
      );
      return outcome;
    } catch (err: any) {
      await this.outboxRepo.update(
        { id: row.id },
        { status: 'failed', notBefore: held },
      );
      this.logger.warn(
        `delivery failed for outbox=${row.id}: ${err?.message ?? err}`,
      );
      return { status: 'failed', channel: null };
    }
  }

  /**
   * Takes one row to send, or says that somebody else has it.
   *
   * A message to the whole congregation is written down at once and sent one
   * by one; a sweep that came by after a minute took everyone still waiting
   * and sent it a second time (review, 28 December 2026). The row is put off
   * for a while in one statement that only one of the two can win; when the
   * server stops in the middle, the sweep finds it again afterwards.
   */
  private async claim(row: NotificationOutbox, now: Date): Promise<boolean> {
    try {
      const res = await this.outboxRepo.update(
        {
          id: row.id,
          status: 'pending',
          notBefore: row.notBefore ? LessThanOrEqual(now) : IsNull(),
        },
        { notBefore: new Date(Math.max(now.getTime(), Date.now()) + CLAIM_MS) },
      );
      return res?.affected !== 0;
    } catch (err: any) {
      // Not taken: it stays where it was, and the sweep sends it.
      this.logger.warn(`claim failed for outbox=${row.id}: ${err?.message}`);
      return false;
    }
  }

  /**
   * The same words by post, for somebody no notification can reach.
   *
   * Addressed by name: one mailbox may serve two logins, and a digest of
   * somebody's assignments arriving unsigned in a shared inbox is a puzzle.
   * False when there is no address or the letter did not leave — the row then
   * stays «некуда отправить», which is the truth.
   */
  private async mailUndelivered(row: NotificationOutbox): Promise<boolean> {
    try {
      const user = await this.usersRepo.findOne({
        where: { id: row.userId },
        select: { id: true, email: true, uiLanguage: true, isActive: true },
      });
      if (!user?.email || !user.isActive) return false;
      const card = await this.publishersRepo.findOne({
        where: { userId: row.userId, congregationId: row.congregationId },
        select: { id: true, firstName: true },
      });
      return await this.mailService.sendNotice(user.email, user.uiLanguage, {
        title: row.title,
        body: row.body,
        recipientName: card?.firstName ?? null,
      });
    } catch (err: any) {
      this.logger.warn(
        `letter for outbox=${row.id} not sent: ${err?.message ?? err}`,
      );
      return false;
    }
  }

  /**
   * «Отправить пробное» — the person asks whether THIS works, now.
   *
   * It skips the two things every other notification respects: the waking
   * hours (somebody pressing a button is awake) and the category switches (a
   * test is not news he can have opted out of). It is written to the ledger
   * like everything else, so an administrator can see when a person last
   * tried and what came of it.
   */
  async sendTest(
    tenantId: string,
    userId: string,
    language: string | null | undefined,
    /**
     * The device that asked. When given, the test goes THERE and nowhere
     * else — not to the devices an ordinary send would pick.
     */
    device?: { token?: string | null; endpoint?: string | null },
  ): Promise<DeliveryOutcome> {
    const text = TEST_STRINGS[language ?? ''] ?? TEST_STRINGS.ru;
    const row = this.outboxRepo.create({
      congregationId: tenantId,
      userId,
      title: text.title,
      body: text.body,
      data: { type: 'test' },
      kind: 'test',
      dedupeKey: null,
      notBefore: null,
      status: 'pending',
      channel: null,
      emailFallback: false,
      sentAt: null,
    });
    try {
      await this.outboxRepo.insert(row);
    } catch (err: any) {
      this.logger.error(`test insert failed: ${err?.message ?? err}`);
      return { status: 'failed', channel: null };
    }
    if (!device?.token && !device?.endpoint) return this.deliver(row);

    let outcome: DeliveryOutcome;
    try {
      const where = await this.push.sendToDevice(
        tenantId,
        userId,
        device,
        row.title,
        row.body,
        row.data,
      );
      outcome =
        where === 'phone' || where === 'web'
          ? { status: 'sent', channel: where }
          : { status: where, channel: null };
    } catch (err: any) {
      this.logger.warn(`test to a device failed: ${err?.message ?? err}`);
      outcome = { status: 'failed', channel: null };
    }
    await this.outboxRepo.update(
      { id: row.id },
      {
        status: outcome.status,
        channel: outcome.channel,
        sentAt: outcome.status === 'sent' ? new Date() : null,
      },
    );
    return outcome;
  }

  /**
   * Deliver everything whose hour has come. Called by the scheduler; this is
   * what turns "wait until morning" into an actual send.
   */
  async deliverDue(now = new Date()): Promise<{ sent: number }> {
    const due = await this.outboxRepo.find({
      where: [
        // Without an hour of its own it is being sent by whoever wrote it:
        // the sweep takes only what was left lying a minute, or a sweep in
        // the middle of a batch sent it twice (review, 28 December 2026).
        {
          status: 'pending',
          notBefore: IsNull(),
          createdAt: LessThanOrEqual(new Date(now.getTime() - 60_000)),
        },
        { status: 'pending', notBefore: LessThanOrEqual(now) },
      ],
      take: 500,
      order: { createdAt: 'ASC' },
    });
    for (const row of due) await this.deliver(row, now);
    return { sent: due.length };
  }

  /**
   * Forget what was sent long ago. The dedupe keys only need to outlive the
   * thing they describe, and a ledger nobody prunes becomes its own problem.
   */
  async cleanupOld(olderThanDays = 90): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
    const res = await this.outboxRepo
      .createQueryBuilder()
      .delete()
      .where('status IN (:...done)', { done: ['sent', 'no_device', 'failed'] })
      .andWhere('created_at < :cutoff', { cutoff })
      .execute();
    return res.affected ?? 0;
  }

  /**
   * What this person hears about. Everything is on unless they turned it off,
   * so a fresh account needs no rows at all.
   */
  async getPreferences(userId: string): Promise<Record<string, boolean>> {
    const rows = await this.preferencesRepo.find({ where: { userId } });
    const off = new Map(rows.map((r) => [r.category, r.enabled]));
    // An always-on category reads «on» whatever an old row says: a row left
    // from before R-37 must not show a switch that does nothing as «off».
    return Object.fromEntries(
      NOTIFICATION_CATEGORIES.map((c) => [
        c,
        isAlwaysOn(c) ? true : (off.get(c) ?? true),
      ]),
    );
  }

  /** Store a choice. Turning something back on removes the row rather than
   * keeping a `true` around — the absence IS the default. */
  async setPreference(
    userId: string,
    category: string,
    enabled: boolean,
  ): Promise<Record<string, boolean>> {
    if (
      !NOTIFICATION_CATEGORIES.includes(category as NotificationCategory) ||
      // An app from before R-37 still shows these switches: the answer puts
      // them back on rather than storing a choice that would do nothing.
      isAlwaysOn(category)
    ) {
      return this.getPreferences(userId);
    }
    if (enabled) {
      await this.preferencesRepo.delete({ userId, category });
    } else {
      const existing = await this.preferencesRepo.findOne({
        where: { userId, category },
      });
      if (existing) {
        await this.preferencesRepo.update(
          { id: existing.id },
          { enabled: false },
        );
      } else {
        await this.preferencesRepo.insert({ userId, category, enabled: false });
      }
    }
    return this.getPreferences(userId);
  }

  /**
   * How much the congregation was told over the last days, and how much of
   * it reached nobody — for an administrator to see whether it is getting
   * noisier (notifications R-42, 6 December 2026). Counts only: no names, no
   * words. Test sends and what still waits for the morning are left out.
   */
  async volume(
    tenantId: string,
    now: Date = new Date(),
    days = VOLUME_DAYS,
  ): Promise<NotificationVolume> {
    const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const rows = await this.outboxRepo
      .createQueryBuilder('o')
      .select('o.kind', 'kind')
      .addSelect('o.status', 'status')
      .addSelect('o.user_id', 'userId')
      .addSelect('COUNT(*)', 'count')
      .where('o.congregation_id = :tenantId', { tenantId })
      .andWhere('o.created_at >= :since', { since })
      .andWhere('o.kind <> :test', { test: 'test' })
      .andWhere('o.status <> :pending', { pending: 'pending' })
      .groupBy('o.kind')
      .addGroupBy('o.status')
      .addGroupBy('o.user_id')
      .getRawMany<VolumeRow>();
    return summarizeVolume(rows, days);
  }
}

export const VOLUME_DAYS = 30;

export interface VolumeRow {
  kind: string;
  status: string;
  userId: string;
  count: string | number;
}

export interface NotificationVolume {
  days: number;
  total: number;
  /** No device took it and no letter stood in, or the send failed. */
  undelivered: number;
  byCategory: Record<NotificationCategory | 'other', number>;
  /** People told anything at all. */
  people: number;
  /** Per person told anything, one decimal. */
  averagePerPerson: number;
  mostForOne: number;
}

export function summarizeVolume(
  rows: VolumeRow[],
  days = VOLUME_DAYS,
): NotificationVolume {
  const byCategory = Object.fromEntries(
    [...NOTIFICATION_CATEGORIES, 'other'].map((c) => [c, 0]),
  ) as NotificationVolume['byCategory'];
  const perPerson = new Map<string, number>();
  let total = 0;
  let undelivered = 0;
  for (const r of rows) {
    const n = Number(r.count);
    total += n;
    if (r.status !== 'sent') undelivered += n;
    byCategory[categoryOfKind(r.kind)] += n;
    perPerson.set(r.userId, (perPerson.get(r.userId) ?? 0) + n);
  }
  const people = perPerson.size;
  return {
    days,
    total,
    undelivered,
    byCategory,
    people,
    averagePerPerson: people ? Math.round((total / people) * 10) / 10 : 0,
    mostForOne: people ? Math.max(...perPerson.values()) : 0,
  };
}
