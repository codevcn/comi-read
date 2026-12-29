import {
  Column,
  Entity,
  Index,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';
import {
  AgeRating,
  PersonRole,
  PublicationStatus,
  RatingAuthority,
  RelationKind,
  ScrobbleProvider,
} from '../../../common/enums';
import { Chapter, ImageFile, jsonTransformer, Series } from './catalog.entities';

@Entity('Genre')
export class Genre {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text', unique: true })
  normalizedTitle: string;

  @ManyToMany(() => SeriesMetadata, (sm) => sm.genres)
  seriesMetadatas: SeriesMetadata[];
}

@Entity('Tag')
export class Tag {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  title: string;

  @Column({ type: 'text', unique: true })
  normalizedTitle: string;

  @ManyToMany(() => SeriesMetadata, (sm) => sm.tags)
  seriesMetadatas: SeriesMetadata[];
}

@Entity('Person')
export class Person {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'text', unique: true })
  normalizedName: string;

  @Column({ type: 'integer', nullable: true })
  coverImageFileId: number | null;

  @ManyToOne(() => ImageFile, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'coverImageFileId' })
  coverImageFile: ImageFile | null;

  @Column({ type: 'boolean', default: false })
  coverImageLocked: boolean;

  @Column({ type: 'text', default: '' })
  description: string;

  @Column({ type: 'text', nullable: true })
  asin: string | null;

  @Column({ type: 'integer', nullable: true })
  aniListId: number | null;

  @Column({ type: 'integer', nullable: true })
  malId: number | null;

  @Column({ type: 'text', nullable: true })
  hardcoverId: string | null;

  @Column({ type: 'text', default: '' })
  webLinks: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  createdUtc: string;

  @Column({ type: 'text', default: () => "CURRENT_TIMESTAMP" })
  lastModifiedUtc: string;

  @OneToMany(() => PersonAlias, (a) => a.person, { cascade: true })
  aliases: PersonAlias[];

  @OneToMany(() => SeriesMetadataPeople, (smp) => smp.person)
  seriesMetadataPeople: SeriesMetadataPeople[];

  @OneToMany(() => ChapterPeople, (cp) => cp.person)
  chapterPeople: ChapterPeople[];
}

@Entity('PersonAlias')
export class PersonAlias {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text' })
  alias: string;

  @Column({ type: 'text' })
  normalizedAlias: string;

  @Column({ type: 'integer' })
  personId: number;

  @ManyToOne(() => Person, (p) => p.aliases, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'personId' })
  person: Person;
}

@Entity('SeriesMetadata')
@Index('IX_SeriesMetadata_AgeRating', ['ageRating'])
@Index('IX_SeriesMetadata_SeriesId_AgeRating', ['seriesId', 'ageRating'])
export class SeriesMetadata {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', default: '' })
  summary: string;

  @Column({ type: 'integer', default: AgeRating.Unknown })
  ageRating: AgeRating;

  @Column({ type: 'integer', default: 0 })
  releaseYear: number;

  @Column({ type: 'text', default: '' })
  language: string;

  @Column({ type: 'integer', default: 0 })
  maxCount: number;

  @Column({ type: 'integer', default: 0 })
  totalCount: number;

  @Column({ type: 'integer', default: PublicationStatus.OnGoing })
  publicationStatus: PublicationStatus;

