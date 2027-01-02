import {computed, DestroyRef, signal} from '@angular/core';
import {finalize, Observable, Subscription} from 'rxjs';
import {PaginatedResult, Pagination} from '../_models/pagination';
import {Series} from '../_models/series';

const PAGE_SIZE = 20;

export class SeriesPages {
  readonly items = signal<Series[]>([]);
  readonly pagination = signal(new Pagination());
  readonly loading = signal(false);
  private readonly failed = signal(false);
  readonly initialLoading = computed(() => this.loading() && this.pagination().currentPage === 0);
  readonly moreState = computed(() => {
    if (this.failed()) return 'error';
    if (this.initialLoading()) return null;
    if (this.loading()) return 'loading';
    const page = this.pagination();
    return page.currentPage < page.totalPages ? 'ready' : null;
  });

  private request?: Subscription;
  private fetch?: (page: number, size: number) => Observable<PaginatedResult<Series[]>>;

  constructor(destroyRef: DestroyRef) {
    destroyRef.onDestroy(() => this.request?.unsubscribe());
  }

  reset(fetch: (page: number, size: number) => Observable<PaginatedResult<Series[]>>): void {
    this.request?.unsubscribe();
    this.fetch = fetch;
    this.pagination.set(new Pagination());
    this.items.set([]);
    this.loadNext();
  }

  loadNext(): void {
    const current = this.pagination();
    if (!this.fetch || this.loading() || (current.currentPage && current.currentPage >= current.totalPages)) return;
    this.failed.set(false);
    this.loading.set(true);
    this.request = this.fetch(current.currentPage + 1, PAGE_SIZE)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: ({result, pagination}) => {
          const loadedIds = new Set(this.items().map(series => series.id));
          this.items.update(items => [...items, ...result.filter(series => !loadedIds.has(series.id))]);
          this.pagination.set(pagination);
        },
        error: () => this.failed.set(true),
      });
  }
}
