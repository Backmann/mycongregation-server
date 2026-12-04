import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Whom a task is for, beyond the brothers named on it (R-12, 3 December 2026).
 *
 * A task may go to several kinds of recipient at once: brothers by name (they
 * stay where they always were, `elder_task_assignees`), a responsibility, a
 * service group, the service committee, the body of elders. None of the last
 * four carries names. They are resolved into people each time they are read,
 * from the assignments of the day — the rule the committee already followed:
 * a task belongs to whoever holds the office now, not to whoever held it when
 * the task was written.
 *
 * A task written before this table — and every task the app raises itself —
 * has no rows here and reads exactly as before, from `assignee_kind` and the
 * named brothers. So nothing old was moved, and none of the fourteen places
 * that write a task had to learn about this.
 *
 * No keys to the task or the group as relations: the rows are read in one
 * query for a whole page, and the database holds the keys (migration 1956).
 */
export type TaskRecipientKind =
  | 'responsibility'
  | 'service_group'
  | 'service_committee'
  | 'body_of_elders';

@Entity('elder_task_recipients')
@Index('IDX_elder_task_recipients_task', ['taskId'])
export class ElderTaskRecipient {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_elder_task_recipients',
  })
  id!: string;

  @Column({ type: 'uuid' })
  taskId!: string;

  @Column({ type: 'varchar', length: 20 })
  kind!: TaskRecipientKind;

  /** For «responsibility»: which one (ResponsibilityType). */
  @Column({ type: 'varchar', length: 64, nullable: true })
  responsibilityType!: string | null;

  /** For «service_group»: its overseer and assistant. */
  @Column({ type: 'uuid', nullable: true })
  serviceGroupId!: string | null;

  /** The order they were chosen in, which is the order they are shown in. */
  @Column({ type: 'smallint', default: 0 })
  position!: number;
}