  @Column({ type: 'text', default: '' })
  webLinks: string;

  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<number[]>([]) })
  kPlusOverrides: number[];

  // Locks
  @Column({ type: 'boolean', default: false }) summaryLocked: boolean;
  @Column({ type: 'boolean', default: false }) genresLocked: boolean;
  @Column({ type: 'boolean', default: false }) tagsLocked: boolean;
  @Column({ type: 'boolean', default: false }) writerLocked: boolean;
  @Column({ type: 'boolean', default: false }) characterLocked: boolean;
  @Column({ type: 'boolean', default: false }) coloristLocked: boolean;
  @Column({ type: 'boolean', default: false }) editorLocked: boolean;
  @Column({ type: 'boolean', default: false }) inkerLocked: boolean;
  @Column({ type: 'boolean', default: false }) imprintLocked: boolean;
  @Column({ type: 'boolean', default: false }) lettererLocked: boolean;
  @Column({ type: 'boolean', default: false }) pencillerLocked: boolean;
  @Column({ type: 'boolean', default: false }) publisherLocked: boolean;
  @Column({ type: 'boolean', default: false }) translatorLocked: boolean;
  @Column({ type: 'boolean', default: false }) teamLocked: boolean;
  @Column({ type: 'boolean', default: false }) locationLocked: boolean;
  @Column({ type: 'boolean', default: false }) coverArtistLocked: boolean;
  @Column({ type: 'boolean', default: false }) ageRatingLocked: boolean;
  @Column({ type: 'boolean', default: false }) publicationStatusLocked: boolean;
  @Column({ type: 'boolean', default: false }) languageLocked: boolean;
  @Column({ type: 'boolean', default: false }) releaseYearLocked: boolean;

  @Column({ type: 'integer', unique: true })
  seriesId: number;

  @OneToOne(() => Series, (s) => s.metadata, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @ManyToMany(() => Genre, (g) => g.seriesMetadatas)
  @JoinTable({
    name: 'GenreSeriesMetadata',
    joinColumn: { name: 'seriesMetadataId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'genreId', referencedColumnName: 'id' },
  })
  genres: Genre[];

  @ManyToMany(() => Tag, (t) => t.seriesMetadatas)
  @JoinTable({
    name: 'SeriesMetadataTag',
    joinColumn: { name: 'seriesMetadataId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'tagId', referencedColumnName: 'id' },
  })
  tags: Tag[];

  @OneToMany(() => SeriesMetadataPeople, (smp) => smp.seriesMetadata)
  people: SeriesMetadataPeople[];
}

@Entity('SeriesMetadataPeople')
export class SeriesMetadataPeople {
  @PrimaryColumn({ type: 'integer' })
  seriesMetadataId: number;

  @PrimaryColumn({ type: 'integer' })
  personId: number;

  @PrimaryColumn({ type: 'integer' })
  role: PersonRole;

  @Column({ type: 'integer', default: 0 })
  orderWeight: number;

  @ManyToOne(() => SeriesMetadata, (sm) => sm.people, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesMetadataId' })
  seriesMetadata: SeriesMetadata;

  @ManyToOne(() => Person, (p) => p.seriesMetadataPeople, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'personId' })
  person: Person;
}

@Entity('ChapterPeople')
export class ChapterPeople {
  @PrimaryColumn({ type: 'integer' })
  chapterId: number;

  @PrimaryColumn({ type: 'integer' })
  personId: number;

  @PrimaryColumn({ type: 'integer' })
  role: PersonRole;

  @Column({ type: 'integer', default: 0 })
  orderWeight: number;

  @ManyToOne(() => Chapter, (c) => c.people, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter;

  @ManyToOne(() => Person, (p) => p.chapterPeople, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'personId' })
  person: Person;
}

@Entity('SeriesRelation')
export class SeriesRelation {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  relationKind: RelationKind;

  @Column({ type: 'integer' })
  seriesId: number;

  @ManyToOne(() => Series, (s) => s.relations, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer' })
  targetSeriesId: number;

  @ManyToOne(() => Series, (s) => s.relationOf, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'targetSeriesId' })
  targetSeries: Series;
}

@Entity('ExternalSeriesMetadata')
export class ExternalSeriesMetadata {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer', unique: true })
  seriesId: number;

  @OneToOne(() => Series, (s) => s.externalSeriesMetadata, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'seriesId' })
  series: Series;

  @Column({ type: 'integer', nullable: true })
  aniListId: number | null;

  @Column({ type: 'integer', nullable: true })
  malId: number | null;

  @Column({ type: 'text', default: '' })
  averageExternalRating: string;

  @Column({ type: 'text', nullable: true })
  lastUpdatedUtc: string | null;

  @OneToMany(() => ExternalRating, (r) => r.externalSeriesMetadata)
  externalRatings: ExternalRating[];

  @OneToMany(() => ExternalReview, (r) => r.externalSeriesMetadata)
  externalReviews: ExternalReview[];

  @OneToMany(() => ExternalRecommendation, (r) => r.externalSeriesMetadata)
  externalRecommendations: ExternalRecommendation[];
}

@Entity('ExternalRating')
export class ExternalRating {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer', default: 0 })
  averageScore: number;

  @Column({ type: 'integer', default: 0 })
  favoriteCount: number;

  @Column({ type: 'integer', default: ScrobbleProvider.AniList })
  provider: ScrobbleProvider;

  @Column({ type: 'text', nullable: true })
  providerUrl: string | null;

  @Column({ type: 'integer', default: RatingAuthority.Critic })
  authority: RatingAuthority;

  @Column({ type: 'integer', nullable: true })
  externalSeriesMetadataId: number | null;

  @ManyToOne(() => ExternalSeriesMetadata, (m) => m.externalRatings, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'externalSeriesMetadataId' })
  externalSeriesMetadata: ExternalSeriesMetadata | null;

  @Column({ type: 'integer', nullable: true })
  chapterId: number | null;

  @ManyToOne(() => Chapter, (c) => c.externalRatings, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter | null;
}

@Entity('ExternalReview')
export class ExternalReview {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', default: '' })
  body: string;

  @Column({ type: 'text', default: '' })
  tagline: string;

  @Column({ type: 'integer', default: 0 })
  score: number;

  @Column({ type: 'text', default: '' })
  siteUrl: string;

  @Column({ type: 'text', default: '' })
  username: string;

  @Column({ type: 'integer', default: ScrobbleProvider.AniList })
  provider: ScrobbleProvider;

  @Column({ type: 'integer', nullable: true })
  externalSeriesMetadataId: number | null;

  @ManyToOne(() => ExternalSeriesMetadata, (m) => m.externalReviews, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'externalSeriesMetadataId' })
  externalSeriesMetadata: ExternalSeriesMetadata | null;

  @Column({ type: 'integer', nullable: true })
  chapterId: number | null;

  @ManyToOne(() => Chapter, (c) => c.externalReviews, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chapterId' })
  chapter: Chapter | null;
}

@Entity('ExternalRecommendation')
export class ExternalRecommendation {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'text', default: '' })
  name: string;

  @Column({ type: 'text', default: '' })
  siteUrl: string;

  @Column({ type: 'text', nullable: true })
  coverUrl: string | null;

  @Column({ type: 'text', nullable: true })
  summary: string | null;

  @Column({ type: 'integer', nullable: true })
  seriesId: number | null;

  @Column({ type: 'integer', nullable: true })
  externalSeriesMetadataId: number | null;

  @ManyToOne(() => ExternalSeriesMetadata, (m) => m.externalRecommendations, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'externalSeriesMetadataId' })
  externalSeriesMetadata: ExternalSeriesMetadata | null;
}

