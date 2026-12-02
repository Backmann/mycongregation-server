import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  UpdateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { Congregation } from './congregation.entity';

/**
 * A Kingdom Hall (or other regular venue) of one congregation — a small
 * reference list used as a quick-pick for meeting addresses. Meetings store
 * the address as plain text (historical records keep the address as it was),
 * so renaming or moving a hall never rewrites the past.
 */
@Entity('halls')
@Index(['congregationId'])
export class Hall {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  congregationId!: string;

  @ManyToOne(() => Congregation, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'congregation_id' })
  congregation!: Congregation;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  @Column({ type: 'varchar', length: 255 })
  address!: string;

  @Column({ type: 'boolean', default: false })
  isDefault!: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;

  /** Kept for «Отменить» (undo stage 2, 3 December 2026). */
  @DeleteDateColumn({ type: 'timestamptz' })
  deletedAt!: Date | null;
}
