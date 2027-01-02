import { Column, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import { FontProvider, ServerSettingKey, ThemeProvider } from '../../../common/enums';

@Entity('ServerSetting')
export class ServerSetting {
  @PrimaryColumn({ type: 'integer' })
  key: ServerSettingKey;

  @Column({ type: 'text', default: '' })
  value: string;
}

@Entity('SiteTheme')
export class SiteTheme {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', unique: true })
  name: string;

  @Column({ type: 'text', unique: true })
  normalizedName: string;

  @Column({ type: 'text', default: '' })
  fileName: string;

  @Column({ type: 'boolean', default: false })
  isDefault: boolean;

  @Column({ type: 'integer', default: ThemeProvider.System })
  provider: ThemeProvider;

  @Column({ type: 'text', nullable: true })
  selector: string | null;

  @Column({ type: 'text', nullable: true })
  compatibleVersion: string | null;

  @Column({ type: 'text', nullable: true })
  author: string | null;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;
}

@Entity('EpubFont')
export class EpubFont {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', unique: true })
  name: string;

  @Column({ type: 'text', default: '' })
  fileName: string;

  @Column({ type: 'integer', default: FontProvider.System })
  provider: FontProvider;
}

@Entity('ServerStatistics')
export class ServerStatistics {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  year: number;

  @Column({ type: 'integer', default: 0 }) chapters: number;
  @Column({ type: 'integer', default: 0 }) volumes: number;
  @Column({ type: 'integer', default: 0 }) series: number;
  @Column({ type: 'integer', default: 0 }) files: number;
  @Column({ type: 'integer', default: 0 }) bytes: number;
  @Column({ type: 'integer', default: 0 }) pages: number;
  @Column({ type: 'integer', default: 0 }) genres: number;
  @Column({ type: 'integer', default: 0 }) tags: number;
  @Column({ type: 'integer', default: 0 }) people: number;
  @Column({ type: 'integer', default: 0 }) users: number;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;
}

@Entity('EmailHistory')
export class EmailHistory {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  toUserName: string;

  @Column({ type: 'text' })
  emailTemplate: string;

  @Column({ type: 'text', default: '' })
  sendDateUtc: string;

  @Column({ type: 'boolean', default: true })
  sent: boolean;
}

@Entity('KavitaPlusAuditLog')
@Index('IX_KavitaPlusAuditLog_Category_CreatedUtc', ['category', 'createdUtc'])
export class KavitaPlusAuditLog {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer', default: 0 }) category: number;
  @Column({ type: 'text', default: '' }) subjectType: string;
  @Column({ type: 'integer', nullable: true }) subjectId: number | null;
  @Column({ type: 'integer', nullable: true }) seriesId: number | null;
  @Column({ type: 'integer', nullable: true }) userId: number | null;
  @Column({ type: 'text', default: '' }) message: string;
  @Column({ type: 'text', nullable: true }) payload: string | null;
  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" }) createdUtc: string;
}

@Entity('RefreshToken')
@Index('IX_RefreshToken_TokenHash', ['tokenHash'], { unique: true })
export class RefreshToken {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @Column({ type: 'text' })
  tokenHash: string;

  @Column({ type: 'text' })
  expiresAtUtc: string;

  @Column({ type: 'boolean', default: false })
  revoked: boolean;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;
}

@Entity('JobQueueItem')
@Index('IX_JobQueueItem_Queue_Status_RunAtUtc', ['queue', 'status', 'runAtUtc'])
@Index('IX_JobQueueItem_Status_RunAtUtc', ['status', 'runAtUtc'])
@Index('IX_JobQueueItem_DedupKey', ['dedupKey'])
export class JobQueueItem {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  queue: string;

  @Column({ type: 'text' })
  jobType: string;

  @Column({ type: 'text', nullable: true })
  dedupKey: string | null;

  @Column({ type: 'text', default: '{}' })
  payloadJson: string;

  @Column({ type: 'text', default: 'queued' })
  status: string; // queued | running | completed | failed | cancelled

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  @Column({ type: 'integer', default: 3 })
  maxAttempts: number;

  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @Column({ type: 'text', nullable: true })
  outcome: string | null;

  @Column({ type: 'text', nullable: true })
  resultJson: string | null;

  @Column({ type: 'text', nullable: true })
  pendingPayloadJson: string | null;

  @Column({ type: 'text', nullable: true })
  workerId: string | null;

  @Column({ type: 'text', nullable: true })
  heartbeatAtUtc: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  runAtUtc: string;

  @Column({ type: 'text', nullable: true })
  startedAtUtc: string | null;

  @Column({ type: 'text', nullable: true })
  completedAtUtc: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  updatedUtc: string;
}

@Entity('ManualMigrationHistory')
export class ManualMigrationHistory {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', unique: true })
  name: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  productVersion: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  executedAtUtc: string;
}
