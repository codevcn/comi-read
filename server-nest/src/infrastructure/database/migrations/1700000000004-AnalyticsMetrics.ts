import { MigrationInterface, QueryRunner } from 'typeorm';

export class AnalyticsMetrics1700000000004 implements MigrationInterface {
  name = 'AnalyticsMetrics1700000000004';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "SeriesDailyMetric" (
        "dayUtc" text NOT NULL,
        "seriesId" integer NOT NULL,
        "libraryId" integer NOT NULL,
        "views" integer NOT NULL DEFAULT 0,
        "pagesRead" integer NOT NULL DEFAULT 0,
        "completedReads" integer NOT NULL DEFAULT 0,
        "wantToReadAdds" integer NOT NULL DEFAULT 0,
        "wantToReadRemoves" integer NOT NULL DEFAULT 0,
        "ratingCount" integer NOT NULL DEFAULT 0,
        "ratingSum" real NOT NULL DEFAULT 0,
        "searchClicks" integer NOT NULL DEFAULT 0,
        PRIMARY KEY ("dayUtc", "seriesId"),
        FOREIGN KEY ("seriesId") REFERENCES "Series" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_SeriesDailyMetric_DayUtc_LibraryId"
      ON "SeriesDailyMetric" ("dayUtc", "libraryId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_SeriesDailyMetric_SeriesId_DayUtc"
      ON "SeriesDailyMetric" ("seriesId", "dayUtc")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "SeriesMetricTotals" (
        "seriesId" integer NOT NULL PRIMARY KEY,
        "libraryId" integer NOT NULL,
        "totalViews" integer NOT NULL DEFAULT 0,
        "totalPagesRead" integer NOT NULL DEFAULT 0,
        "totalCompletedReads" integer NOT NULL DEFAULT 0,
        "wantToReadCount" integer NOT NULL DEFAULT 0,
        "ratingCount" integer NOT NULL DEFAULT 0,
        "ratingSum" real NOT NULL DEFAULT 0,
        "searchClicks" integer NOT NULL DEFAULT 0,
        "updatedUtc" text NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY ("seriesId") REFERENCES "Series" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_SeriesMetricTotals_LibraryId_Views"
      ON "SeriesMetricTotals" ("libraryId", "totalViews")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_SeriesMetricTotals_LibraryId_WantToRead"
      ON "SeriesMetricTotals" ("libraryId", "wantToReadCount")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "SeriesReaderDay" (
        "dayUtc" text NOT NULL,
        "seriesId" integer NOT NULL,
        "appUserId" integer NOT NULL,
        "libraryId" integer NOT NULL,
        PRIMARY KEY ("dayUtc", "seriesId", "appUserId"),
        FOREIGN KEY ("seriesId") REFERENCES "Series" ("id") ON DELETE CASCADE,
        FOREIGN KEY ("appUserId") REFERENCES "AspNetUsers" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_SeriesReaderDay_DayUtc_LibraryId"
      ON "SeriesReaderDay" ("dayUtc", "libraryId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_SeriesReaderDay_SeriesId_DayUtc"
      ON "SeriesReaderDay" ("seriesId", "dayUtc")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "SearchTermDailyMetric" (
        "dayUtc" text NOT NULL,
        "normalizedQuery" text NOT NULL,
        "displayQuery" text NOT NULL,
        "searchCount" integer NOT NULL DEFAULT 0,
        "zeroResultCount" integer NOT NULL DEFAULT 0,
        "lastSearchedUtc" text NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY ("dayUtc", "normalizedQuery")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_SearchTermDailyMetric_DayUtc_Count"
      ON "SearchTermDailyMetric" ("dayUtc", "searchCount")
    `);

    const wtrCols: Array<{ name: string }> = await queryRunner.query(`PRAGMA table_info("AppUserWantToRead")`);
    if (!wtrCols.some((c) => c.name === 'createdUtc')) {
      // SQLite forbids non-constant default (CURRENT_TIMESTAMP) in ALTER TABLE ADD COLUMN
      await queryRunner.query(`ALTER TABLE "AppUserWantToRead" ADD COLUMN "createdUtc" text NOT NULL DEFAULT ''`);
      await queryRunner.query(`UPDATE "AppUserWantToRead" SET "createdUtc" = CURRENT_TIMESTAMP WHERE "createdUtc" = ''`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "SearchTermDailyMetric"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "SeriesReaderDay"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "SeriesMetricTotals"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "SeriesDailyMetric"`);
  }
}
