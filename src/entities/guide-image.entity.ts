import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * One picture of the cleaning instructions (cleaning R-10, 5 December 2026).
 *
 * The job cards are the organisation's material: they no longer live in the
 * public app repository, but here, once for the whole platform — the set is
 * one for Central Europe, no congregation cuts its own. Shown only through a
 * signed address handed to a signed-in person (guide-images.service.ts).
 */
@Entity('guide_images')
export class GuideImage {
  /** `wc-weekly-2`, `floors-tools`, `tech-7`: see GUIDE_IMAGE_NAME. */
  @PrimaryColumn({ type: 'varchar', length: 64 })
  name!: string;

  @Column({ type: 'bytea' })
  content!: Buffer;

  @Column({ type: 'varchar', length: 32 })
  contentType!: string;

  @Column({ type: 'char', length: 64 })
  sha256!: string;

  @Column({ type: 'int' })
  bytes!: number;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt!: Date;
}
