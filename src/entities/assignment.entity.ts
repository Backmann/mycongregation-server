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
import { Publisher } from './publisher.entity';
import { PublicTalk } from './public-talk.entity';
import { VisitingSpeaker } from './visiting-speaker.entity';
import { EventType } from '../common/enums/event-type.enum';
import { AssignmentStatus } from '../common/enums/assignment-status.enum';

@Entity('assignments')
@Index(['congregationId', 'weekStartDate', 'eventType'])
@Index(['congregationId', 'publisherId'])
@Index(['publicTalkId'])
export class Assignment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // ---- Tenant key ----
  @Column({ type: 'uuid' })
  congregationId!: string;

  @ManyToOne(() => Congregation, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'congregation_id' })
  congregation!: Congregation;

  // ---- Time / event ----
  @Column({
    type: 'date',
    comment: 'Monday of the ISO week (frontend normalizes to Monday)',
  })
  weekStartDate!: string;

  @Column({ type: 'enum', enum: EventType })
  eventType!: EventType;

  // ---- Part identity ----
  @Column({
    type: 'varchar',
    length: 64,
    comment:
      'Programmatic key, e.g. bible_reading, treasures_talk, apply_yourself_1',
  })
  partKey!: string;

  @Column({
    type: 'integer',
    default: 0,
    comment: 'Sort order within the event (1, 2, 3...)',
  })
  partOrder!: number;

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
    comment: 'Override label, e.g. "1 Тимофею 2:1-15" or "Why we should pray"',
  })
  partTitle!: string | null;

  @Column({ type: 'integer', nullable: true })
  partDurationMin!: number | null;

  // ---- Assignment ----
  @Column({ type: 'uuid', nullable: true })
  publisherId!: string | null;

  @ManyToOne(() => Publisher, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'publisher_id' })
  publisher!: Publisher | null;

  @Column({ type: 'uuid', nullable: true })
  assistantPublisherId!: string | null;

  @ManyToOne(() => Publisher, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'assistant_publisher_id' })
  assistantPublisher!: Publisher | null;

  // ---- Public talk reference (used when partKey = 'public_talk_speaker') ----
  @Column({
    type: 'uuid',
    nullable: true,
    comment: 'Reference to the global S-34 public talk catalog',
  })
  publicTalkId!: string | null;

  @ManyToOne(() => PublicTalk, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'public_talk_id' })
  publicTalk!: PublicTalk | null;

  /**
   * Специальная речь: темы нет в каталоге, она в `partTitle`, номера нет.
   * Ставится из журнала «К нам / От нас» и снимается, как только слоту
   * выбирают речь из каталога.
   */
  @Column({ type: 'boolean', default: false })
  specialTalk!: boolean;

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
    comment:
      'For invited speakers from another congregation; null if local publisher',
  })
  speakerName!: string | null;

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
    comment: 'Speaker home congregation name (for invited speakers)',
  })
  speakerCongregation!: string | null;

  /**
   * WHICH visiting speaker, when he is one we know.
   *
   * The name above says what the chairman reads out; this says whose visit it
   * is. A brother's history is counted through this link, and while the
   * programme had only text, every mirror between programme and journal
   * quietly destroyed it — see the migration for how that looked from the
   * outside.
   *
   * Null means «typed by hand and not matched to anybody», which stays a
   * legitimate state: a guest nobody expects to see again.
   */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  visitingSpeakerId!: string | null;

  @ManyToOne(() => VisitingSpeaker, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'visiting_speaker_id' })
  visitingSpeaker!: VisitingSpeaker | null;

  /**
   * The weekend public talk's own entry in the journal «К нам», which owns
   * who speaks (23 October 2026). The line shows that entry; it is no longer
   * found again by week and name each time.
   */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  talkExchangeId!: string | null;

  /**
   * The title the workbook import last wrote here. A title that differs from
   * it was changed by hand, and a second import leaves it (24 October 2026).
   */
  @Column({ type: 'text', nullable: true })
  importedTitle!: string | null;

  /**
   * A student part's lesson for the counsel, as the workbook gives it —
   * «lmd урок 2, пункт 3», «th урок 10» (23 November 2026). From the file
   * only: a new import of the workbook writes it again, even on a part that is
   * already assigned (mwb-import).
   */
  @Column({ type: 'varchar', length: 80, nullable: true })
  lesson!: string | null;

  /**
   * The part's whole text from the workbook (23 November 2026): the title
   * keeps its beginning, cut at a word; this keeps all of it. From the file
   * only, like the lesson.
   */
  @Column({ type: 'text', nullable: true })
  partText!: string | null;

  /** A student part's setting: house | informal | public (student-part.ts). */
  @Column({ type: 'varchar', length: 16, nullable: true })
  setting!: string | null;

  /**
   * On the weekend's closing prayer only (R-87, 29 December 2026): the guest
   * speaker said he stays to the end, or that he leaves. Null — nobody has
   * said. It stands only while `speakerStaysFor` names the guest who speaks
   * (common/closing-prayer.ts, guestKeyOf).
   */
  @Column({ type: 'boolean', nullable: true })
  speakerStays!: boolean | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  speakerStaysFor!: string | null;

  /**
   * On the closing prayer only (R-88): the brother chosen as the second one,
   * for when the guest leaves. Kept while one of ours speaks instead, so that
   * he comes back with the guest (assignments/second-prayer.ts).
   */
  @Column({ type: 'uuid', nullable: true })
  secondPublisherId!: string | null;

  @ManyToOne(() => Publisher, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'second_publisher_id' })
  secondPublisher!: Publisher | null;

  // ---- State ----
  @Column({
    type: 'enum',
    enum: AssignmentStatus,
    default: AssignmentStatus.DRAFT,
  })
  status!: AssignmentStatus;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({
    type: 'boolean',
    default: false,
    comment:
      'Set when a published assignment is edited (assignee/partner/speaker); cleared on notify-changes or re-publish',
  })
  changedSincePublish!: boolean;

  // ---- Standard ----
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt!: Date | null;
}