@Entity('MetadataSettings')
export class MetadataSettings {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'boolean', default: true }) enabled: boolean;
  @Column({ type: 'boolean', default: true }) enablePeople: boolean;
  @Column({ type: 'boolean', default: true }) enableRelationships: boolean;
  @Column({ type: 'boolean', default: true }) enableSummary: boolean;
  @Column({ type: 'boolean', default: true }) enablePublicationStatus: boolean;
  @Column({ type: 'boolean', default: true }) enableStartDate: boolean;
  @Column({ type: 'boolean', default: false }) enableTags: boolean;
  @Column({ type: 'boolean', default: true }) enableGenres: boolean;
  @Column({ type: 'boolean', default: false }) enableLocalizedName: boolean;
  @Column({ type: 'boolean', default: false }) enableName: boolean;
  @Column({ type: 'boolean', default: true }) firstLastPeopleNaming: boolean;
  @Column({ type: 'boolean', default: true }) enableCoverImage: boolean;
  @Column({ type: 'boolean', default: true }) enableAgeRating: boolean;
  @Column({ type: 'boolean', default: false }) enableChapterTitle: boolean;
  @Column({ type: 'boolean', default: true }) enableChapterSummary: boolean;
  @Column({ type: 'boolean', default: true }) enableChapterPublisher: boolean;
  @Column({ type: 'boolean', default: false }) enableChapterCoverImage: boolean;
  @Column({ type: 'boolean', default: true }) enableChapterReleaseDate: boolean;
  @Column({ type: 'text', default: 'en' }) globalNameLanguages: string;
  @Column({ type: 'text', default: 'ja-Latn' }) globalLocalizedNameLanguages: string;
  @Column({ type: 'text', default: '[3,8,11]', transformer: jsonTransformer<number[]>([3, 8, 11]) })
  personRoles: number[];
  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<string[]>([]) })
  blacklist: string[];
  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<string[]>([]) })
  whitelist: string[];
  @Column({ type: 'text', default: '[]', transformer: jsonTransformer<number[]>([]) })
  overrides: number[];
  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, AgeRating>>({}) })
  ageRatingMappings: Record<string, AgeRating>;
  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<string, AgeRating>>({}) })
  externalAgeRatingMappings: Record<string, AgeRating>;
  @Column({ type: 'text', default: '{}', transformer: jsonTransformer<Record<number, number>>({}) })
  libraryLanguageTitleOverrides: Record<number, number>;

  @OneToMany(() => MetadataFieldMapping, (m) => m.metadataSettings, { cascade: true })
  fieldMappings: MetadataFieldMapping[];
}

@Entity('MetadataFieldMapping')
export class MetadataFieldMapping {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'integer' })
  sourceType: number;

  @Column({ type: 'integer' })
  destinationType: number;

  @Column({ type: 'text' })
  sourceValue: string;

  @Column({ type: 'text' })
  destinationValue: string;

  @Column({ type: 'boolean', default: false })
  excludeFromSource: boolean;

  @Column({ type: 'integer' })
  metadataSettingsId: number;

  @ManyToOne(() => MetadataSettings, (ms) => ms.fieldMappings, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'metadataSettingsId' })
  metadataSettings: MetadataSettings;
}
