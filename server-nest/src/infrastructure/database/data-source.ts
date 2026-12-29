import { DataSource } from 'typeorm';
import { ensureRuntimeDirectories, loadAppConfig } from '../../config/app-config';
import { ALL_ENTITIES } from './entities';
import { InitialSchema1700000000001 } from './migrations/1700000000001-InitialSchema';

const config = loadAppConfig();
ensureRuntimeDirectories(config);

export const AppDataSource = new DataSource({
  type: 'better-sqlite3',
  database: config.dbPath,
  entities: ALL_ENTITIES,
  migrations: [InitialSchema1700000000001],
  synchronize: false,
  logging: false,
});

export default AppDataSource;
