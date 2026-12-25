import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «Не показывать дом на карте участков» (R-75, 25 December 2026): a person's
 * own wish, off for everybody at first.
 */
export class HomeOffMap1965000000000 implements MigrationInterface {
  name = 'HomeOffMap1965000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "publishers" ADD COLUMN IF NOT EXISTS "home_off_map" BOOLEAN NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "publishers" DROP COLUMN IF EXISTS "home_off_map"`,
    );
  }
}
