import { MigrationInterface, QueryRunner } from 'typeorm';

export class LibrarySeries1700000000005 implements MigrationInterface {
  name = 'LibrarySeries1700000000005';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "LibrarySeries" (
        "libraryId" integer NOT NULL,
        "seriesId" integer NOT NULL,
        "addedByUserId" integer,
        "addedUtc" text NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY ("libraryId", "seriesId"),
        FOREIGN KEY ("libraryId") REFERENCES "Library" ("id") ON DELETE CASCADE,
        FOREIGN KEY ("seriesId") REFERENCES "Series" ("id") ON DELETE CASCADE,
        FOREIGN KEY ("addedByUserId") REFERENCES "AspNetUsers" ("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_LibrarySeries_SeriesId"
      ON "LibrarySeries" ("seriesId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_LibrarySeries_LibraryId_AddedUtc"
      ON "LibrarySeries" ("libraryId", "addedUtc")
    `);
    await queryRunner.query(`
      INSERT OR IGNORE INTO "LibrarySeries" ("libraryId", "seriesId", "addedByUserId", "addedUtc")
      SELECT "libraryId", "id", NULL, COALESCE(NULLIF("createdUtc", ''), CURRENT_TIMESTAMP)
      FROM "Series"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_LibrarySeries_LibraryId_AddedUtc"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_LibrarySeries_SeriesId"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "LibrarySeries"`);
  }
}
