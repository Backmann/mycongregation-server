import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Publisher } from '../entities/publisher.entity';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CongregationClock } from '../common/congregation-clock.service';
import { refusal } from '../common/errors/refusal';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';

/** The only words a «Вход не нужен» may carry — never free text (R-25). */
export const NOT_NEEDED_REASONS = ['no_device', 'child', 'declined'] as const;
export type NotNeededReason = (typeof NOT_NEEDED_REASONS)[number];

/** How long the mark stands before the card is looked at again. */
export const NOT_NEEDED_MONTHS = 12;

export interface WithoutLoginRow {
  publisherId: string;
  displayName: string;
  appointment: string;
  groupName: string | null;
  /** Monday of the nearest week with a published part of his, or null. */
  nextPartWeek: string | null;
  notNeeded: {
    reason: NotNeededReason;
    until: string;
    /** The year is over: counted again, to be looked at. */
    expired: boolean;
  } | null;
}

export interface WithoutLoginReport {
  /** Cards with no sign-in, the marked ones left out — the screen's number. */
  count: number;
  /** Marked «Вход не нужен», still within their year. */
  notNeeded: number;
  rows: WithoutLoginRow[];
}

/** `day` moved by whole months, the end of a short month kept inside it. */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/** Monday of the week `day` falls in (weeks are stored by their Monday). */
function mondayOf(day: string): string {
  const t = new Date(`${day}T00:00:00Z`);
  const back = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - back);
  return t.toISOString().slice(0, 10);
}

/**
 * Cards with no sign-in (users screen, release 2, R-25): who still has to be
 * given access, with the ones who have a part coming first — they are the
 * ones a missing notification hurts. A card may be marked «Вход не нужен»
 * for a year; it then leaves the count, and comes back by itself.
 *
 * «No sign-in» is no account at all, or a removed one. An account switched
 * off is a sign-in somebody decided about: it stays on the main list.
 */
@Injectable()
export class WithoutLoginService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly clock: CongregationClock,
    @Optional() private readonly auditLog?: AuditLogService,
  ) {}

  async report(tenantId: string): Promise<WithoutLoginReport> {
    const today = await this.clock.todayFor(tenantId);
    const rows = await this.dataSource.query<
      {
        id: string;
        display_name: string;
        appointment: string;
        group_name: string | null;
        next_week: string | null;
        reason: NotNeededReason | null;
        until: string | null;
      }[]
    >(
      `SELECT p.id, p.display_name, p.appointment, g.name AS group_name,
              p.login_not_needed_reason AS reason,
              to_char(p.login_not_needed_until, 'YYYY-MM-DD') AS until,
              (SELECT to_char(min(a.week_start_date), 'YYYY-MM-DD')
                 FROM assignments a
                WHERE a.congregation_id = p.congregation_id
                  AND a.deleted_at IS NULL
                  AND a.status = 'published'
                  AND a.week_start_date >= $2
                  AND (a.publisher_id = p.id OR a.assistant_publisher_id = p.id)
              ) AS next_week
         FROM publishers p
         LEFT JOIN service_groups g
                ON g.id = p.service_group_id AND g.deleted_at IS NULL
         LEFT JOIN users u ON u.id = p.user_id AND u.deleted_at IS NULL
        WHERE p.congregation_id = $1
          AND p.deleted_at IS NULL
          AND p.removed_at IS NULL
          AND p.anonymized_at IS NULL
          AND u.id IS NULL`,
      [tenantId, mondayOf(today)],
    );

    const out: WithoutLoginRow[] = rows.map((r) => ({
      publisherId: r.id,
      displayName: r.display_name,
      appointment: r.appointment,
      groupName: r.group_name,
      nextPartWeek: r.next_week,
      notNeeded:
        r.reason && r.until
          ? { reason: r.reason, until: r.until, expired: r.until < today }
          : null,
    }));
    const standing = (r: WithoutLoginRow) =>
      !!r.notNeeded && !r.notNeeded.expired;
    // Who to see first: a part coming, the soonest first; then by name. The
    // marked ones last — the screen shows them as a section of their own.
    out.sort(
      (a, b) =>
        Number(standing(a)) - Number(standing(b)) ||
        (a.nextPartWeek ?? '9999').localeCompare(b.nextPartWeek ?? '9999') ||
        a.displayName.localeCompare(b.displayName, 'ru'),
    );
    const notNeeded = out.filter(standing).length;
    return { count: out.length - notNeeded, notNeeded, rows: out };
  }

  async mark(admin: AuthenticatedUser, publisherId: string, reason: string) {
    // The word is checked by NotNeededDto before it gets here.
    const card = await this.withoutLogin(admin.congregationId, publisherId);
    const today = await this.clock.todayFor(admin.congregationId);
    const until = addMonths(today, NOT_NEEDED_MONTHS);
    await this.dataSource.getRepository(Publisher).update(
      { id: card.id },
      {
        loginNotNeededReason: reason as NotNeededReason,
        loginNotNeededUntil: until,
      },
    );
    await this.auditLog?.logFact({
      tenantId: admin.congregationId,
      entityType: 'publisher',
      entityId: card.id,
      action: 'UPDATE',
      actorUserId: admin.id,
      subjectId: card.id,
      detail: { loginNotNeeded: reason, loginNotNeededUntil: until },
    });
    return { reason, until };
  }

  async clear(admin: AuthenticatedUser, publisherId: string) {
    const card = await this.dataSource.getRepository(Publisher).findOne({
      where: { id: publisherId, congregationId: admin.congregationId },
      select: { id: true, loginNotNeededReason: true },
    });
    if (!card) throw new NotFoundException('Publisher not found');
    if (!card.loginNotNeededReason) return { cleared: false };
    await this.dataSource
      .getRepository(Publisher)
      .update(
        { id: card.id },
        { loginNotNeededReason: null, loginNotNeededUntil: null },
      );
    await this.auditLog?.logFact({
      tenantId: admin.congregationId,
      entityType: 'publisher',
      entityId: card.id,
      action: 'UPDATE',
      actorUserId: admin.id,
      subjectId: card.id,
      detail: { loginNotNeeded: null },
    });
    return { cleared: true };
  }

  /** A card of this congregation, present, with no living sign-in. */
  private async withoutLogin(tenantId: string, publisherId: string) {
    const rows = await this.dataSource.query<
      { id: string; has_login: boolean }[]
    >(
      `SELECT p.id, (u.id IS NOT NULL) AS has_login
         FROM publishers p
         LEFT JOIN users u ON u.id = p.user_id AND u.deleted_at IS NULL
        WHERE p.id = $1 AND p.congregation_id = $2
          AND p.deleted_at IS NULL AND p.removed_at IS NULL
          AND p.anonymized_at IS NULL`,
      [publisherId, tenantId],
    );
    if (!rows.length) throw new NotFoundException('Publisher not found');
    if (rows[0].has_login) {
      throw new ConflictException(
        refusal('HAS_APP_ACCESS', 'This person already has app access'),
      );
    }
    return rows[0];
  }
}
