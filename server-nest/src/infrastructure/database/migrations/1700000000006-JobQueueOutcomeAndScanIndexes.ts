import { MigrationInterface, QueryRunner } from 'typeorm';

export class JobQueueOutcomeAndScanIndexes1700000000006 implements MigrationInterface {
  name = 'JobQueueOutcomeAndScanIndexes1700000000006';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const cols: Array<{ name: string }> = await queryRunner.query(`PRAGMA table_info("JobQueueItem")`);
    const existing = new Set(cols.map((c) => c.name));

    const additions: Array<[string, string]> = [
      ['outcome', 'text'],
      ['resultJson', 'text'],
      ['pendingPayloadJson', 'text'],
      ['workerId', 'text'],
      ['heartbeatAtUtc', 'text'],
    ];
    for (const [colName, colDef] of additions) {
      if (!existing.has(colName)) {
        await queryRunner.query(`ALTER TABLE "JobQueueItem" ADD COLUMN "${colName}" ${colDef}`);
      }
    }

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_JobQueueItem_Queue_Status_RunAtUtc"
      ON "JobQueueItem" ("queue", "status", "runAtUtc")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_Volume_SeriesId_Name"
      ON "Volume" ("seriesId", "name")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_Chapter_VolumeId_Range"
      ON "Chapter" ("volumeId", "range")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_MangaFile_ChapterId"
      ON "MangaFile" ("chapterId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_MangaFile_ChapterId"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_Chapter_VolumeId_Range"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_Volume_SeriesId_Name"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_JobQueueItem_Queue_Status_RunAtUtc"`);
  }
}
