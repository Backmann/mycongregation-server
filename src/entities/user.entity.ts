import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { Congregation } from './congregation.entity';
import { UserRole } from '../common/enums/user-role.enum';
@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string;
  @Column({ type: 'uuid' })
  @Index()
  congregationId!: string;
  @ManyToOne(() => Congregation, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'congregation_id' })
  congregation!: Congregation;
  /**
   * The address is DELIVERY, not identity — see login_name below.
   *
   * It was UNIQUE from the first migration, which is what made a shared family
   * mailbox impossible: a husband and wife could not both have a login. The
   * uniqueness is gone; a lowered index remains for the lookup's sake.
   *
   * And it may be missing altogether. Most of this congregation has no address
   * written down anywhere; their invitation is a code handed over in person,
   * and their password, if forgotten, is reset by an elder rather than by a
   * letter. That is the honest cost, and it is smaller than having no login.
   */
  @Column({ type: 'varchar', length: 255, nullable: true })
  email!: string | null;

  /**
   * What this person types to sign in. Unique across every congregation,
   * because at the login screen we do not yet know which one they belong to.
   *
   * Nullable in the schema only: every path that creates an account fills it
   * in, and a null would show up as an account nobody can name. See
   * UsersService.settleLoginNameFor.
   */
  @Column({ name: 'login_name', type: 'varchar', length: 64, nullable: true })
  loginName!: string | null;
  @Column({ type: 'varchar', length: 255, select: false, nullable: true })
  passwordHash!: string | null;
  @Column({
    type: 'enum',
    enum: UserRole,
    default: UserRole.PUBLISHER,
  })
  role!: UserRole;
  @Column({ type: 'boolean', default: true })
  isActive!: boolean;
  /**
   * A stage screen's own name — «Экран сцены · Зал Царства Hamm». People are
   * named by their publisher card; a stage screen has none (20 October 2026).
   */
  @Column({ type: 'varchar', length: 80, nullable: true })
  displayLabel!: string | null;
  /**
   * The digits that open a stage screen's menu (check the screen, sign out),
   * known to the few brothers who set it up — so a child tapping the laptop
   * gets nowhere. Hashed like a password; only for role STAGE.
   */
  @Column({ type: 'varchar', length: 255, select: false, nullable: true })
  stagePinHash!: string | null;
  /**
   * Whether this user may view publishers' private data (contacts, notes,
   * personal dates, removal details). Admins and elders always can; for any
   * other role this flag, set by an admin, grants the same visibility.
   */
  @Column({
    type: 'boolean',
    name: 'can_view_private_data',
    default: false,
  })
  canViewPrivateData!: boolean;

  /**
   * Platform owner / maintainer account. Set only via the database — never
   * exposed in any API or UI. Protected from role change, deactivation, email
   * change and password reset performed by other admins.
   */
  @Column({ type: 'boolean', name: 'is_owner', default: false })
  isOwner!: boolean;

  /**
   * When true, this user's presence (online / last active) is hidden from
   * other users in the admin list. Activity is still recorded; it is simply
   * masked for everyone except the user themselves.
   */
  @Column({ type: 'boolean', name: 'hide_presence', default: false })
  hidePresence!: boolean;
  @Column({
    type: 'varchar',
    length: 2,
    default: 'ru',
    comment: 'ISO 639-1 UI language code (ru, en, de)',
  })
  uiLanguage!: string;
  @Column({ type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null;

  /**
   * Last time the user made an authenticated request (throttled write).
   * Drives presence ("online") and "last active" on the admin user list.
   * Distinct from lastLoginAt, which only records sign-in events.
   */
  @Column({ type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null;

  /** sha256 of the active password-reset token (never the token itself). */
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  resetTokenHash!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  resetTokenExpiresAt!: Date | null;

  @Column({
    name: 'invite_code_hash',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  inviteCodeHash!: string | null;

  @Column({
    name: 'invite_code_expires_at',
    type: 'timestamptz',
    nullable: true,
  })
  inviteCodeExpiresAt!: Date | null;

  /**
   * Superseded, and kept only so a migration is not needed to drop it.
   *
   * It counted wrong guesses against ONE account, which worked while an
   * address said which account was being guessed at. The code now identifies
   * the account by itself, so a wrong code belongs to nobody and there is
   * nothing to count it against. Guessing is limited per source instead —
   * see AuthService.redeemInvite.
   */
  @Column({ name: 'invite_code_attempts', type: 'int', default: 0 })
  inviteCodeAttempts!: number;

  /**
   * When this account was last turned away at the door, and why — for the
   * elder who is helping (UsersService.noteFailedLogin). The reason is one
   * of four words, never what was typed.
   *
   * `select: false` on both, and read only where they are shown: the server
   * starts a few seconds before its migrations run, and a column every query
   * on users selects would fail every sign-in during those seconds.
   */
  @Column({
    name: 'last_failed_login_at',
    type: 'timestamptz',
    nullable: true,
    select: false,
  })
  lastFailedLoginAt!: Date | null;

  @Column({
    name: 'last_failed_login_reason',
    type: 'varchar',
    length: 20,
    nullable: true,
    select: false,
  })
  lastFailedLoginReason!: string | null;
  /**
   * Set when the sign-in was closed because its card left the congregation;
   * a card brought back within 30 days opens it again (users audit,
   * 6 December 2026). Cleared whenever an administrator switches it.
   */
  @Column({
    name: 'closed_on_departure_at',
    type: 'timestamptz',
    nullable: true,
  })
  closedOnDepartureAt!: Date | null;
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt!: Date | null;
  /**
   * What this person last signed in from — updated on EVERY request, beside
   * the presence stamp, because it is the same kind of fact: it changes when
   * he changes device or updates the app, and a screen showing it should not
   * wait for a new session to learn that.
   */
  @Column({ type: 'varchar', length: 20, nullable: true })
  clientPlatform!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  clientKind!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  clientOs!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  clientAppVersion!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  clientSeenAt!: Date | null;

  /**
   * What the person's device last said about notifications, in its own words:
   * `ok`, `denied`, `off`, `not_installed` (an iPhone that opened the site in
   * Safari instead of from the Home Screen), `unsupported`, `no_token`.
   *
   * The server can see THAT somebody has no device registered; only the
   * device knows WHY. Without it «не приходят» could be answered only by
   * asking the person to read their screen aloud.
   */
  @Column({ type: 'varchar', length: 24, nullable: true })
  pushState!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  pushStateAt!: Date | null;

  /**
   * How often to recall the person's own assignments: null or `full` — every
   * step of the ladder; `short` — a week before and the evening before.
   * Nothing here switches the evening before off.
   */
  @Column({ type: 'varchar', length: 8, nullable: true })
  reminderLadder!: string | null;
}
