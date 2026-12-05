import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The pictures of the cleaning instructions, once for the platform (cleaning
 * R-10, 5 December 2026). A new table; nothing old is touched.
 */
export class GuideImages1959000000000 implements MigrationInterface {
  name = 'GuideImages1959000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "guide_images" (
        "name" VARCHAR(64) PRIMARY KEY,
        "content" BYTEA NOT NULL,
        "content_type" VARCHAR(32) NOT NULL,
        "sha256" CHAR(64) NOT NULL,
        "bytes" INT NOT NULL,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "guide_images"`);
  }
}
