import {MangaFormat} from '../manga-format';

export interface AddableSeriesItem {
  seriesId: number;
  name: string;
  localizedName: string;
  originalName: string;
  format: MangaFormat;
  pages: number;
  libraryId: number;
  libraryName: string;
  totalViews: number;
  wantToReadCount: number;
  searchClicks: number;
  alreadyInLibrary: boolean;
  isHomeLibrary: boolean;
}
