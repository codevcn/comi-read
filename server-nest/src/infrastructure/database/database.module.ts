import { Global, Inject, Injectable, Logger, Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { APP_CONFIG, AppConfig, ensureRuntimeDirectories } from '../../config/app-config';
import { ALL_ENTITIES } from './entities';
import { InitialSchema1700000000001 } from './migrations/1700000000001-InitialSchema';
import { RoleHierarchyAndLibraryOwner1700000000002 } from './migrations/1700000000002-RoleHierarchyAndLibraryOwner';
import { LibraryIsShared1700000000003 } from './migrations/1700000000003-LibraryIsShared';
import { AnalyticsMetrics1700000000004 } from './migrations/1700000000004-AnalyticsMetrics';
import { LibrarySeries1700000000005 } from './migrations/1700000000005-LibrarySeries';
import { JobQueueOutcomeAndScanIndexes1700000000006 } from './migrations/1700000000006-JobQueueOutcomeAndScanIndexes';
import { SeedService } from './seed.service';

@Injectable()
class SqlitePragmaInitializer implements OnModuleInit {
  private readonly logger = new Logger(SqlitePragmaInitializer.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    await this.dataSource.query('PRAGMA foreign_keys = ON');
    await this.dataSource.query('PRAGMA busy_timeout = 5000');
    const isMemory = this.dataSource.options.database === ':memory:';
    if (!isMemory) {
      const modeRes = await this.dataSource.query('PRAGMA journal_mode = WAL');
      const mode = Array.isArray(modeRes) && modeRes[0] ? modeRes[0].journal_mode : 'unknown';
      await this.dataSource.query('PRAGMA synchronous = NORMAL');
      this.logger.log(`SQLite initialized (journal_mode=${mode}, foreign_keys=ON)`);
    } else {
      this.logger.log('SQLite initialized (in-memory, foreign_keys=ON)');
    }
  }
}

@Global()
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        if (config.dbPath !== ':memory:') {
          ensureRuntimeDirectories(config);
        }
        return {
          type: 'better-sqlite3' as const,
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
          migrationsRun: true,
          migrationsTransactionMode: 'each' as const,
          synchronize: false,
          logging: false,
          prepareDatabase: (db: any) => {
            db.function('comi_lower', { deterministic: true }, (value: string) => value.toLowerCase());
            db.pragma('foreign_keys = ON');
            db.pragma('busy_timeout = 5000');
            if (config.dbPath !== ':memory:') {
              db.pragma('journal_mode = WAL');
              db.pragma('synchronous = NORMAL');
            }
          },
        };
      },
    }),
    TypeOrmModule.forFeature(ALL_ENTITIES),
  ],
  providers: [SqlitePragmaInitializer, SeedService],
  exports: [TypeOrmModule, SeedService],
})
export class DatabaseModule {}
