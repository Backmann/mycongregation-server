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
import { ServiceGroup } from './service-group.entity';
import { Publisher } from './publisher.entity';

/**
 * A single field-ministry meeting for one congregation and week. Mirrors the
 * tenant + weekStartDate keying used by Assignment/Duty, so entries surface
 * under the same week navigator.
 *
 * Deliberately flexible: there is no fixed recurring schedule. The service
 * overseer adds as many entries per week as needed, each with its own day,
 * time, location, optional conductor, topic and source link. No unique
 * constraint — multiple meetings may share a day/time.
 */
@Entity('field_service_meetings')
@Index(['congregationId', 'weekStartDate'])
@Index(['congregationId', 'conductorPublisherId'])
export class FieldServiceMeeting {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // ---- Tenant key ----
  @Column({ type: 'uuid' })
  congregationId!: string;

  @ManyToOne(() => Congregation, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'congregation_id' })
  congregation!: Congregation;

  // ---- When ----
  @Column({
    type: 'date',
    comment: 'Monday of the ISO week (frontend normalizes to Monday)',
  })
  weekStartDate!: string;

  @Column({
    type: 'smallint',
    comment: 'ISO day of week: 1=Mon .. 7=Sun',
  })
  dayOfWeek!: number;

  @Column({
    type: 'varchar',
    length: 5,
    comment: 'Local start time, "HH:MM" 24h',
  })
  startTime!: string;

  // ---- Where / who / what ----
  @Column({ type: 'varchar', length: 255 })
  address!: string;

  @Column({ type: 'uuid', nullable: true })
  conductorPublisherId!: string | null;

  @ManyToOne(() => Publisher, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'conductor_publisher_id' })
  conductor!: Publisher | null;

  @Column({ type: 'text', nullable: true })
  topic!: string | null;

  @Column({
    type: 'text',
    nullable: true,
    comment: 'Optional source link (e.g. jw.org)',
  })
  sourceUrl!: string | null;

  /**
   * A short word for everyone — «зал на ремонте, собираемся у входа в парк».
   * Not the theme: the theme says what the meeting is about and is folded
   * away; the notice says what is DIFFERENT this time and is drawn in amber
   * wherever the meeting is drawn (13 October 2026).
   */
  @Column({ type: 'text', nullable: true })
  notice!: string | null;

  @Column({
    type: 'boolean',
    default: false,
    comment: 'Combined field-service meeting for the whole congregation',
  })
  isGeneral!: boolean;

  /**
   * Whose meeting this is. Null means it belongs to no particular group —
   * either a general one, or one recorded before groups were known here.
   *
   * Meetings in this congregation are sometimes per group and sometimes for
   * everyone, and until now a meeting could not say which: a group could not
   * be shown its own outings, and nothing could count how often a group had
   * been visited. `onDelete: SET NULL` because disbanding a group must not
   * take its history of meetings with it.
   */
  @Column({ type: 'uuid', nullable: true })
  serviceGroupId!: string | null;

  @ManyToOne(() => ServiceGroup, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'service_group_id' })
  serviceGroup?: ServiceGroup | null;

  /**
   * The service overseer visits this group's meeting.
   *
   * A visit is a MARK ON THE MEETING, not an event of its own: he conducts the
   * meeting and preaches with the group on one occasion, and a separate record
   * would mean two dates about the same thing — which is how they drift apart.
   */
  @Column({ type: 'boolean', default: false })
  serviceOverseerVisit!: boolean;

  /** Who actually went. Filled from the appointed brother, but STORED: in two
   * years someone else holds the role and the history must still be true. */
  @Column({ type: 'uuid', nullable: true })
  serviceOverseerPublisherId!: string | null;

  /** His assistant, when one came. Part of the SAME record — a second row
   * would count two visits where there was one. */
  @Column({ type: 'uuid', nullable: true })
  serviceOverseerAssistantId!: string | null;

  /**
   * When the congregation was told. Null is a DRAFT: a month prepared by the
   * service overseer and not yet announced. A draft is read only by those who
   * may write it, is told to no conductor, and becomes a meeting like any
   * other the moment its month is published (October 2026).
   */
  @Column({ type: 'timestamptz', nullable: true })
  publishedAt!: Date | null;

  /**
   * When the meeting was called off; null for a meeting that holds. A
   * cancelled meeting stays in the schedule, crossed out with its reason —
   * nobody is left to wonder whether they missed it (13 October 2026). It is
   * sent only to an app that asks for it (`cancelled=1`): a phone with an
   * older version would draw it as an ordinary meeting, so there it is
   * simply absent, as a deleted one was.
   */
  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  /** The short word drawn under the crossed-out line. */
  @Column({ type: 'text', nullable: true })
  cancelReason!: string | null;

  /**
   * The date this announced meeting was on before its last move (16 October
   * 2026), so both days can say so: «перенесена с сб 24 окт.» on the new one
   * and «перенесена на сб 31 окт.» on the old. Moved back to that date, it
   * is cleared. Null for a meeting never moved, and for drafts — nobody knew
   * their date yet.
   */
  @Column({ type: 'date', nullable: true })
  movedFromDate!: string | null;

  // ---- Timestamps ----
  /**
   * The territory the meeting goes out to (11 November 2026), chosen by its
   * conductor from his own or his group's; set through the territory
   * section, which decides who sees it.
   */
  @Column({ type: 'uuid', nullable: true })
  territoryId!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  /** Kept for «Отменить» (30 November 2026); erased after 30 days. */
  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt!: Date | null;
}
