import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export interface OidcDiskSettings {
  authority: string;
  clientId: string;
  secret: string;
  customScopes: string[];
}

export interface AppConfig {
  nodeEnv: string;
  isDevelopment: boolean;
  port: number;
  ipAddresses: string;
  baseUrl: string;
  configDir: string;
  dbPath: string;
  coversDir: string;
  bookmarksDir: string;
  cacheDir: string;
  backupsDir: string;
  tempDir: string;
  logsDir: string;
  themesDir: string;
  fontsDir: string;
  wwwrootDir: string;
  jwtSecret: string;
  jwtAccessTtl: string;
  jwtRefreshDays: number;
  allowIFraming: boolean;
  cacheSizeMb: number;
  loggingLevel: string;
  redisUrl?: string;
  oidc: OidcDiskSettings;
  version: string;
  bootId: string;
  allowOutboundTelemetryDefault: boolean;
  knownProxies: string[];
  enableSwagger: boolean;
  publicUrl?: string;
  librariesRoot: string;
  ingestStagingDir: string;
  ingestApiKey?: string;
  ingestMinFreeBytes: number;
  ingestMaxChunkBytes: number;
  ingestMaxFileBytes: number;
  queueWorkersEnabled: boolean;
}

const DEFAULT_VERSION = '0.9.2.2';
const BOOT_ID = crypto.randomUUID();

function normalizeBaseUrl(raw?: string): string {
  if (!raw || raw.trim() === '' || raw.trim() === '/') return '/';
  let url = raw.trim();
  if (!url.startsWith('/')) url = `/${url}`;
  if (!url.endsWith('/')) url = `${url}/`;
  return url;
}

function loadOrCreateJwtSecret(configDir: string, envSecret?: string): string {
  if (envSecret && envSecret.trim().length >= 32) {
    return envSecret.trim();
  }
  const secretFile = path.join(configDir, '.jwt-secret');
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    fs.mkdirSync(configDir, { recursive: true });
    const generated = crypto.randomBytes(64).toString('base64url');
    fs.writeFileSync(secretFile, generated, { mode: 0o600, encoding: 'utf8' });
    return generated;
  } catch {
    // Ephemeral fallback only if filesystem is read-only (e.g., restricted tests)
    return crypto.randomBytes(64).toString('base64url');
  }
}

