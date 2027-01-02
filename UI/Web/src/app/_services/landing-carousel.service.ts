import {HttpClient, HttpParams} from '@angular/common/http';
import {inject, Injectable} from '@angular/core';
import {Observable} from 'rxjs';
import {environment} from '../../environments/environment';
import {AgeRating} from '../_models/metadata/age-rating';

export type LandingSlot = 'carousel' | 'shelf' | 'hero';
export type LandingShelfTimeframe = '7d' | '30d' | 'all';

export interface LandingShelfConfig {
  enabled: boolean;
  timeframe: LandingShelfTimeframe;
  limit: number;
  hideMature: boolean;
}

export interface AdminLandingShelfPreviewItem {
  seriesId: number;
  libraryId: number;
  libraryName: string;
  name: string;
  formatLabel: string;
  ageRating: AgeRating;
  pages: number;
  views: number;
  hasCover: boolean;
}

export interface AdminLandingShelfResponse {
  config: LandingShelfConfig;
  preview: AdminLandingShelfPreviewItem[];
  maxLimit: number;
}

export interface PublicLandingCarouselItem {
  seriesId: number;
  libraryId: number;
  name: string;
  formatLabel: string;
  coverUrl: string;
}

export interface PublicLandingHeroItem {
  seriesId: number;
  libraryId: number;
  name: string;
  formatLabel: string;
  pages: number;
  coverUrl: string;
}

export interface PublicLandingShelfItem {
  seriesId: number;
  libraryId: number;
  name: string;
  author: string;
  formatLabel: string;
  genres: string[];
  pages: number;
  summary: string;
  primaryColor: string;
  secondaryColor: string;
  coverUrl: string;
}

export interface AdminLandingCarouselItem {
  seriesId: number;
  libraryId: number;
  libraryName: string;
  publicLibraryId: number;
  publicLibraryIsShared: boolean;
  name: string;
  formatLabel: string;
  ageRating: AgeRating;
  hasCover: boolean;
  coverVersion: string;
}

export interface AdminLandingCarouselCandidate extends AdminLandingCarouselItem {
  selected: boolean;
}

export interface AdminLandingCarouselConfigResponse {
  items: AdminLandingCarouselItem[];
  maxItems: number;
}

export interface AdminLandingCarouselCandidatesResponse {
  items: AdminLandingCarouselCandidate[];
  totalCount: number;
  pageNumber: number;
  pageSize: number;
}

@Injectable({
  providedIn: 'root',
})
export class LandingCarouselService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = environment.apiUrl;

  getPublicItems(): Observable<{items: PublicLandingCarouselItem[]}> {
    return this.http.get<{items: PublicLandingCarouselItem[]}>(`${this.baseUrl}public/landing-carousel`);
  }

  getPublicHeroItems(): Observable<{items: PublicLandingHeroItem[]}> {
    return this.http.get<{items: PublicLandingHeroItem[]}>(`${this.baseUrl}public/landing-hero`);
  }

  getPublicShelfItems(): Observable<{items: PublicLandingShelfItem[]}> {
    return this.http.get<{items: PublicLandingShelfItem[]}>(`${this.baseUrl}public/landing-shelf`);
  }

  private slotSegment(slot: LandingSlot): string {
    if (slot === 'shelf') return 'landing-shelf';
    if (slot === 'hero') return 'landing-hero';
    return 'landing-carousel';
  }

  getAdminConfig(slot: LandingSlot = 'carousel'): Observable<AdminLandingCarouselConfigResponse> {
    const seg = this.slotSegment(slot);
    return this.http.get<AdminLandingCarouselConfigResponse>(`${this.baseUrl}admin/${seg}`);
  }

  getCandidates(
    query = '',
    pageNumber = 1,
    pageSize = 10,
    slot: LandingSlot = 'carousel',
  ): Observable<AdminLandingCarouselCandidatesResponse> {
    const seg = this.slotSegment(slot);
    let params = new HttpParams()
      .set('pageNumber', String(pageNumber))
      .set('pageSize', String(pageSize));
    if (query.trim()) {
      params = params.set('query', query.trim());
    }
    return this.http.get<AdminLandingCarouselCandidatesResponse>(
      `${this.baseUrl}admin/${seg}/candidates`,
      {params},
    );
  }

  saveAdminConfig(
    seriesIds: number[],
    slot: LandingSlot = 'carousel',
  ): Observable<AdminLandingCarouselConfigResponse> {
    const seg = this.slotSegment(slot);
    return this.http.put<AdminLandingCarouselConfigResponse>(
      `${this.baseUrl}admin/${seg}`,
      {seriesIds},
    );
  }

  getAdminShelfConfig(): Observable<AdminLandingShelfResponse> {
    return this.http.get<AdminLandingShelfResponse>(`${this.baseUrl}admin/landing-shelf`);
  }

  saveAdminShelfConfig(config: LandingShelfConfig): Observable<AdminLandingShelfResponse> {
    return this.http.put<AdminLandingShelfResponse>(`${this.baseUrl}admin/landing-shelf`, config);
  }
}
