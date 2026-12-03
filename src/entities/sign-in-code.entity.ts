import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from './user.entity';
import { Congregation } from './congregation.entity';

/**
 * A code that lets a person in on another device (3 December 2026): made on
 * a device where he is already in («Войти на другом устройстве»), or by an
 * administrator for someone with no phone and no mailbox at hand. Eight
 * characters, ten minutes (thirty when an administrator hands it over), once.
 *
 * Only a digest of the code is kept — it opens an account, like a password.
 * The row says where it was used (a platform and a kind, the same words the
 * list of sign-ins uses), so the device that showed the code can say «вход
 * выполнен: Windows · браузер».
 */
@Entity('sign_in_codes')
export class SignInCode {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_sign_in_codes',
  })
  id!: string;

  @Column({ type: 'uuid' })
  congregationId!: string;

  @ManyToOne(() => Congregation, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'congregation_id',
    foreignKeyConstraintName: 'FK_sign_in_codes_congregation',
  })
  congregation?: Congregation;

  @Index('IDX_sign_in_codes_user_id')
  @Column({ type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'FK_sign_in_codes_user',
  })
  user?: User;

  @Index('IDX_sign_in_codes_code_hash', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  codeHash!: string;

  /** An administrator who made it for this person; null — the person himself. */
  @Column({ type: 'uuid', nullable: true })
  issuedById!: string | null;

  /**
   * The sign-in (its chain, `refresh_sessions.family_id`) the code was made
   * from. When that sign-in is ended — «выйти там», a stolen token — the
   * codes it made end with it, unspent.
   */
  @Column({ type: 'uuid', nullable: true })
  issuedSessionId!: string | null;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  usedAt!: Date | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  usedPlatform!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  usedKind!: string | null;

  /**
   * The sign-in the code made (its chain, `refresh_sessions.family_id`): the
   * device that showed the code can end it at once — «Это не вы? Выйти там».
   */
  @Column({ type: 'uuid', nullable: true })
  usedSessionId!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
