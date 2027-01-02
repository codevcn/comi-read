export interface ChapterRemovedEvent {
  chapterId: number;
  chapterIds?: number[];
  volumeIds?: number[];
  seriesId: number;
}
