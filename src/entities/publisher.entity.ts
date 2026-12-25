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
import { encryptedTransformer } from '../crypto/encrypted.transformer';
import { PublisherStatus } from '../common/enums/publisher-status.enum';
import { Congregation } from './congregation.entity';
import { User } from './user.entity';
import { ServiceGroup } from './service-group.entity';
import { Gender } from '../common/enums/gender.enum';
import { PublisherAppointment } from '../common/enums/publisher-appointment.enum';
import { SpiritualStatus } from '../common/enums/spiritual-status.enum';
import { PioneerType } from '../common/enums/pioneer-type.enum';
import { RemovalReason } from '../common/enums/removal-reason.enum';

@Entity('publishers')
@Index(['lastName', 'firstName'])
export class Publisher {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // ---- Tenant key ----
  @Column({ type: 'uuid' })
  @Index()
  congregationId!: string;

  @ManyToOne(() => Congregation, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'congregation_id' })
  congregation!: Congregation;

  // ---- Optional 1:1 with auth User ----
  @Column({ type: 'uuid', nullable: true, unique: true })
  userId!: string | null;

  // Login (user id) that last edited this card; surfaced as
  // lastEditedByName on GET :id so edits can be signed on the card.
  @Column({ type: 'uuid', nullable: true })
  lastEditedById!: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'user_id' })
  user!: User | null;

  // ---- Service group ----
  @Column({ type: 'uuid', nullable: true })
  @Index()
  serviceGroupId!: string | null;

  @ManyToOne(() => ServiceGroup, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'service_group_id' })
  serviceGroup!: ServiceGroup | null;

  // ---- Personal ----
  @Column({ type: 'varchar', length: 100 })
  firstName!: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  middleName!: string | null;

  @Column({ type: 'varchar', length: 100 })
  lastName!: string;

  @Column({ type: 'varchar', length: 255 })
  displayName!: string;

  @Column({ type: 'enum', enum: Gender })
  gender!: Gender;

  @Column({ type: 'date', nullable: true })
  birthDate!: string | null;

  // ---- Contacts ----
  @Column({ type: 'text', nullable: true, transformer: encryptedTransformer })
  mobilePhone!: string | null;

  @Column({ type: 'text', nullable: true, transformer: encryptedTransformer })
  email!: string | null;

  @Column({ type: 'text', nullable: true, transformer: encryptedTransformer })
  address!: string | null;

  /** He does not want his home on the territory servant's map (R-75). */
  @Column({ type: 'boolean', default: false })
  homeOffMap!: boolean;

  // ---- Circumstances the annual report (S-10) asks about ----
  //
  // Pastoral information: plain columns, but stripped from any response that
  // is not for an administrator or an elder. On the card rather than typed
  // once a year, so the yearly figures come out right by themselves.

  /** Deaf, and needs sign-language interpretation. */
  @Column({ type: 'boolean', name: 'is_deaf', default: false })
  isDeaf!: boolean;

  @Column({ type: 'boolean', name: 'is_blind', default: false })
  isBlind!: boolean;

  /** In a penal institution or prison. */
  @Column({ type: 'boolean', name: 'is_imprisoned', default: false })
  isImprisoned!: boolean;

  /**
   * When the publisher last confirmed their contacts are current, and who did
   * it — themselves, or the secretary on behalf of someone without an account.
   * Checked once a service year, from 1 September.
   */
  @Column({ type: 'timestamptz', nullable: true })
  contactsConfirmedAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  contactsConfirmedByUserId!: string | null;

  // ---- Status flags ----
  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  // ---- Spirituality ----
  @Column({
    type: 'enum',
    enum: PublisherAppointment,
    default: PublisherAppointment.PUBLISHER,
  })
  appointment!: PublisherAppointment;

  @Column({ type: 'date', nullable: true })
  baptismDate!: string | null;

  /**
   * In our congregation since — the first day of the month he came
   * (1 November 2026). Null: here for as long as our records go. Counting
   * for his standing, the S-1 and the annual report starts no earlier.
   */
  @Column({ type: 'date', name: 'member_since', nullable: true })
  memberSince!: string | null;

  /**
   * The secretary said a card whose reports begin before `memberSince` is
   * right — a transfer whose earlier months stay with the old congregation
   * (R-41). Cleared whenever `memberSince` changes.
   */
  @Column({
    type: 'timestamptz',
    name: 'member_since_checked_at',
    nullable: true,
  })
  memberSinceCheckedAt!: Date | null;

  /**
   * The congregation's own day the card became an unbaptized publisher's
   * (R-41): the body coordinator is offered an announcement for the first
   * midweek meeting after it. Kept as history when the appointment moves on.
   */
  @Column({ type: 'date', name: 'unbaptized_since', nullable: true })
  unbaptizedSince!: string | null;

  @Column({
    type: 'enum',
    enum: SpiritualStatus,
    default: SpiritualStatus.UNKNOWN,
  })
  spiritualStatus!: SpiritualStatus;

  @Column({
    type: 'date',
    nullable: true,
    comment: 'For unbaptized publishers',
  })
  ministryStartDate!: string | null;

  @Column({ type: 'enum', enum: PioneerType, default: PioneerType.NONE })
  pioneerType!: PioneerType;

  @Column({ type: 'date', nullable: true })
  pioneerSince!: string | null;

  /**
   * The monthly hours of a special pioneer or a missionary when it is not
   * the usual 100 — 90 is the only other one (Lionel, 30 October 2026). Null
   * means 100, and it is null for every other kind: it is reset when the
   * kind changes. Set on the card by whoever sets the kind.
   */
  @Column({ type: 'smallint', nullable: true })
  pioneerMonthGoal!: number | null;

  @Column({ type: 'text', nullable: true, transformer: encryptedTransformer })
  notes!: string | null;

  // ---- Capabilities (what assignments this publisher can perform) ----
  @Column({ type: 'jsonb', default: {} })
  capabilities!: Record<string, boolean>;

  // ---- Public talk repertoire (outline numbers this brother gives) ----
  @Column({ type: 'int', array: true, default: () => "'{}'" })
  publicTalkNumbers!: number[];

  // ---- Removal lifecycle ----
  @Column({ type: 'enum', enum: RemovalReason, nullable: true })
  removalReason!: RemovalReason | null;

  @Column({ type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @Column({ type: 'text', nullable: true, transformer: encryptedTransformer })
  removedNote!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  anonymizedAt!: Date | null;

  // ---- Status (computed from reports; manual override is sticky) ----
  @Column({
    type: 'varchar',
    length: 16,
    nullable: true,
    default: PublisherStatus.INACTIVE,
  })
  status!: PublisherStatus | null;

  @Column({
    type: 'boolean',
    name: 'status_manually_overridden',
    default: false,
  })
  statusManuallyOverridden!: boolean;

  @Column({
    type: 'uuid',
    name: 'status_overridden_by_id',
    nullable: true,
  })
  statusOverriddenById!: string | null;

  @Column({
    type: 'timestamptz',
    name: 'status_overridden_at',
    nullable: true,
  })
  statusOverriddenAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  restoredAt!: Date | null;

  // ---- «Вход не нужен» (users screen, R-25) ----
  /**
   * Why this card needs no sign-in: `no_device`, `child` or `declined` —
   * a word from a list, never free text. Null when not marked.
   */
  @Column({ type: 'varchar', length: 16, nullable: true })
  loginNotNeededReason!: 'no_device' | 'child' | 'declined' | null;

  /** Until this day (the congregation's own) the mark stands; then «look again». */
  @Column({ type: 'date', nullable: true })
  loginNotNeededUntil!: string | null;

  // ---- Standard ----
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt!: Date | null;
}
