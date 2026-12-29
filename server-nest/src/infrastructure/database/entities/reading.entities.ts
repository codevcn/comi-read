import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ScrobbleEventType, ScrobbleProvider } from '../../../common/enums';
import { Chapter, jsonTransformer, Series } from './catalog.entities';
import { AppUser } from './user.entities';

@Entity('AppUserProgresses')
@Index('IX_AppUserProgresses_User_Chapter', ['appUserId', 'chapterId'], { unique: true })
@Index('IX_AppUserProgresses_User_Series', ['appUserId', 'seriesId'])
export class AppUserProgress {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer', default: 0 })
  pagesRead: number;

  @Column({ type: 'integer' })
  volumeId: number;

  @Column({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, (s) => s.progress, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer' })
  libraryId: number;

  @Column({ type: 'integer' })
  chapterId: number;

  @ManyToOne(() => Chapter, (c) => c.userProgress, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter;

  @Column({ type: 'text', nullable: true })
  bookScrollId: string | null;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  created: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModified: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;
}

@Entity('AppUserReadingSession')
@Index('IX_AppUserReadingSession_AppUserId_IsActive', ['appUserId', 'isActive'])
@Index('IX_AppUserReadingSession_IsActive_LastModifiedUtc', ['isActive', 'lastModifiedUtc'])
export class AppUserReadingSession {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  startTimeUtc: string;

  @Column({ type: 'text', nullable: true })
  endTimeUtc: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @OneToMany(() => AppUserReadingSessionActivityData, (a) => a.readingSession, { cascade: true })
  activityData: AppUserReadingSessionActivityData[];
}

@Entity('AppUserReadingSessionActivityData')
@Index('IX_ActivityData_StartTimeUtc_LibraryId', ['startTimeUtc', 'libraryId'])
export class AppUserReadingSessionActivityData {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  appUserReadingSessionId: number;

  @ManyToOne(() => AppUserReadingSession, (s) => s.activityData, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserReadingSessionId' })
  readingSession: AppUserReadingSession;

  @Column({ type: 'integer' })
  libraryId: number;

  @Column({ type: 'integer' })
  seriesId: number;

  @Column({ type: 'integer' })
  chapterId: number;

  @Column({ type: 'integer', default: 0 })
  startPage: number;

  @Column({ type: 'integer', default: 0 })
  endPage: number;

  @Column({ type: 'integer', default: 0 })
  pagesRead: number;

  @Column({ type: 'integer', default: 0 })
  wordsRead: number;

  @Column({ type: 'integer', default: 0 })
  totalPages: number;

  @Column({ type: 'text', default: '{}' , transformer: jsonTransformer<Record<string, any>>({}) })
  clientInfo: Record<string, any>;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  startTimeUtc: string;

  @Column({ type: 'text', nullable: true })
  endTimeUtc: string | null;
}

@Entity('AppUserReadingHistory')
@Index('IX_AppUserReadingHistory_AppUserId_DateUtc', ['appUserId', 'dateUtc'])
export class AppUserReadingHistory {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'text' })
  dateUtc: string;

  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, any>>({}) })
  data: Record<string, any>;

  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<any[]>([]) })
  clientInfoUsed: any[];
}

@Entity('ScrobbleEvent')
export class ScrobbleEvent {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer', default: ScrobbleEventType.ChapterRead })
  scrobbleEventType: ScrobbleEventType;

  @Column({ type: 'integer', default: ScrobbleProvider.AniList })
  provider: ScrobbleProvider;

  @Column({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer', nullable: true })
  chapterId: number | null;

  @ManyToOne(() => Chapter, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter | null;

  @Column({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'integer', nullable: true })
  chapterNumber: number | null;

  @Column({ type: 'integer', nullable: true })
  volumeNumber: number | null;

  @Column({ type: 'real', nullable: true })
  rating: number | null;

  @Column({ type: 'boolean', default: false })
  isProcessed: boolean;

  @Column({ type: 'boolean', default: false })
  isErrored: boolean;

  @Column({ type: 'text', nullable: true })
  errorDetails: string | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', nullable: true })
  processDateUtc: string | null;
}

@Entity('ScrobbleError')
export class ScrobbleError {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', default: '' })
  comment: string;

  @Column({ type: 'text', default: '' })
  details: string;

  @Column({ type: 'integer', nullable: true })
  libraryId: number | null;

  @Column({ type: 'integer', nullable: true })
  seriesId: number | null;

  @Column({ type: 'integer', nullable: true })
  chapterId: number | null;

  @Column({ type: 'integer', nullable: true })
  appUserId: number | null;

  @Column({ type: 'integer', default: ScrobbleProvider.AniList })
  provider: ScrobbleProvider;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;
}

@Entity('ScrobbleHold')
export class ScrobbleHold {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  seriesId: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;
}

@Entity('ScrobbleRuleHistory')
export class ScrobbleRuleHistory {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  appUserId: number;

  @Column({ type: 'integer' })
  provider: ScrobbleProvider;

  @Column({ type: 'integer' })
  ruleKind: number;

  @Column({ type: 'integer' })
  seriesId: number;

  @Column({ type: 'integer', nullable: true })
  chapterId: number | null;

  @Column({ type: 'integer', nullable: true })
  scrobbleEventId: number | null;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;
}
