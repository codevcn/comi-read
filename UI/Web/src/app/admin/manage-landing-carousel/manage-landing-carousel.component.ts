import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {TranslocoDirective, translate} from '@jsverse/transloco';
import {ToastrService} from '@openng/ngx-toastr';
import {debounceTime, distinctUntilChanged, Subject} from 'rxjs';
import {
  AdminLandingCarouselCandidate,
  AdminLandingCarouselItem,
  AdminLandingShelfPreviewItem,
  LandingCarouselService,
  LandingShelfConfig,
  LandingShelfTimeframe,
  LandingSlot,
} from '../../_services/landing-carousel.service';
import {ImageService} from '../../_services/image.service';
import {AgeRating} from '../../_models/metadata/age-rating';

const CANDIDATE_PAGE_SIZE = 10;

const DEFAULT_SHELF_CONFIG: LandingShelfConfig = {
  enabled: true,
  timeframe: 'all',
  limit: 10,
  hideMature: false,
};

function isSameShelfConfig(a: LandingShelfConfig, b: LandingShelfConfig): boolean {
  return (
    a.enabled === b.enabled &&
    a.timeframe === b.timeframe &&
    a.limit === b.limit &&
    a.hideMature === b.hideMature
  );
}

@Component({
  selector: 'app-manage-landing-carousel',
  standalone: true,
  imports: [FormsModule, TranslocoDirective],
  templateUrl: './manage-landing-carousel.component.html',
  styleUrl: './manage-landing-carousel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ManageLandingCarouselComponent implements OnInit {
  private readonly carouselService = inject(LandingCarouselService);
  private readonly imageService = inject(ImageService);
  private readonly toastr = inject(ToastrService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly activeSlot = signal<LandingSlot>('carousel');
  protected readonly timeframes: readonly LandingShelfTimeframe[] = ['7d', '30d', 'all'];

  // Carousel manual picker state
  protected readonly carouselLoading = signal(true);
  protected readonly carouselSaving = signal(false);
  protected readonly maxItems = signal(20);
  protected readonly savedItems = signal<AdminLandingCarouselItem[]>([]);
  protected readonly selectedItems = signal<AdminLandingCarouselItem[]>([]);
  protected readonly candidatesLoading = signal(false);
  protected readonly candidates = signal<AdminLandingCarouselCandidate[]>([]);
  protected readonly totalCandidates = signal(0);
  protected readonly pageNumber = signal(1);
  protected readonly searchQuery = signal('');

  // Hero "Continue reading" manual picker state (max 3)
  protected readonly heroLoading = signal(true);
  protected readonly heroSaving = signal(false);
  protected readonly heroMaxItems = signal(3);
  protected readonly heroSavedItems = signal<AdminLandingCarouselItem[]>([]);
  protected readonly heroSelectedItems = signal<AdminLandingCarouselItem[]>([]);

  // Shelf auto-ranking (Most Viewed in shared libraries) state
  protected readonly shelfLoading = signal(true);
  protected readonly shelfSaving = signal(false);
  protected readonly shelfMaxLimit = signal(10);
  protected readonly savedShelfConfig = signal<LandingShelfConfig>({...DEFAULT_SHELF_CONFIG});
  protected readonly draftShelfConfig = signal<LandingShelfConfig>({...DEFAULT_SHELF_CONFIG});
  protected readonly shelfPreview = signal<AdminLandingShelfPreviewItem[]>([]);

  protected readonly carouselDirty = computed(() => {
    const saved = this.savedItems();
    const current = this.selectedItems();
    if (saved.length !== current.length) return true;
    return saved.some((item, idx) => item.seriesId !== current[idx].seriesId);
  });
  protected readonly heroDirty = computed(() => {
    const saved = this.heroSavedItems();
    const current = this.heroSelectedItems();
    if (saved.length !== current.length) return true;
    return saved.some((item, idx) => item.seriesId !== current[idx].seriesId);
  });
  protected readonly shelfDirty = computed(
    () => !isSameShelfConfig(this.savedShelfConfig(), this.draftShelfConfig()),
  );
  protected readonly isDirty = computed(() => {
    const slot = this.activeSlot();
    if (slot === 'shelf') return this.shelfDirty();
    if (slot === 'hero') return this.heroDirty();
    return this.carouselDirty();
  });
  protected readonly saving = computed(() => {
    const slot = this.activeSlot();
    if (slot === 'shelf') return this.shelfSaving();
    if (slot === 'hero') return this.heroSaving();
    return this.carouselSaving();
  });

  // Active manual picker bindings shared cleanly by 'carousel' and 'hero' tabs
  protected readonly activeManualSelected = computed(() =>
    this.activeSlot() === 'hero' ? this.heroSelectedItems() : this.selectedItems(),
  );
  protected readonly activeManualLoading = computed(() =>
    this.activeSlot() === 'hero' ? this.heroLoading() : this.carouselLoading(),
  );
  protected readonly activeManualMaxItems = computed(() =>
    this.activeSlot() === 'hero' ? this.heroMaxItems() : this.maxItems(),
  );
  protected readonly selectedIds = computed(
    () => new Set(this.activeManualSelected().map(i => i.seriesId)),
  );
  protected readonly canLoadMore = computed(() => this.candidates().length < this.totalCandidates());
  protected readonly atLimit = computed(
    () => this.activeManualSelected().length >= this.activeManualMaxItems(),
  );

  protected readonly activeSubtitleKey = computed(() => {
    const slot = this.activeSlot();
    if (slot === 'shelf') return 'shelf-subtitle';
    if (slot === 'hero') return 'hero-subtitle';
    return 'subtitle';
  });
  protected readonly activePanelLabelledBy = computed(() => {
    const slot = this.activeSlot();
    if (slot === 'shelf') return 'tab-landing-shelf';
    if (slot === 'hero') return 'tab-landing-hero';
    return 'tab-landing-carousel';
  });

  private readonly search$ = new Subject<string>();

  ngOnInit(): void {
    this.search$
      .pipe(debounceTime(280), distinctUntilChanged(), takeUntilDestroyed(this.destroyRef))
      .subscribe(query => {
        this.loadCandidates(query, 1, false);
      });

    this.loadCarouselConfig();
    this.loadHeroConfig();
    this.loadShelfConfig();
    this.loadCandidates('', 1, false);
  }

  protected switchSlot(slot: LandingSlot): void {
    if (this.activeSlot() === slot) return;
    this.activeSlot.set(slot);
  }

  protected coverUrl(seriesId: number): string {
    return this.imageService.getSeriesCoverImage(seriesId);
  }

  protected isMatureRating(rating: AgeRating): boolean {
    return rating >= AgeRating.Mature17Plus;
  }

  protected timeframeLabelKey(tf: LandingShelfTimeframe): string {
    return `shelf-timeframe-${tf}`;
  }

  protected updateShelfConfig<K extends keyof LandingShelfConfig>(
    key: K,
    value: LandingShelfConfig[K],
  ): void {
    this.draftShelfConfig.update(cfg => {
      if (key === 'limit') {
        const clamped = Math.min(this.shelfMaxLimit(), Math.max(1, Math.round(Number(value) || 1)));
        return {...cfg, limit: clamped};
      }
      return {...cfg, [key]: value};
    });
  }

  protected onSearchChange(value: string): void {
    this.searchQuery.set(value);
    this.search$.next(value);
  }

  protected clearSearch(): void {
    this.searchQuery.set('');
    this.search$.next('');
  }

  protected loadMore(): void {
    if (this.candidatesLoading() || !this.canLoadMore()) return;
    this.loadCandidates(this.searchQuery(), this.pageNumber() + 1, true);
  }

  protected addSeries(item: AdminLandingCarouselCandidate): void {
    if (this.selectedIds().has(item.seriesId) || this.atLimit()) return;
    const {selected: _, ...base} = item;
    if (this.activeSlot() === 'hero') {
      this.heroSelectedItems.update(list => [...list, base]);
    } else {
      this.selectedItems.update(list => [...list, base]);
    }
  }

  protected removeSeries(seriesId: number): void {
    if (this.activeSlot() === 'hero') {
      this.heroSelectedItems.update(list => list.filter(item => item.seriesId !== seriesId));
    } else {
      this.selectedItems.update(list => list.filter(item => item.seriesId !== seriesId));
    }
  }

  protected moveUp(index: number): void {
    if (index <= 0) return;
    const updater = (list: AdminLandingCarouselItem[]) => {
      const next = [...list];
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      return next;
    };
    if (this.activeSlot() === 'hero') {
      this.heroSelectedItems.update(updater);
    } else {
      this.selectedItems.update(updater);
    }
  }

  protected moveDown(index: number): void {
    const updater = (list: AdminLandingCarouselItem[]) => {
      if (index < 0 || index >= list.length - 1) return list;
      const next = [...list];
      [next[index], next[index + 1]] = [next[index + 1], next[index]];
      return next;
    };
    if (this.activeSlot() === 'hero') {
      this.heroSelectedItems.update(updater);
    } else {
      this.selectedItems.update(updater);
    }
  }

  protected revertChanges(): void {
    const slot = this.activeSlot();
    if (slot === 'shelf') {
      this.draftShelfConfig.set({...this.savedShelfConfig()});
    } else if (slot === 'hero') {
      this.heroSelectedItems.set([...this.heroSavedItems()]);
    } else {
      this.selectedItems.set([...this.savedItems()]);
    }
  }

  protected saveChanges(): void {
    const slot = this.activeSlot();
    if (slot === 'shelf') {
      this.saveShelfConfig();
    } else if (slot === 'hero') {
      this.saveHeroConfig();
    } else {
      this.saveCarouselConfig();
    }
  }

  private saveCarouselConfig(): void {
    if (this.carouselSaving() || !this.carouselDirty()) return;
    this.carouselSaving.set(true);
    const ids = this.selectedItems().map(i => i.seriesId);
    this.carouselService.saveAdminConfig(ids, 'carousel').subscribe({
      next: res => {
        this.maxItems.set(res.maxItems);
        this.savedItems.set(res.items);
        this.selectedItems.set(res.items);
        this.carouselSaving.set(false);
        this.toastr.success(translate('manage-landing-carousel.save-success'));
      },
      error: () => {
        this.carouselSaving.set(false);
        this.toastr.error(translate('manage-landing-carousel.save-error'));
      },
    });
  }

  private saveHeroConfig(): void {
    if (this.heroSaving() || !this.heroDirty()) return;
    this.heroSaving.set(true);
    const ids = this.heroSelectedItems().map(i => i.seriesId);
    this.carouselService.saveAdminConfig(ids, 'hero').subscribe({
      next: res => {
        this.heroMaxItems.set(res.maxItems);
        this.heroSavedItems.set(res.items);
        this.heroSelectedItems.set(res.items);
        this.heroSaving.set(false);
        this.toastr.success(translate('manage-landing-carousel.hero-save-success'));
      },
      error: () => {
        this.heroSaving.set(false);
        this.toastr.error(translate('manage-landing-carousel.hero-save-error'));
      },
    });
  }

  private saveShelfConfig(): void {
    if (this.shelfSaving() || !this.shelfDirty()) return;
    this.shelfSaving.set(true);
    this.carouselService.saveAdminShelfConfig(this.draftShelfConfig()).subscribe({
      next: res => {
        this.shelfMaxLimit.set(res.maxLimit);
        this.savedShelfConfig.set({...res.config});
        this.draftShelfConfig.set({...res.config});
        this.shelfPreview.set(res.preview);
        this.shelfSaving.set(false);
        this.toastr.success(translate('manage-landing-carousel.shelf-save-success'));
      },
      error: () => {
        this.shelfSaving.set(false);
        this.toastr.error(translate('manage-landing-carousel.shelf-save-error'));
      },
    });
  }

  private loadCarouselConfig(): void {
    this.carouselLoading.set(true);
    this.carouselService.getAdminConfig('carousel').subscribe({
      next: res => {
        this.maxItems.set(res.maxItems);
        this.savedItems.set(res.items);
        this.selectedItems.set(res.items);
        this.carouselLoading.set(false);
      },
      error: () => {
        this.carouselLoading.set(false);
        this.toastr.error(translate('manage-landing-carousel.load-error'));
      },
    });
  }

  private loadHeroConfig(): void {
    this.heroLoading.set(true);
    this.carouselService.getAdminConfig('hero').subscribe({
      next: res => {
        this.heroMaxItems.set(res.maxItems);
        this.heroSavedItems.set(res.items);
        this.heroSelectedItems.set(res.items);
        this.heroLoading.set(false);
      },
      error: () => {
        this.heroLoading.set(false);
        this.toastr.error(translate('manage-landing-carousel.load-error'));
      },
    });
  }

  private loadShelfConfig(): void {
    this.shelfLoading.set(true);
    this.carouselService.getAdminShelfConfig().subscribe({
      next: res => {
        this.shelfMaxLimit.set(res.maxLimit);
        this.savedShelfConfig.set({...res.config});
        this.draftShelfConfig.set({...res.config});
        this.shelfPreview.set(res.preview);
        this.shelfLoading.set(false);
      },
      error: () => {
        this.shelfLoading.set(false);
        this.toastr.error(translate('manage-landing-carousel.load-error'));
      },
    });
  }

  private loadCandidates(query: string, page: number, append: boolean): void {
    this.candidatesLoading.set(true);
    this.carouselService.getCandidates(query, page, CANDIDATE_PAGE_SIZE, 'carousel').subscribe({
      next: res => {
        this.pageNumber.set(res.pageNumber);
        this.totalCandidates.set(res.totalCount);
        this.candidates.update(existing => (append ? [...existing, ...res.items] : res.items));
        this.candidatesLoading.set(false);
      },
      error: () => {
        this.candidatesLoading.set(false);
        this.toastr.error(translate('manage-landing-carousel.load-error'));
      },
    });
  }
}
