import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import {RouterLink} from '@angular/router';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {TranslocoDirective, TranslocoService} from '@jsverse/transloco';
import {
  LandingCarouselService,
  PublicLandingShelfItem,
} from '../../_services/landing-carousel.service';
import type {
  ComiShelfThreeScene,
  ShelfCanvasLabels,
  ShelfMode,
} from './shelf-three-scene';

@Component({
  selector: 'app-landing-book-shelf',
  standalone: true,
  imports: [RouterLink, TranslocoDirective],
  templateUrl: './landing-book-shelf.component.html',
  styleUrl: './landing-book-shelf.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LandingBookShelfComponent implements OnInit {
  private readonly carouselService = inject(LandingCarouselService);
  private readonly transloco = inject(TranslocoService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly stageHost = viewChild<ElementRef<HTMLElement>>('shelfStage');

  protected readonly items = signal<PublicLandingShelfItem[]>([]);
  protected readonly activeIndex = signal(0);
  protected readonly mode = signal<ShelfMode>('browse');
  protected readonly webglReady = signal(false);
  protected readonly webglFailed = signal(false);
  protected readonly activeLang = signal<string>(this.transloco.getActiveLang() || 'vi');

  protected readonly activeItem = computed<PublicLandingShelfItem | null>(() => {
    const list = this.items();
    if (list.length === 0) return null;
    const idx = Math.min(Math.max(0, this.activeIndex()), list.length - 1);
    return list[idx];
  });
  protected readonly showSpinner = computed(() => !this.webglReady() && !this.webglFailed());

  private scene?: ComiShelfThreeScene;
  private mountObserver?: IntersectionObserver;
  private mountToken = 0;
  private destroyed = false;
  private mountRequested = false;

  constructor() {
    effect(() => {
      const host = this.stageHost()?.nativeElement ?? null;
      const list = this.items();
      if (!host || list.length === 0 || this.destroyed) {
        this.teardownScene();
        return;
      }
      this.observeForLazyMount(host);
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.teardownScene();
    });
  }

  ngOnInit(): void {
    this.transloco.langChanges$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(lang => {
        this.activeLang.set(lang);
        if (this.scene) {
          this.scene.updateLabels(this.buildLabels(lang));
        }
      });

    this.carouselService.getPublicShelfItems().subscribe({
      next: res => {
        const list = Array.isArray(res?.items) ? res.items : [];
        this.items.set(list);
        if (list.length > 0) {
          this.activeIndex.set(Math.floor((list.length - 1) / 2));
        }
      },
      error: () => {
        this.items.set([]);
      },
    });
  }

  protected formatPages(pages: number): string {
    const locale = this.activeLang() === 'en' ? 'en-US' : 'vi-VN';
    return pages > 0 ? pages.toLocaleString(locale) : '—';
  }

  protected selectFallbackBook(index: number): void {
    this.activeIndex.set(index);
  }

  private buildLabels(lang: string): ShelfCanvasLabels {
    const key = (k: string) => this.transloco.translate(`landing-page.shelf.${k}`, {}, lang);
    return {
      author: key('label-author'),
      unknownAuthor: key('unknown-author'),
      pages: key('label-pages'),
      pagesUnit: key('pages-unit'),
      noSummary: key('no-summary'),
      locale: lang === 'en' ? 'en-US' : 'vi-VN',
      canvasAria: key('canvas-aria'),
    };
  }

  private observeForLazyMount(host: HTMLElement): void {
    if (this.mountRequested || this.scene) return;
    if (typeof IntersectionObserver === 'undefined') {
      void this.mountScene(host);
      return;
    }
    this.mountObserver?.disconnect();
    this.mountObserver = new IntersectionObserver(
      entries => {
        if (entries.some(e => e.isIntersecting)) {
          this.mountObserver?.disconnect();
          this.mountObserver = undefined;
          void this.mountScene(host);
        }
      },
      {rootMargin: '420px 0px'},
    );
    this.mountObserver.observe(host);
  }

  private async mountScene(host: HTMLElement): Promise<void> {
    if (this.mountRequested || this.destroyed || !host.isConnected) return;
    this.mountRequested = true;
    const token = ++this.mountToken;

    try {
      if (typeof document !== 'undefined' && document.fonts?.ready) {
        await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 1200))]);
      }
      const mod = await import('./shelf-three-scene');
      if (token !== this.mountToken || this.destroyed || !host.isConnected) return;

      const list = this.items();
      if (list.length === 0) return;

      this.scene = new mod.ComiShelfThreeScene(host, {
        items: list,
        labels: this.buildLabels(this.activeLang()),
        initialIndex: this.activeIndex(),
        onActiveChange: idx => this.activeIndex.set(idx),
        onModeChange: m => this.mode.set(m),
        onReady: () => {
          this.webglReady.set(true);
          this.webglFailed.set(false);
        },
      });
    } catch {
      this.webglReady.set(false);
      this.webglFailed.set(true);
    }
  }

  private teardownScene(): void {
    this.mountToken++;
    this.mountRequested = false;
    this.mountObserver?.disconnect();
    this.mountObserver = undefined;
    if (this.scene) {
      this.scene.dispose();
      this.scene = undefined;
    }
    this.webglReady.set(false);
  }
}
