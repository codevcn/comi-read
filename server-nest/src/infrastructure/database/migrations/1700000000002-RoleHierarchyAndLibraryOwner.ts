import { MigrationInterface, QueryRunner } from 'typeorm';

export class RoleHierarchyAndLibraryOwner1700000000002 implements MigrationInterface {
  name = 'RoleHierarchyAndLibraryOwner1700000000002';
  // Manage transaction explicitly so PRAGMA foreign_keys = OFF takes effect during SQLite table rebuild
  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "RoleInclusions" (
        "parentRoleId" integer NOT NULL,
        "childRoleId" integer NOT NULL,
        CHECK ("parentRoleId" <> "childRoleId"),
        PRIMARY KEY ("parentRoleId", "childRoleId"),
        FOREIGN KEY ("parentRoleId") REFERENCES "AspNetRoles" ("id") ON DELETE CASCADE,
        FOREIGN KEY ("childRoleId") REFERENCES "AspNetRoles" ("id") ON DELETE CASCADE
      )
    `);

    const cols: Array<{ name: string }> = await queryRunner.query(`PRAGMA table_info("Library")`);
    const hasOwner = cols.some((c) => c.name === 'ownerUserId');
    if (!hasOwner) {
      await queryRunner.query('PRAGMA foreign_keys = OFF');
      await queryRunner.query('BEGIN TRANSACTION');
      try {
        await queryRunner.query(`DROP TABLE IF EXISTS "Library_new"`);
        await queryRunner.query(`
          CREATE TABLE "Library_new" (
            "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
            "name" text NOT NULL,
            "ownerUserId" integer,
            "coverImageFileId" integer,
            "type" integer NOT NULL DEFAULT 0,
            "folderWatchMode" integer NOT NULL DEFAULT 1,
            "folderWatchState" text NOT NULL DEFAULT '{}',
            "includeInDashboard" boolean NOT NULL DEFAULT 1,
            "includeInRecommended" boolean NOT NULL DEFAULT 1,
            "includeInSearch" boolean NOT NULL DEFAULT 1,
            "manageCollections" boolean NOT NULL DEFAULT 1,
            "manageReadingLists" boolean NOT NULL DEFAULT 1,
            "allowScrobbling" boolean NOT NULL DEFAULT 1,
            "allowMetadataMatching" boolean NOT NULL DEFAULT 1,
            "enableMetadata" boolean NOT NULL DEFAULT 1,
            "removePrefixForSortName" boolean NOT NULL DEFAULT 0,
            "inheritWebLinksFromFirstChapter" boolean NOT NULL DEFAULT 0,
            "defaultLanguage" text NOT NULL DEFAULT '',
            "metadataProvider" integer NOT NULL DEFAULT 0,
            "created" text NOT NULL DEFAULT CURRENT_TIMESTAMP,
            "lastModified" text NOT NULL DEFAULT CURRENT_TIMESTAMP,
            "createdUtc" text NOT NULL DEFAULT CURRENT_TIMESTAMP,
            "lastModifiedUtc" text NOT NULL DEFAULT CURRENT_TIMESTAMP,
            "lastScanned" text NOT NULL DEFAULT '0001-01-01T00:00:00.000Z',
            "scanInfo" text NOT NULL DEFAULT '{}',
            FOREIGN KEY ("coverImageFileId") REFERENCES "ImageFile" ("id") ON DELETE SET NULL,
            FOREIGN KEY ("ownerUserId") REFERENCES "AspNetUsers" ("id") ON DELETE SET NULL
          )
        `);
        await queryRunner.query(`
          INSERT INTO "Library_new" (
            "id", "name", "ownerUserId", "coverImageFileId", "type", "folderWatchMode",
            "folderWatchState", "includeInDashboard", "includeInRecommended", "includeInSearch",
            "manageCollections", "manageReadingLists", "allowScrobbling", "allowMetadataMatching",
            "enableMetadata", "removePrefixForSortName", "inheritWebLinksFromFirstChapter",
            "defaultLanguage", "metadataProvider", "created", "lastModified", "createdUtc",
            "lastModifiedUtc", "lastScanned", "scanInfo"
          )
          SELECT
            "id", "name", NULL, "coverImageFileId", "type", "folderWatchMode",
            "folderWatchState", "includeInDashboard", "includeInRecommended", "includeInSearch",
            "manageCollections", "manageReadingLists", "allowScrobbling", "allowMetadataMatching",
            "enableMetadata", "removePrefixForSortName", "inheritWebLinksFromFirstChapter",
            "defaultLanguage", "metadataProvider", "created", "lastModified", "createdUtc",
            "lastModifiedUtc", "lastScanned", "scanInfo"
          FROM "Library"
        `);
        await queryRunner.query(`DROP TABLE "Library"`);
        await queryRunner.query(`ALTER TABLE "Library_new" RENAME TO "Library"`);
        await queryRunner.query('COMMIT');
      } catch (err) {
        await queryRunner.query('ROLLBACK');
        throw err;
      } finally {
        await queryRunner.query('PRAGMA foreign_keys = ON');
      }
    }

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IX_Library_System_Name"
      ON "Library" (lower("name")) WHERE "ownerUserId" IS NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IX_Library_Owner_Name"
      ON "Library" ("ownerUserId", lower("name")) WHERE "ownerUserId" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_Library_Owner_Name"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IX_Library_System_Name"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "RoleInclusions"`);
  }
}
