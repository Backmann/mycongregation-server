import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/**
 * «Сделано» from one person on a task that each must mark for himself
 * (R-12, 3 December 2026).
 *
 * Per PERSON, not per recipient: «group 3» is two brothers, and each of them
 * marks his own part. A person who is no longer among the recipients keeps
 * his mark — it is history — but it no longer counts: the progress is always
 * «of those it is for now».
 *
 * A task where one is enough records its single mark here too, so the body
 * sees who did it, and the brother who did it may take it back.
 */
@Entity('elder_task_marks')
export class ElderTaskMark {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_elder_task_marks',
  })
  taskId!: string;

  /** Found from the card's side too — a merge, a delete. */
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_elder_task_marks',
  })
  @Index('IDX_elder_task_marks_publisher')
  publisherId!: string;

  /** The account that pressed it — the person himself. */
  @Column({ type: 'uuid', nullable: true })
  byUserId!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  doneAt!: Date;
}
