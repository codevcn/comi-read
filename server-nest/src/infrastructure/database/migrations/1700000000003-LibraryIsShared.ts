import { MigrationInterface, QueryRunner } from 'typeorm';

export class LibraryIsShared1700000000003 implements MigrationInterface {
  name = 'LibraryIsShared1700000000003';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const cols: Array<{ name: string }> = await queryRunner.query(`PRAGMA table_info("Library")`);
    if (!cols.some((c) => c.name === 'isShared')) {
      await queryRunner.query(`ALTER TABLE "Library" ADD COLUMN "isShared" boolean NOT NULL DEFAULT 0`);
    }
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IX_Library_Shared"
      ON "Library" ("isShared") WHERE "ownerUserId" IS NULL AND "isShared" = 1
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_Library_Shared"`);
  }
}
