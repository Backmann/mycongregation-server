import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Codes for signing in on another device (3 December 2026). A new table;
 * nothing old is read or changed.
 */
export class SignInCodes1955000000000 implements MigrationInterface {
  name = 'SignInCodes1955000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "sign_in_codes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "congregation_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "code_hash" character varying(64) NOT NULL,
        "issued_by_id" uuid,
        "issued_session_id" uuid,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "used_at" TIMESTAMP WITH TIME ZONE,
        "used_platform" character varying(20),
        "used_kind" character varying(20),
        "used_session_id" uuid,
        "cancelled_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_sign_in_codes" PRIMARY KEY ("id"),
        CONSTRAINT "FK_sign_in_codes_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_sign_in_codes_congregation" FOREIGN KEY ("congregation_id") REFERENCES "congregations"("id") ON DELETE CASCADE
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_sign_in_codes_code_hash" ON "sign_in_codes" ("code_hash")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_sign_in_codes_user_id" ON "sign_in_codes" ("user_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "sign_in_codes"`);
  }
}
