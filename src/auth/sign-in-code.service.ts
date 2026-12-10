import type { SupportedLanguage } from '../common/i18n/supported-languages';
import { placeWords } from './place-words';
import { endSessions } from './end-sessions';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, MoreThan } from 'typeorm';
import { RefreshSession } from '../entities/refresh-session.entity';
import { Congregation } from '../entities/congregation.entity';
import { MailService } from '../mail/mail.service';
import { UsersService } from '../users/users.service';
import { minutesOfDayIn } from '../common/congregation-clock';
import { SignInCode } from '../entities/sign-in-code.entity';
import { User } from '../entities/user.entity';
import { UserRole } from '../common/enums/user-role.enum';
import { refusal } from '../common/errors/refusal';
import { AuditLogService } from '../audit-log/audit-log.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { AuthenticatedUser } from './decorators/current-user.decorator';
import type { ClientInfo } from './read-client';
import { AuthService } from './auth.service';
import {
  formatInviteCode,
  hashInviteCode,
  makeInviteCode,
} from './invite-code';

/** A code made on one's own device lives ten minutes. */
export const SIGN_IN_CODE_MS = 10 * 60 * 1000;
/** One an administrator hands over lives thirty: he may be explaining it. */
export const SIGN_IN_CODE_BY_ADMIN_MS = 30 * 60 * 1000;
/** Wrong codes from one address before it must wait. */
/**
 * Twenty codes that never existed, per address, per ten minutes. Not five:
 * a hall's Wi-Fi is one address for everybody in it, and five people
 * mistyping once each must not lock the sixth out. Guessing stays hopeless —
 * 31^8 ≈ 8.5·10^11 codes, so twenty tries find one with odds of 2·10^-11.
 */
const FAILURES_ALLOWED = 20;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;

/**
 * Cyrillic letters that look like letters of the code. A brother typing on
 * a Russian keyboard writes «К7ОМ-3ХРD» and means K7QM-3XPD's lookalikes;
 * of the code's alphabet, these ten have twins that a person cannot tell
 * apart on a screen (3 December 2026). О is left out on purpose: the
 * alphabet has no O, so it is a mistake either way.
 */
const CYRILLIC_TWINS: Record<string, string> = {
  А: 'A',
  В: 'B',
  Е: 'E',
  К: 'K',
  М: 'M',
  Н: 'H',
  Р: 'P',
  С: 'C',
  Т: 'T',
  Х: 'X',
  У: 'Y',
  З: '3',
};

/**
 * What was typed, as the code: any case, any spacing or dash, and the
 * Cyrillic twins read as the Latin letters they look like.
 */
export function normalizeSignInCode(input: string): string {
  return [...(input ?? '').toUpperCase()]
    .map((ch) => CYRILLIC_TWINS[ch] ?? ch)
    .join('')
    .replace(/[^A-Z0-9]/g, '');
}

export type SignInCodeState = 'waiting' | 'used' | 'expired' | 'cancelled';

export interface SignInCodeStatus {
  id: string;
  state: SignInCodeState;
  expiresAt: string;
  usedAt: string | null;
  usedPlatform: string | null;
  usedKind: string | null;
  /** The sign-in the code made — for «Выйти там». */
  sessionId: string | null;
}

export { placeWords };

/**
 * «Войти на другом устройстве» (Lionel, 3 December 2026): a person already
 * signed in shows a code on that device, and types it — or points the new
 * phone's camera at its QR — where he wants to be signed in. No password and
 * no mailbox: nine of the 74 have no address, and a password set once on a
 * phone is the thing people forget.
 *
 * The code is CHECKED before it is spent (`check`) and spent only where the
 * person chooses (`redeem`): the page a camera opens asks «в браузере или в
 * приложении?», and a code spent in the browser by the one who wanted the
 * app would send him back for a second code.
 */
