import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  OnInit,
  signal,
} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {NgbActiveModal} from '@ng-bootstrap/ng-bootstrap';
import {TranslocoDirective, translate} from '@jsverse/transloco';
import {ToastrService} from '@openng/ngx-toastr';
import {InfiniteScrollDirective} from 'ngx-infinite-scroll';
import {debounceTime, distinctUntilChanged, Subject} from 'rxjs';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {Library} from '../../../_models/library/library';
import {AddableSeriesItem} from '../../../_models/library/addable-series';
import {LibraryService} from '../../../_services/library.service';
import {ImageService} from '../../../_services/image.service';
import {AccountService} from '../../../_services/account.service';
import {ImageComponent} from '../../../shared/image/image.component';
import {MangaFormatPipe} from '../../../_pipes/manga-format.pipe';
import {DecimalPipe} from '@angular/common';

const PAGE_SIZE = 10;

function generateSessionSeed(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(2);
    crypto.getRandomValues(arr);
    return `${arr[0].toString(36)}-${arr[1].toString(36)}`;
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

@Component({
  selector: 'app-add-comic-to-library-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    TranslocoDirective,
    InfiniteScrollDirective,
    ImageComponent,
    MangaFormatPipe,
    DecimalPipe,
  ],
  templateUrl: './add-comic-to-library-modal.component.html',
  styleUrls: ['./add-comic-to-library-modal.component.scss'],
})
export class AddComicToLibraryModalComponent implements OnInit {
  private readonly modal = inject(NgbActiveModal);
  private readonly destroyRef = inject(DestroyRef);
  private readonly libraryService = inject(LibraryService);
  private readonly accountService = inject(AccountService);
  protected readonly imageService = inject(ImageService);
  private readonly toastr = inject(ToastrService);

  readonly library = input.required<Library>();

  readonly isAdmin = this.accountService.hasAdminRole;
  readonly items = signal<AddableSeriesItem[]>([]);
  readonly searchTerm = signal('');
  readonly loadingInitial = signal(false);
  readonly loadingMore = signal(false);
  readonly totalItems = signal(0);
  readonly totalPages = signal(1);
  readonly currentPage = signal(0);
  readonly addingIds = signal<ReadonlySet<number>>(new Set());
  readonly addedCount = signal(0);

  readonly hasMore = computed(() => this.currentPage() < this.totalPages());
  readonly isEmpty = computed(() => !this.loadingInitial() && this.items().length === 0);

  private readonly seed = generateSessionSeed();
  private readonly searchInput$ = new Subject<string>();
  private requestSeq = 0;

  private lastLoadedTerm = '';

  ngOnInit(): void {
    this.searchInput$
      .pipe(debounceTime(300), distinctUntilChanged(), takeUntilDestroyed(this.destroyRef))
      .subscribe((term) => {
        const normalized = term.trim();
        if (normalized === this.lastLoadedTerm) return;
        this.lastLoadedTerm = normalized;
        this.searchTerm.set(term);
        this.reloadFromFirstPage();
      });

    this.reloadFromFirstPage();
  }

  onSearchChange(value: string): void {
    this.searchTerm.set(value);
    this.searchInput$.next(value);
  }

  clearSearch(): void {
    this.searchTerm.set('');
    this.lastLoadedTerm = '';
    this.searchInput$.next('');
    this.reloadFromFirstPage();
  }

  loadNextPage(): void {
    if (this.loadingInitial() || this.loadingMore() || !this.hasMore()) {
      return;
    }
    this.fetchPage(this.currentPage() + 1, false);
  }

  addSeries(item: AddableSeriesItem): void {
    if (item.alreadyInLibrary || this.addingIds().has(item.seriesId)) {
      return;
    }
    const nextAdding = new Set(this.addingIds());
    nextAdding.add(item.seriesId);
    this.addingIds.set(nextAdding);

    this.libraryService.addSeriesToLibrary(this.library().id, item.seriesId).subscribe({
      next: (res) => {
        this.items.update((list) =>
          list.map((entry) =>
            entry.seriesId === item.seriesId ? {...entry, alreadyInLibrary: true} : entry
          )
        );
        if (!res.alreadyExists) {
          this.addedCount.update((c) => c + 1);
          this.toastr.success(
            translate('add-comic-modal.added-toast', {
              series: item.name,
              library: this.library().name,
            })
          );
        }
        this.clearAddingFlag(item.seriesId);
      },
      error: () => {
        this.clearAddingFlag(item.seriesId);
      },
    });
  }

  close(): void {
    this.modal.close(this.addedCount());
  }

  private clearAddingFlag(seriesId: number): void {
    const nextAdding = new Set(this.addingIds());
    nextAdding.delete(seriesId);
    this.addingIds.set(nextAdding);
  }

  private reloadFromFirstPage(): void {
    this.items.set([]);
    this.currentPage.set(0);
    this.totalPages.set(1);
    this.totalItems.set(0);
    this.fetchPage(1, true);
  }

  private fetchPage(pageNumber: number, reset: boolean): void {
    const reqId = ++this.requestSeq;
    if (reset) {
      this.loadingInitial.set(true);
    } else {
      this.loadingMore.set(true);
    }

    this.libraryService
      .getAddableSeries(this.library().id, pageNumber, PAGE_SIZE, this.searchTerm(), this.seed)
      .subscribe({
        next: (res) => {
          if (reqId !== this.requestSeq) return;
          const incoming = res.result ?? [];
          if (reset) {
            this.items.set(incoming);
          } else {
            const seen = new Set(this.items().map((x) => x.seriesId));
            this.items.set([...this.items(), ...incoming.filter((x) => !seen.has(x.seriesId))]);
          }
          this.currentPage.set(res.pagination?.currentPage ?? pageNumber);
          this.totalPages.set(res.pagination?.totalPages ?? 1);
          this.totalItems.set(res.pagination?.totalItems ?? incoming.length);
          this.loadingInitial.set(false);
          this.loadingMore.set(false);
        },
        error: () => {
          if (reqId !== this.requestSeq) return;
          this.loadingInitial.set(false);
          this.loadingMore.set(false);
        },
      });
  }
}