export function loadAppConfig(overrides?: Partial<AppConfig>): AppConfig {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const isDevelopment = nodeEnv !== 'production';
  const configDir = path.resolve(
    overrides?.configDir ?? process.env.COMI_CONFIG_DIR ?? path.join(process.cwd(), 'config'),
  );

  // Ensure persistent runtime directories exist
  const coversDir = path.join(configDir, 'covers');
  const bookmarksDir = path.join(configDir, 'bookmarks');
  const cacheDir = path.join(configDir, 'cache');
  const backupsDir = path.join(configDir, 'backups');
  const tempDir = path.join(configDir, 'temp');
  const logsDir = path.join(configDir, 'logs');
  const themesDir = path.join(configDir, 'themes');
  const fontsDir = path.join(configDir, 'fonts');

  // Optional appsettings.json compatibility inside configDir
  let diskJson: Record<string, any> = {};
  const appSettingsPath = path.join(configDir, 'appsettings.json');
  if (fs.existsSync(appSettingsPath)) {
    try {
      diskJson = JSON.parse(fs.readFileSync(appSettingsPath, 'utf8'));
    } catch {
      diskJson = {};
    }
  }

  const jwtSecret =
    overrides?.jwtSecret ??
    loadOrCreateJwtSecret(configDir, process.env.JWT_SECRET || diskJson.TokenKey);

  const defaultWwwroot = path.resolve(
    process.env.COMI_WWWROOT_DIR ?? path.join(process.cwd(), '..', 'UI', 'Web', 'dist', 'browser'),
  );

  const parsedPort = Number(process.env.PORT ?? diskJson.Port ?? 5000);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 5000;

  const baseUrl = normalizeBaseUrl(overrides?.baseUrl ?? process.env.BASE_URL ?? diskJson.BaseUrl);

  const oidcJson = diskJson.OpenIdConnectSettings ?? {};
  const oidc: OidcDiskSettings = {
    authority: process.env.OIDC_AUTHORITY ?? oidcJson.Authority ?? '',
    clientId: process.env.OIDC_CLIENT_ID ?? oidcJson.ClientId ?? '',
    secret: process.env.OIDC_SECRET ?? oidcJson.Secret ?? '',
    customScopes: Array.isArray(oidcJson.CustomScopes)
      ? oidcJson.CustomScopes.filter((s: unknown) => typeof s === 'string')
      : [],
  };

  return {
    nodeEnv,
    isDevelopment,
    port,
    ipAddresses: process.env.IP_ADDRESSES ?? diskJson.IpAddresses ?? '',
    baseUrl,
    configDir,
    dbPath: overrides?.dbPath ?? process.env.COMI_DB_PATH ?? path.join(configDir, 'comi-read.db'),
    coversDir,
    bookmarksDir,
    cacheDir,
    backupsDir,
    tempDir,
    logsDir,
    themesDir,
    fontsDir,
    wwwrootDir: overrides?.wwwrootDir ?? defaultWwwroot,
    jwtSecret,
    jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? '7d',
    jwtRefreshDays: Number(process.env.JWT_REFRESH_DAYS ?? 7),
    allowIFraming:
      (process.env.ALLOW_IFRAMING ?? String(diskJson.AllowIFraming ?? false)).toLowerCase() === 'true',
    cacheSizeMb: Number(process.env.CACHE_SIZE_MB ?? diskJson.Cache ?? 75),
    loggingLevel: process.env.LOG_LEVEL ?? diskJson.Logging?.LogLevel?.Default ?? 'Information',
    redisUrl: process.env.REDIS_URL || undefined,
    oidc,
    version: DEFAULT_VERSION,
    bootId: BOOT_ID,
    // Fork privacy default per P09-T04: outbound telemetry disabled unless explicitly opted in
    allowOutboundTelemetryDefault: false,
    knownProxies: Array.isArray(diskJson.KnownProxies) ? diskJson.KnownProxies : [],
    enableSwagger:
      (process.env.ENABLE_SWAGGER ?? 'false').toLowerCase() === 'true',
    publicUrl: (overrides?.publicUrl ?? process.env.PUBLIC_URL ?? process.env.OIDC_ISSUER)?.trim().replace(/\/+$/, '') || undefined,
    librariesRoot: path.resolve(
      overrides?.librariesRoot ?? process.env.COMI_LIBRARIES_ROOT ?? path.join(configDir, 'libraries'),
    ),
    ingestStagingDir: path.resolve(
      overrides?.ingestStagingDir ?? process.env.COMI_INGEST_STAGING_DIR ?? path.join(configDir, 'staging'),
    ),
    ingestApiKey: (overrides?.ingestApiKey ?? process.env.INGEST_API_KEY)?.trim() || undefined,
    ingestMinFreeBytes: Number(
      overrides?.ingestMinFreeBytes ?? process.env.INGEST_MIN_FREE_BYTES ?? 3 * 1024 * 1024 * 1024,
    ),
    ingestMaxChunkBytes: Number(
      overrides?.ingestMaxChunkBytes ?? process.env.INGEST_MAX_CHUNK_BYTES ?? 25 * 1024 * 1024,
    ),
    ingestMaxFileBytes: Number(
      overrides?.ingestMaxFileBytes ?? process.env.INGEST_MAX_FILE_BYTES ?? 512 * 1024 * 1024,
    ),
    queueWorkersEnabled:
      overrides?.queueWorkersEnabled ??
      (process.env.COMI_QUEUE_WORKERS ?? 'true').toLowerCase() !== 'false',
    ...overrides,
  };
}

export function ensureRuntimeDirectories(config: AppConfig): void {
  for (const dir of [
    config.configDir,
    path.dirname(config.dbPath),
    config.coversDir,
    config.bookmarksDir,
    config.cacheDir,
    config.backupsDir,
    config.tempDir,
    config.logsDir,
    config.themesDir,
    config.fontsDir,
    config.ingestStagingDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export const APP_CONFIG = Symbol('APP_CONFIG');
