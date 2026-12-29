import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * How often the device that ran the meeting lost the server, and for how many
 * seconds in all (R-84, 29 December 2026). Two nullable columns; the server
 * before this one neither reads nor writes them.
 */
export class ConductRunLink1968000000000 implements MigrationInterface {
  name = 'ConductRunLink1968000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "conduct_runs" ADD COLUMN IF NOT EXISTS "link_drops" INTEGER`,
    );
    await queryRunner.query(
      `ALTER TABLE "conduct_runs" ADD COLUMN IF NOT EXISTS "link_drop_sec" INTEGER`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "conduct_runs" DROP COLUMN IF EXISTS "link_drop_sec"`,
    );
    await queryRunner.query(
      `ALTER TABLE "conduct_runs" DROP COLUMN IF EXISTS "link_drops"`,
    );
  }
}