@Injectable()
export class SignInCodeService {
  private readonly logger = new Logger(SignInCodeService.name);
  private readonly failures = new Map<string, number[]>();

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly auth: AuthService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly auditLog?: AuditLogService,
    @Optional() private readonly mail?: MailService,
    @Optional() private readonly users?: UsersService,
  ) {}

  private get codes() {
    return this.dataSource.getRepository(SignInCode);
  }

  /** A code for oneself, from a device one is signed in on. */
  async create(
    user: AuthenticatedUser,
  ): Promise<{ id: string; code: string; expiresAt: string }> {
    const from = await this.liveSignIn(user);
    const account = await this.account(user.id, user.congregationId);
    return this.issue(account, null, from, SIGN_IN_CODE_MS);
  }

  /**
   * A code an administrator makes for somebody without his phone or a
   * mailbox (the person sits beside him, or is on the phone). The password
   * stays as it was; the journal says who made it, and the person is told.
   */
  async createFor(
    admin: AuthenticatedUser,
    userId: string,
  ): Promise<{ id: string; code: string; expiresAt: string }> {
    const from = await this.liveSignIn(admin);
    const account = await this.account(userId, admin.congregationId);
    // The same bar as a new password: a code is a way into the account, and
    // the owner's is not another administrator's to open.
    if (account.isOwner && account.id !== admin.id) {
      throw new ForbiddenException(
        refusal('OWNER_PROTECTED', 'The owner account is protected'),
      );
    }
    // A code made for somebody else is not tied to the administrator's own
    // sign-in: he may make it at the hall's computer and sign out at once,
    // and the person must still get in. It still ends with the person's own
    // sign-ins (a new password ends them all), and the journal keeps it.
    const made = await this.issue(
      account,
      admin.id,
      account.id === admin.id ? from : null,
      SIGN_IN_CODE_BY_ADMIN_MS,
    );
    await this.auditLog?.logFact({
      tenantId: admin.congregationId,
      entityType: 'user',
      entityId: account.id,
      action: 'UPDATE',
      actorUserId: admin.id,
      detail: { signInCode: 'issued' },
    });
    if (account.id !== admin.id) {
      await this.notifications?.notify({
        tenantId: admin.congregationId,
        userIds: [account.id],
        kind: 'sign_in',
        urgent: true,
        key: `sign-in-code:${made.id}`,
        text: (lang) => ({
          title: {
            ru: 'Код для входа',
            de: 'Anmeldecode',
            en: 'Sign-in code',
          }[lang],
          body: {
            ru: 'Администратор собрания выдал вам код для входа на новом устройстве. Если вы его не просили, сообщите ему.',
            de: 'Der Administrator der Versammlung hat Ihnen einen Code für die Anmeldung auf einem neuen Gerät gegeben. Wenn Sie ihn nicht angefordert haben, sagen Sie es ihm.',
            en: 'The congregation administrator gave you a code to sign in on a new device. If you did not ask for it, tell him.',
          }[lang],
        }),
        data: { type: 'sign_in_new' },
      });
      // And a letter, as for a password an administrator set: seven people
      // with notifications off would otherwise learn nothing (3 December
      // 2026). The time is the congregation's own.
      // The code is made and journalled by now: nothing about the letter
      // may turn that into a failure for the administrator.
      if (account.email) {
        try {
          await this.mail?.sendSignInCodeByAdmin(
            account.email,
            account.uiLanguage,
            await this.clockTime(
              account.congregationId,
              new Date(made.expiresAt),
            ),
            {
              recipientName:
                (await this.users?.firstNameOf(account.id)) ?? null,
            },
          );
        } catch (err) {
          this.logger.warn(
            `sign-in-code letter not sent: ${(err as Error).message}`,
          );
        }
      }
    }
    return made;
  }

  /** How the code is doing — for the device that shows it. */
  async status(user: AuthenticatedUser, id: string): Promise<SignInCodeStatus> {
    const row = await this.codes.findOne({
      where: { id, userId: user.id, congregationId: user.congregationId },
    });
    if (!row) throw new NotFoundException('Code not found');
    return SignInCodeService.shape(row);
  }

  async cancel(user: AuthenticatedUser, id: string): Promise<SignInCodeStatus> {
    const row = await this.codes.findOne({
      where: { id, userId: user.id, congregationId: user.congregationId },
    });
    if (!row) throw new NotFoundException('Code not found');
    if (!row.usedAt && !row.cancelledAt) {
      row.cancelledAt = new Date();
      await this.codes.save(row);
    }
    return SignInCodeService.shape(row);
  }

  /**
   * Is this a code that would let one in — without spending it. The page a
   * phone's camera opens asks this first, and only then «где войти?».
   */
  async check(code: string, ip: string): Promise<{ expiresAt: string }> {
    const ticket = this.mustNotBeGuessing(ip);
    const row = await this.living(code, ip, ticket);
    return { expiresAt: row.expiresAt.toISOString() };
  }

  /** Spends the code here, and signs this device in. */
  async redeem(code: string, ip: string, client?: ClientInfo) {
    const ticket = this.mustNotBeGuessing(ip);
    const row = await this.living(code, ip, ticket);
    const user = await this.dataSource.getRepository(User).findOne({
      where: { id: row.userId, congregationId: row.congregationId },
    });
    if (!user || !user.isActive || user.role === UserRole.STAGE) {
      throw SignInCodeService.old();
    }
    // Spent once, by whoever is first: two devices typing the same code at
    // the same moment do not both get in.
    const spent = await this.codes
      .createQueryBuilder()
      .update()
      .set({
        usedAt: () => 'now()',
        usedPlatform: client?.platform ?? null,
        usedKind: client?.kind ?? null,
      })
      .where(
        'id = :id AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > now()',
        { id: row.id },
      )
      .execute();
    if (!spent.affected) throw SignInCodeService.old();
    const { tokens, sessionId } = await this.auth.signInByCode(user, client);
    await this.codes.update({ id: row.id }, { usedSessionId: sessionId });
    this.logger.log(
      `sign-in code used by ${user.loginName ?? user.id} on ${client?.platform ?? '?'}/${client?.kind ?? '?'}`,
    );
    await this.notifications?.notify({
      tenantId: user.congregationId,
      userIds: [user.id],
      kind: 'sign_in',
      urgent: true,
      key: `sign-in:${row.id}`,
      text: (lang) => ({
        title: { ru: 'Новый вход', de: 'Neue Anmeldung', en: 'New sign-in' }[
          lang
        ],
        body: {
          ru: `Выполнен вход: ${placeWords(client?.platform ?? null, client?.kind ?? null, lang)}. Если это не вы, выйдите там в «Где вы вошли».`,
          de: `Angemeldet: ${placeWords(client?.platform ?? null, client?.kind ?? null, lang)}. Wenn Sie das nicht waren, melden Sie das Gerät unter „Wo Sie angemeldet sind“ ab.`,
          en: `Signed in: ${placeWords(client?.platform ?? null, client?.kind ?? null, lang)}. If this was not you, sign it out under “Where you are signed in”.`,
        }[lang],
      }),
      data: { type: 'sign_in_new' },
    });
    return tokens;
  }

  /**
   * «Выйти там»: one of one's own sign-ins ended from another device. Until
   * now the list only showed where one was in (3 December 2026).
   */
  async signOutPlace(user: AuthenticatedUser, familyId: string) {
    await this.liveSignIn(user);
    const ended = await endSessions(
      this.dataSource.getRepository(RefreshSession),
      {
        userId: user.id,
        familyId,
      },
    );
    if (!ended) throw new NotFoundException('Sign-in not found');
    return { signedOut: true };
  }

  /**
   * «Выйти на всех других устройствах» — from one's own device, every other
   * sign-in ended at once (users audit, 6 December 2026). One by one was the
   * only way, and a person with a lost phone and a tablet at home should not
   * need to ring an elder.
   */
  async signOutOthers(user: AuthenticatedUser) {
    const here = await this.liveSignIn(user);
    // Every live chain from the table itself — the list a person sees is cut
    // at twelve (review of 6 December 2026). The same as a new password of
    // one's own does.
    const ended = (await this.users?.endOtherSignIns(user.id, here)) ?? 0;
    return { ended };
  }

  /**
   * Where a person is signed in, for an administrator helping him (users
   * audit, 6 December 2026): the places only, as «Где вы вошли» shows them
   * to the person himself.
   */
  async placesOf(admin: AuthenticatedUser, userId: string) {
    const account = await this.dataSource.getRepository(User).findOne({
      where: { id: userId, congregationId: admin.congregationId },
      select: { id: true },
    });
    if (!account) throw new NotFoundException('User not found');
    return (await this.users?.signedInPlaces(account.id)) ?? [];
  }

  /**
   * «Выйти на всех устройствах» by an administrator — the lost or stolen
   * phone of somebody with no other device (users audit, 6 December 2026).
   * The password stays: a new one for a person who forgets passwords is the
   * very thing a code exists to spare him. He is told, so that being thrown
   * out is never a mystery, and the journal keeps who did it. Not for one's
   * own account (that is «на всех других устройствах») nor the owner's.
   */
  async endAllFor(admin: AuthenticatedUser, userId: string) {
    await this.liveSignIn(admin);
    const account = await this.dataSource.getRepository(User).findOne({
      where: { id: userId, congregationId: admin.congregationId },
    });
    if (!account) throw new NotFoundException('User not found');
    if (account.id === admin.id) {
      throw new ForbiddenException(
        refusal(
          'SESSIONS_OWN',
          'Your own sign-ins are ended from «Где вы вошли».',
        ),
      );
    }
    if (account.isOwner) {
      throw new ForbiddenException(
        refusal('OWNER_PROTECTED', 'The owner account is protected'),
      );
    }
    const ended = await endSessions(
      this.dataSource.getRepository(RefreshSession),
      { userId: account.id },
    );
    await this.auditLog?.logFact({
      tenantId: admin.congregationId,
      entityType: 'user',
      entityId: account.id,
      action: 'UPDATE',
      actorUserId: admin.id,
      detail: { signedOutEverywhere: ended },
    });
    const words = (lang: SupportedLanguage) => ({
      title: {
        ru: 'Входы завершены',
        de: 'Anmeldungen beendet',
        en: 'Sign-ins ended',
      }[lang],
      body: {
        ru: 'Администратор собрания завершил ваши входы на всех устройствах. Пароль прежний — войдите снова. Если вы об этом не просили, сообщите ему.',
        de: 'Der Administrator der Versammlung hat Ihre Anmeldungen auf allen Geräten beendet. Das Passwort ist unverändert — melden Sie sich erneut an. Wenn Sie das nicht wollten, sagen Sie es ihm.',
        en: 'The congregation administrator ended your sign-ins on every device. Your password is unchanged — sign in again. If you did not ask for this, tell him.',
      }[lang],
    });
    // A push may reach a device that is no longer signed in; the letter is
    // what reaches him for sure. The sign-ins are ended and journalled
    // already: a failed notice is not a failure of that.
    try {
      await this.notifications?.notify({
        tenantId: admin.congregationId,
        userIds: [account.id],
        kind: 'sign_in',
        urgent: true,
        key: `signed-out-all:${account.id}:${Date.now()}`,
        text: words,
        data: { type: 'sign_in_new' },
      });
    } catch {
      // see above
    }
    if (account.email) {
      try {
        const lang = (account.uiLanguage as SupportedLanguage) ?? 'ru';
        await this.mail?.sendNotice(account.email, lang, words(lang));
      } catch {
        // see above
      }
    }
    return { ended };
  }

  /**
   * «Выйти там» by an administrator: one of a person's devices — the lost
   * phone of somebody who still uses the computer at home (users screen,
   * release 2, R-25). The other devices stay; the person is told on them.
   */
  async endOneFor(admin: AuthenticatedUser, userId: string, familyId: string) {
    await this.liveSignIn(admin);
    const account = await this.dataSource.getRepository(User).findOne({
      where: { id: userId, congregationId: admin.congregationId },
    });
    if (!account) throw new NotFoundException('User not found');
    if (account.id === admin.id) {
      throw new ForbiddenException(
        refusal(
          'SESSIONS_OWN',
          'Your own sign-ins are ended from «Где вы вошли».',
        ),
      );
    }
    if (account.isOwner) {
      throw new ForbiddenException(
        refusal('OWNER_PROTECTED', 'The owner account is protected'),
      );
    }
    const ended = await endSessions(
      this.dataSource.getRepository(RefreshSession),
      { userId: account.id, familyId },
    );
    if (!ended) throw new NotFoundException('Sign-in not found');
    await this.auditLog?.logFact({
      tenantId: admin.congregationId,
      entityType: 'user',
      entityId: account.id,
      action: 'UPDATE',
      actorUserId: admin.id,
      detail: { signedOutThere: 1 },
    });
    const words = (lang: SupportedLanguage) => ({
      title: {
        ru: 'Вход на устройстве завершён',
        de: 'Anmeldung auf einem Gerät beendet',
        en: 'A sign-in was ended',
      }[lang],
      body: {
        ru: 'Администратор собрания завершил ваш вход на одном из устройств. Здесь вы по-прежнему вошли. Если вы об этом не просили, сообщите ему.',
        de: 'Der Administrator der Versammlung hat Ihre Anmeldung auf einem Ihrer Geräte beendet. Hier sind Sie weiterhin angemeldet. Wenn Sie das nicht wollten, sagen Sie es ihm.',
        en: 'The congregation administrator ended your sign-in on one of your devices. You are still signed in here. If you did not ask for this, tell him.',
      }[lang],
    });
    // Said on the devices that remain; the sign-in is ended and journalled
    // already, a failed notice is not a failure of that.
    try {
      await this.notifications?.notify({
        tenantId: admin.congregationId,
        userIds: [account.id],
        kind: 'sign_in',
        urgent: true,
        key: `signed-out-there:${account.id}:${familyId}`,
        text: words,
        data: { type: 'sign_in_new' },
      });
    } catch {
      // see above
    }
    return { ended };
  }

  // ------------------------------------------------------------ inside ---

  /** «17:32» on the congregation's own clock. */
  private async clockTime(congregationId: string, at: Date): Promise<string> {
    const cong = await this.dataSource.getRepository(Congregation).findOne({
      where: { id: congregationId },
      select: { id: true, timezone: true },
    });
    const minutes = minutesOfDayIn(at, cong?.timezone);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }

  /**
   * The sign-in this request comes from must still be alive. An access token
   * outlives the ending of its sign-in by up to fifteen minutes; without this
   * a phone thrown out by «выйти там» or a new password could, in those
   * minutes, make itself a code and come back in for a month — or end its
   * owner's other sign-ins (review of 3 December 2026).
   */
  private async liveSignIn(user: AuthenticatedUser): Promise<string> {
    const familyId = user.sessionFamilyId;
    const alive = familyId
      ? await this.dataSource.getRepository(RefreshSession).exists({
          where: {
            userId: user.id,
            familyId,
            revokedAt: IsNull(),
            expiresAt: MoreThan(new Date()),
          },
        })
      : false;
    if (!alive) {
      throw new UnauthorizedException('This sign-in has ended');
    }
    return familyId!;
  }

  private async account(userId: string, congregationId: string) {
    const account = await this.dataSource.getRepository(User).findOne({
      where: { id: userId, congregationId },
    });
    if (!account) throw new NotFoundException('User not found');
    if (!account.isActive) {
      throw new ConflictException(
        refusal('SIGN_IN_CODE_INACTIVE', 'This sign-in is switched off.'),
      );
    }
    // The stage screen is set up on its own; it never takes a code.
    if (account.role === UserRole.STAGE) {
      throw new ForbiddenException(
        refusal(
          'SIGN_IN_CODE_STAGE',
          'The stage screen is not signed in by code.',
        ),
      );
    }
    return account;
  }

  private async issue(
    account: User,
    issuedById: string | null,
    issuedSessionId: string | null,
    lifetimeMs: number,
  ): Promise<{ id: string; code: string; expiresAt: string }> {
    // One living code per person: a new one ends the one before it, and
    // codes a day old are let go altogether.
    await this.codes
      .createQueryBuilder()
      .update()
      .set({ cancelledAt: () => 'now()' })
      .where(
        'user_id = :u AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > now()',
        { u: account.id },
      )
      .execute();
    await this.codes
      .createQueryBuilder()
      .delete()
      .where("user_id = :u AND created_at < now() - interval '1 day'", {
        u: account.id,
      })
      .execute();
    const code = makeInviteCode();
    const row = await this.codes.save(
      this.codes.create({
        congregationId: account.congregationId,
        userId: account.id,
        codeHash: hashInviteCode(code),
        issuedById,
        issuedSessionId,
        expiresAt: new Date(Date.now() + lifetimeMs),
        usedAt: null,
        usedPlatform: null,
        usedKind: null,
        usedSessionId: null,
        cancelledAt: null,
      }),
    );
    return {
      id: row.id,
      code: formatInviteCode(code),
      expiresAt: row.expiresAt.toISOString(),
    };
  }

  /**
   * The row a code names, if it would still let one in. A code that never
   * existed counts towards the wait (somebody may be guessing); a real code
   * that is used, called off or too old does not — that is a person who
   * typed yesterday's code, and he is told to make a new one instead.
   */
  private async living(
    code: string,
    ip: string,
    ticket: number,
  ): Promise<SignInCode> {
    const clean = normalizeSignInCode(code);
    const row =
      clean.length === 8
        ? await this.codes.findOne({
            where: { codeHash: hashInviteCode(clean) },
          })
        : null;
    if (!row) throw this.wrong(ip);
    // Not a guess after all: the place it took is given back.
    this.release(ip, ticket);
    if (
      row.usedAt ||
      row.cancelledAt ||
      row.expiresAt.getTime() <= Date.now()
    ) {
      throw SignInCodeService.old();
    }
    return row;
  }

  private static old(): BadRequestException {
    return new BadRequestException(
      refusal(
        'SIGN_IN_CODE_OLD',
        'This code has been used, called off or is too old; make a new one.',
      ),
    );
  }

  /** Five wrong codes from one address, then ten minutes' wait. */
  /**
   * Every try takes a place BEFORE the database is asked, and a code that
   * exists gives it back. Counting only afterwards let a burst of tries sent
   * at once all pass the check together (review of 3 December 2026).
   * Returns the place taken.
   */
  private mustNotBeGuessing(ip: string): number {
    const now = Date.now();
    const recent = (this.failures.get(ip) ?? []).filter(
      (t) => now - t < FAILURE_WINDOW_MS,
    );
    if (recent.length >= FAILURES_ALLOWED) {
      this.failures.set(ip, recent);
      throw new HttpException(
        refusal('SIGN_IN_CODE_WAIT', 'Too many wrong codes; wait ten minutes.'),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    // Unique within the list, so giving it back removes this one alone.
    let ticket = now;
    while (recent.includes(ticket)) ticket += 0.001;
    recent.push(ticket);
    this.failures.set(ip, recent);
    return ticket;
  }

  private release(ip: string, ticket: number): void {
    const list = this.failures.get(ip);
    if (!list) return;
    const at = list.indexOf(ticket);
    if (at >= 0) list.splice(at, 1);
    if (list.length === 0) this.failures.delete(ip);
  }

  /** A code that never existed: its place stays taken. */
  private wrong(ip: string): BadRequestException {
    // Addresses that stopped guessing long ago are forgotten.
    if (this.failures.size > 5000) {
      const now = Date.now();
      for (const [key, times] of this.failures) {
        if (times.every((t) => now - t >= FAILURE_WINDOW_MS)) {
          this.failures.delete(key);
        }
      }
    }
    this.logger.warn(`sign-in code refused from ${ip}`);
    return new BadRequestException(
      refusal(
        'SIGN_IN_CODE_INVALID',
        'There is no such code; check the letters.',
      ),
    );
  }

  private static shape(row: SignInCode): SignInCodeStatus {
    const state: SignInCodeState = row.usedAt
      ? 'used'
      : row.cancelledAt
        ? 'cancelled'
        : row.expiresAt.getTime() <= Date.now()
          ? 'expired'
          : 'waiting';
    return {
      id: row.id,
      state,
      expiresAt: row.expiresAt.toISOString(),
      usedAt: row.usedAt ? row.usedAt.toISOString() : null,
      usedPlatform: row.usedPlatform,
      usedKind: row.usedKind,
      // The sign-in the code made, for «Выйти там»; ending one already
      // ended answers 404, which the screen reads as done.
      sessionId: row.usedSessionId,
    };
  }
}
