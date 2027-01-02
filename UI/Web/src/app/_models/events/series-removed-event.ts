export interface SeriesRemovedEvent {
    libraryId: number;
    seriesId: number;
    catalogDeleted?: boolean;
}
