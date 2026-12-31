import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Series } from './catalog.entities';
import { AppUser } from './user.entities';

@Entity('SeriesDailyMetric')
@Index('IX_SeriesDailyMetric_DayUtc_LibraryId', ['dayUtc', 'libraryId'])
@Index('IX_SeriesDailyMetric_SeriesId_DayUtc', ['seriesId', 'dayUtc'])
export class SeriesDailyMetric {
  @PrimaryColumn({ type: 'text' })
  dayUtc: string;

  @PrimaryColumn({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer' })
  libraryId: number;

  @Column({ type: 'integer', default: 0 })
  views: number;

  @Column({ type: 'integer', default: 0 })
  pagesRead: number;

  @Column({ type: 'integer', default: 0 })
  completedReads: number;

  @Column({ type: 'integer', default: 0 })
  wantToReadAdds: number;

  @Column({ type: 'integer', default: 0 })
  wantToReadRemoves: number;

  @Column({ type: 'integer', default: 0 })
  ratingCount: number;

  @Column({ type: 'real', default: 0 })
  ratingSum: number;

  @Column({ type: 'integer', default: 0 })
  searchClicks: number;
}

@Entity('SeriesMetricTotals')
@Index('IX_SeriesMetricTotals_LibraryId_Views', ['libraryId', 'totalViews'])
@Index('IX_SeriesMetricTotals_LibraryId_WantToRead', ['libraryId', 'wantToReadCount'])
export class SeriesMetricTotals {
  @PrimaryColumn({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer' })
  libraryId: number;

  @Column({ type: 'integer', default: 0 })
  totalViews: number;

  @Column({ type: 'integer', default: 0 })
  totalPagesRead: number;

  @Column({ type: 'integer', default: 0 })
  totalCompletedReads: number;

  @Column({ type: 'integer', default: 0 })
  wantToReadCount: number;

  @Column({ type: 'integer', default: 0 })
  ratingCount: number;

  @Column({ type: 'real', default: 0 })
  ratingSum: number;

  @Column({ type: 'integer', default: 0 })
  searchClicks: number;

  @Column({ type: 'text', default: () => 'CURRENT_TIMESTAMP' })
  updatedUtc: string;
}

@Entity('SeriesReaderDay')
@Index('IX_SeriesReaderDay_DayUtc_LibraryId', ['dayUtc', 'libraryId'])
@Index('IX_SeriesReaderDay_SeriesId_DayUtc', ['seriesId', 'dayUtc'])
export class SeriesReaderDay {
  @PrimaryColumn({ type: 'text' })
  dayUtc: string;

  @PrimaryColumn({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @PrimaryColumn({ type: 'integer' })
  appUserId: number;

  @ManyToOne(() => AppUser, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'appUserId' })
  appUser: AppUser;

  @Column({ type: 'integer' })
  libraryId: number;
}

@Entity('SearchTermDailyMetric')
@Index('IX_SearchTermDailyMetric_DayUtc_Count', ['dayUtc', 'searchCount'])
export class SearchTermDailyMetric {
  @PrimaryColumn({ type: 'text' })
  dayUtc: string;

  @PrimaryColumn({ type: 'text' })
  normalizedQuery: string;

  @Column({ type: 'text' })
  displayQuery: string;

  @Column({ type: 'integer', default: 0 })
  searchCount: number;

  @Column({ type: 'integer', default: 0 })
  zeroResultCount: number;

  @Column({ type: 'text', default: () => 'CURRENT_TIMESTAMP' })
  lastSearchedUtc: string;
}
