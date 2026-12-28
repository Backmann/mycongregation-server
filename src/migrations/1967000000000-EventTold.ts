import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What people were last told about each event, and since when a change waits
 * to be told (28 December 2026). The events still ahead were announced as
 * they were saved until now, so they are recorded as told the way they
 * stand; without it the first change of any of them would be announced as a
 * new event.
 *
 * @old-server-safe: only fills in columns this migration adds; the server
 * before this one neither reads nor writes them.
 */
export class EventTold1967000000000 implements MigrationInterface {
  name = 'EventTold1967000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "special_events" ADD COLUMN IF NOT EXISTS "told" JSONB`,
    );
    await queryRunner.query(
      `ALTER TABLE "special_events" ADD COLUMN IF NOT EXISTS "tell_changed_at" TIMESTAMPTZ`,
    );
    await queryRunner.query(
      `ALTER TABLE "special_events" ADD COLUMN IF NOT EXISTS "tell_asked" BOOLEAN NOT NULL DEFAULT false`,
    );
    // The shape of ToldEvent (special-events/event-told.ts).
    await queryRunner.query(`
      UPDATE "special_events" SET "told" = jsonb_build_object(
        'on', "deleted_at" IS NULL,
        'title', "title",
        'type', NULLIF("type", 'other'),
        'date', to_char("date", 'YYYY-MM-DD'),
        'endDate', to_char("end_date", 'YYYY-MM-DD'),
        'time', "time",
        'timeEnd', "time_end",
        'address', "address",
        'elsewhere', "elsewhere",
        'replacesMeeting', "replaces_meeting",
        'coMidweekDow', "co_midweek_dow",
        'meetingMode', "meeting_mode",
        'meetingNote', "meeting_note",
        'meetingTime', "meeting_time",
        'meetingAddress', "meeting_address",
        'noteMark', md5(COALESCE("note", '')),
        'programmeMark', md5(COALESCE("program_url", ''))
      )
      WHERE COALESCE("end_date", "date") >= CURRENT_DATE - 1
        AND "type" IS DISTINCT FROM 'special_meeting'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "special_events" DROP COLUMN IF EXISTS "tell_asked"`,
    );
    await queryRunner.query(
      `ALTER TABLE "special_events" DROP COLUMN IF EXISTS "tell_changed_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "special_events" DROP COLUMN IF EXISTS "told"`,
    );
  }
}
