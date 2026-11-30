import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Auxiliary pioneer periods and field service meetings are kept when deleted
 * (30 November 2026), so that «Отменить» can bring back the very row — its
 * id, note, territory — and not a copy. Until then both were erased at once.
 * Only an empty column: no old row changes. The nightly retention erases a
 * deleted row after 30 days, as for every other soft-deleted kind.
 */
export class SoftDeleteAuxAndFieldService1948000000000 implements MigrationInterface {
  name = 'SoftDeleteAuxAndFieldService1948000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "auxiliary_pioneers" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "field_service_meetings" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Rows deleted while the column lived are gone for good with it.
    await queryRunner.query(
      `DELETE FROM "auxiliary_pioneers" WHERE "deleted_at" IS NOT NULL`,
    );
    await queryRunner.query(
      `DELETE FROM "field_service_meetings" WHERE "deleted_at" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "auxiliary_pioneers" DROP COLUMN IF EXISTS "deleted_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "field_service_meetings" DROP COLUMN IF EXISTS "deleted_at"`,
    );
  }
}
