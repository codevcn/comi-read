import { DataSource } from 'typeorm';
import { ensureRuntimeDirectories, loadAppConfig } from '../../config/app-config';
import { ALL_ENTITIES } from './entities';
import { InitialSchema1700000000001 } from './migrations/1700000000001-InitialSchema';
import { RoleHierarchyAndLibraryOwner1700000000002 } from './migrations/1700000000002-RoleHierarchyAndLibraryOwner';
import { LibraryIsShared1700000000003 } from './migrations/1700000000003-LibraryIsShared';
import { AnalyticsMetrics1700000000004 } from './migrations/1700000000004-AnalyticsMetrics';
import { LibrarySeries1700000000005 } from './migrations/1700000000005-LibrarySeries';
import { JobQueueOutcomeAndScanIndexes1700000000006 } from './migrations/1700000000006-JobQueueOutcomeAndScanIndexes';

const config = loadAppConfig();
ensureRuntimeDirectories(config);

export const AppDataSource = new DataSource({
  type: 'better-sqlite3',
  database: config.dbPath,
  entities: ALL_ENTITIES,
  migrations: [
    InitialSchema1700000000001,
    RoleHierarchyAndLibraryOwner1700000000002,
    LibraryIsShared1700000000003,
    AnalyticsMetrics1700000000004,
    LibrarySeries1700000000005,
    JobQueueOutcomeAndScanIndexes1700000000006,
  ],
  synchronize: false,
  logging: false,
});

export default AppDataSource;
