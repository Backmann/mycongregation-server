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
import type { ToldEvent } from '../special-events/event-told';

/**
 * Congregation-wide special events shown in the upcoming-events feed:
 * circuit assemblies, regional conventions, the Memorial, circuit overseer
 * and branch representative visits, etc. `type` is a free key (extensible
 * without a migration); `title` is the display name. `date` is the start;
 * `endDate` is set for multi-day events (e.g. conventions, week-long visits).
 */
export const MEETING_MODES = ['usual', 'changed', 'none'] as const;
export type MeetingMode = (typeof MEETING_MODES)[number];

@Entity('special_events')
export class SpecialEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  @Index()
  congregationId!: string;

  @ManyToOne(() => Congregation, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'congregation_id' })
  congregation!: Congregation;

  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  type!: string | null;

  @Column({ type: 'date' })
  @Index()
  date!: string;

  @Column({ type: 'date', nullable: true })
  endDate!: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  time!: string | null;

  /** Optional end time — the event runs "time – timeEnd". */
  @Column({ type: 'varchar', length: 5, nullable: true, name: 'time_end' })
  timeEnd!: string | null;

  @Column({ type: 'text', nullable: true })
  address!: string | null;

  /**
   * Held somewhere other than the hall, the address perhaps not known yet
   * (the Memorial, 27 November 2026). With no address the app says «место
   * уточняется» instead of the hall's address. False: in the hall unless an
   * address says otherwise.
   */
  @Column({ type: 'boolean', default: false })
  elsewhere!: boolean;

  @Column({ type: 'text', nullable: true })
  mapUrl!: string | null;

  @Column({ type: 'text', nullable: true })
  programUrl!: string | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  // ---- Circuit overseer visit only: name snapshot for the banner ----
  @Column({ type: 'varchar', length: 100, nullable: true })
  coFirstName!: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  coLastName!: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  coWifeName!: string | null;

  /**
   * Circuit-overseer visit only: his wife comes on this visit. Her outings,
   * «together with his wife» and everything else of hers in the week exist
   * only when this is true; her name alone says nothing (18 November 2026).
   */
  @Column({ type: 'boolean', default: false, name: 'co_wife_comes' })
  coWifeComes!: boolean;

  /** Circuit-overseer visit only: 'overseer' (regular) or 'substitute'. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  coRole!: string | null;

  /** Circuit-overseer visit only: where the overseer stays (for the PDF). */
  @Column({ type: 'text', nullable: true })
  coAccommodationAddress!: string | null;

  /** Circuit-overseer visit only: the publisher hosting the couple, if any. */
  @Column({ type: 'uuid', nullable: true })
  coAccommodationPublisherId!: string | null;

  /**
   * Circuit-overseer visit only: ISO weekday (1=Mon..7=Sun) the midweek
   * meeting is held on during the visit, which often differs from the normal
   * schedule (commonly Tuesday). Null falls back to Tuesday in the UI.
   */
  @Column({ type: 'smallint', nullable: true })
  coMidweekDow!: number | null;

  /**
   * Undo plan for the circuit-overseer program template (set only on
   * `circuit_overseer_visit` events). Deleting the event replays this to
   * restore the meeting; null means no template is currently applied.
   */
  @Column({ type: 'jsonb', nullable: true })
  coRevertData!: unknown[] | null;

  @Column({ type: 'boolean', default: false })
  replacesMeeting!: boolean;

  /**
   * A campaign only: auxiliary pioneers may take 15 hours in the months it
   * touches (29 October 2026).
   */
  @Column({ type: 'boolean', name: 'aux_reduced_hours', default: false })
  auxReducedHours!: boolean;

  /**
   * Как идёт встреча собрания в день события: как обычно, с изменениями или
   * её нет. `replacesMeeting` держится равным «none» — его читают правила
   * недели. Только у визита представителя филиала и «Другого».
   */
  @Column({ type: 'varchar', length: 10, default: 'usual' })
  meetingMode!: MeetingMode;

  // ---- A special meeting only (special-events R-12, 10 December 2026) ----

  /** The visit this special meeting belongs to. */
  @Column({ type: 'uuid', name: 'parent_event_id', nullable: true })
  parentEventId!: string | null;

  /**
   * 'midweek' / 'weekend': it stands in for that meeting of its week; null:
   * an extra meeting, the week's own meetings as usual.
   */
  @Column({
    type: 'varchar',
    length: 10,
    name: 'replaces_kind',
    nullable: true,
  })
  replacesKind!: 'midweek' | 'weekend' | null;

  /** The language the talk is interpreted into, as written; null — none. */
  @Column({ type: 'varchar', length: 40, name: 'translate_to', nullable: true })
  translateTo!: string | null;

  /** The congregations invited, as written. */
  @Column({ type: 'jsonb', nullable: true })
  invitedCongregations!: string[] | null;

  /** The week's after-meeting group cleans after it. */
  @Column({ type: 'boolean', name: 'cleaning_after', default: true })
  cleaningAfter!: boolean;

  /** «С изменениями»: что меняется, словами. */
  @Column({ type: 'text', nullable: true })
  meetingNote!: string | null;

  /** «С изменениями»: начало встречи в этот день, HH:mm. */
  @Column({ type: 'varchar', length: 5, nullable: true })
  meetingTime!: string | null;

  /** «С изменениями»: где проходит встреча в этот день. */
  @Column({ type: 'text', nullable: true })
  meetingAddress!: string | null;

  // ---- Memorial ---------------------------------------------------------
  // One theme and one moment of publication belong to the EVENING, not to a
  // line of its programme. Kept here beside the circuit-visit fields above,
  // which are event-specific in exactly the same way.

  /** The theme of the talk, as the yearly letter gives it. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  memorialTheme!: string | null;

  /** Where the theme is published, for whoever wants to read it. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  memorialThemeUrl!: string | null;

  /**
   * Null while the programme is still being filled in.
   *
   * A Memorial is prepared over months. Nobody should be told he is saying a
   * prayer while half the sheet is empty, so notifications wait for this.
   */
  @Column({ type: 'timestamptz', nullable: true })
  memorialPublishedAt!: Date | null;

  /**
   * A circuit overseer's visit: null while its week is a draft — nobody sees
   * it on Home, in the calendar or in a notification (18 November 2026).
   */
  @Column({ type: 'timestamptz', nullable: true, name: 'co_published_at' })
  coPublishedAt!: Date | null;

  /** When the visit's people were last told what is theirs. */
  @Column({ type: 'timestamptz', nullable: true, name: 'co_noticed_at' })
  coNoticedAt!: Date | null;

  /**
   * A general cleaning done (cleaning R-12, 5 December 2026): when, by whom,
   * and what ran out — the coordinator's shopping list for the next one.
   * Only for the type general_cleaning.
   */
  @Column({ type: 'timestamptz', nullable: true })
  cleaningDoneAt!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  cleaningDoneByUserId!: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  cleaningShortage!: string | null;

  /**
   * What people were last told about it, and since when a change waits to be
   * told (28 December 2026, special-events/event-told.ts). Never read with
   * the event and never written by its save (`select`, `update`: false): a
   * save turns an unread nullable column into null in the object, and the
   * next save of the same object would wipe it out.
   */
  @Column({ type: 'jsonb', nullable: true, select: false, update: false })
  told!: ToldEvent | null;

  @Column({
    type: 'timestamptz',
    nullable: true,
    select: false,
    update: false,
  })
  tellChangedAt!: Date | null;

  /** The keeper asked to tell a new name, note or programme link as well. */
  @Column({ type: 'boolean', default: false, select: false, update: false })
  tellAsked!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt!: Date | null;
}
