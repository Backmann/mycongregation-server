import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/**
 * «Сделано» for one RECIPIENT of a task (R-12, 3 December 2026).
 *
 * Per recipient, not per person — the decision's own words: «Группа 1
 * отмечает за себя, группа 2 — за себя… закроется, когда отметят все
 * четыре». Group 1 is two brothers; either of them marks it for the group.
 * A brother named by himself is his own recipient; the committee is one.
 *
 * The recipient is named by its key: «p:<card>», «r:<responsibility>»,
 * «g:<group>», «service_committee», «body_of_elders». A recipient taken off
 * the task leaves its mark behind as history, and it no longer counts.
 *
 * Where one is enough, the first mark closes the task, and is kept so the
 * body sees who did it and he may take it back.
 */
@Entity('elder_task_marks')
export class ElderTaskMark {
  @PrimaryColumn({
    type: 'uuid',
    primaryKeyConstraintName: 'PK_elder_task_marks',
  })
  taskId!: string;

  @PrimaryColumn({
    type: 'varchar',
    length: 80,
    primaryKeyConstraintName: 'PK_elder_task_marks',
  })
  recipientKey!: string;

  /** Who marked it: his card. Null if the card was deleted for good. */
  @Column({ type: 'uuid', nullable: true })
  @Index('IDX_elder_task_marks_publisher')
  publisherId!: string | null;

  /** The account that pressed it. */
  @Column({ type: 'uuid', nullable: true })
  byUserId!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  doneAt!: Date;
}
