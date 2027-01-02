import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  NgZone,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import {RouterLink} from '@angular/router';
import {TranslocoDirective} from '@jsverse/transloco';
import {
  LandingCarouselService,
  PublicLandingCarouselItem,
} from '../../_services/landing-carousel.service';

interface DisplayCarouselCard extends PublicLandingCarouselItem {
  uid: string;
}

const MIN_SEAMLESS_CARDS = 10;
const AUTO_SCROLL_SPEED = 50; // design px/s, right -> left
const DRAG_CLICK_THRESHOLD = 6;

function roundedQuadPath(points: Array<[number, number]>, radius: number): string {
  let d = '';
  const n = points.length;
  for (let i = 0; i <= n; i++) {
    const c = points[i % n];
    const a = points[(i + n - 1) % n];
    const b = points[(i + 1) % n];
    const la = Math.hypot(a[0] - c[0], a[1] - c[1]) || 1;
    const lb = Math.hypot(b[0] - c[0], b[1] - c[1]) || 1;
    const k = Math.min(radius, la / 2, lb / 2);
    const p1x = c[0] + ((a[0] - c[0]) / la) * k;
    const p1y = c[1] + ((a[1] - c[1]) / la) * k;
    const p2x = c[0] + ((b[0] - c[0]) / lb) * k;
    const p2y = c[1] + ((b[1] - c[1]) / lb) * k;
    d += `${i ? 'L' : 'M'}${p1x.toFixed(1)} ${p1y.toFixed(1)}Q${c[0].toFixed(1)} ${c[1].toFixed(1)} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }
  return `path("${d}Z")`;
}

@Component({
  selector: 'app-landing-cover-carousel',
  standalone: true,
  imports: [RouterLink, TranslocoDirective],
  templateUrl: './landing-cover-carousel.component.html',
  styleUrl: './landing-cover-carousel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LandingCoverCarouselComponent implements OnInit, AfterViewInit {
  private readonly carouselService = inject(LandingCarouselService);
  private readonly ngZone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);

  private readonly trackRef = viewChild<ElementRef<HTMLElement>>('carouselTrack');

  protected readonly rawItems = signal<PublicLandingCarouselItem[]>([]);
  protected readonly coversRequested = signal(false);
  protected readonly displayCards = computed<DisplayCarouselCard[]>(() => {
    const source = this.rawItems();
    if (source.length === 0) return [];
    // Repeat whole cycles so no duplicate series wraps directly beside itself (e.g., 9 -> 18, not 10)
    const cycles = source.length === 1 ? MIN_SEAMLESS_CARDS : Math.ceil(MIN_SEAMLESS_CARDS / source.length);
    const targetCount = source.length * cycles;
    const cards: DisplayCarouselCard[] = [];
    for (let i = 0; i < targetCount; i++) {
      const item = source[i % source.length];
      cards.push({...item, uid: `${i}-${item.seriesId}`});
    }
    return cards;
  });

  private rafId: number | null = null;
  private observer?: IntersectionObserver;
  private resizeObserver?: ResizeObserver;
  private cleanupEvents?: () => void;
  private destroyed = false;
  private inViewport = true;
  private isHovered = false;
  private pageVisible = true;
  private reduceMotion = false;
  private offset = 0;
  private autoScrollPos = 0;
  private velocity = 0;
  private lastTime: number | null = null;
  private drag: {x: number; t: number; moved: number; pointerId: number; captured: boolean} | null = null;
  private suppressNextClick = false;
  private activeTrackEl: HTMLElement | null = null;

  constructor() {
    effect(() => {
      const cards = this.displayCards();
      const trackEl = this.trackRef()?.nativeElement ?? null;
      if (cards.length === 0 || !trackEl) {
        this.teardownLoop();
        return;
      }
      requestAnimationFrame(() => {
        if (!this.destroyed && trackEl.isConnected) {
          this.initTrack(trackEl);
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.teardownLoop();
    });
  }

  ngOnInit(): void {
    this.reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.pageVisible = typeof document === 'undefined' ? true : !document.hidden;

    this.carouselService.getPublicItems().subscribe({
      next: res => {
        this.rawItems.set(Array.isArray(res?.items) ? res.items : []);
      },
      error: () => {
        this.rawItems.set([]);
      },
    });
  }

  ngAfterViewInit(): void {
    const trackEl = this.trackRef()?.nativeElement;
    if (trackEl && this.displayCards().length > 0) {
      this.initTrack(trackEl);
    }
  }

  protected onCardClick(event: MouseEvent): void {
    if (this.suppressNextClick) {
      event.preventDefault();
      event.stopPropagation();
      this.suppressNextClick = false;
    }
  }

  private initTrack(trackEl: HTMLElement): void {
    if (this.activeTrackEl === trackEl && this.cleanupEvents) {
      this.layoutFrame(performance.now());
      this.ensureLoopState();
      return;
    }
    this.teardownLoop();
    this.activeTrackEl = trackEl;

    this.ngZone.runOutsideAngular(() => {
      const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        this.drag = {x: e.clientX, t: performance.now(), moved: 0, pointerId: e.pointerId, captured: false};
        this.velocity = 0;
        this.suppressNextClick = false;
      };

      const onPointerMove = (e: PointerEvent) => {
        if (!this.drag || e.pointerId !== this.drag.pointerId) return;
        const dx = e.clientX - this.drag.x;
        const now = performance.now();
        const dt = Math.max(1, now - this.drag.t);
        this.drag.moved += Math.abs(dx);
        if (!this.drag.captured && this.drag.moved >= 4) {
          this.drag.captured = true;
          try {
            trackEl.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic events
          }
          trackEl.classList.add('is-dragging');
        }
        this.offset -= dx;
        this.velocity = (-dx / dt) * 1000;
        this.drag.x = e.clientX;
        this.drag.t = now;
        if (this.reduceMotion) {
          this.layoutFrame(now);
        }
      };

      const endDrag = (e?: PointerEvent) => {
        if (!this.drag) return;
        if (e && e.pointerId !== this.drag.pointerId) return;
        if (this.drag.moved >= DRAG_CLICK_THRESHOLD) {
          this.suppressNextClick = true;
          setTimeout(() => {
            this.suppressNextClick = false;
          }, 80);
        }
        if (this.drag.captured) {
          try {
            trackEl.releasePointerCapture(this.drag.pointerId);
          } catch {
            // Ignore release errors
          }
        }
        trackEl.classList.remove('is-dragging');
        this.drag = null;
        this.ensureLoopState();
      };

      const onMouseEnter = () => {
        this.isHovered = true;
      };

      const onMouseLeave = () => {
        this.isHovered = false;
      };

      const onVisibilityChange = () => {
        this.pageVisible = !document.hidden;
        if (!this.pageVisible) {
          this.lastTime = null;
          this.stopRaf();
        } else {
          this.ensureLoopState();
        }
      };

      trackEl.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', endDrag);
      window.addEventListener('pointercancel', endDrag);
      trackEl.addEventListener('mouseenter', onMouseEnter);
      trackEl.addEventListener('mouseleave', onMouseLeave);
      document.addEventListener('visibilitychange', onVisibilityChange);

      if (typeof IntersectionObserver !== 'undefined') {
        this.inViewport = false;
        this.observer = new IntersectionObserver(
          entries => {
            this.inViewport = entries.some(entry => entry.isIntersecting);
            if (!this.inViewport) {
              this.lastTime = null;
              this.stopRaf();
            } else {
              this.coversRequested.set(true);
              this.ensureLoopState();
            }
          },
          {threshold: 0.02},
        );
        this.observer.observe(trackEl);
      } else {
        this.inViewport = true;
        this.coversRequested.set(true);
      }

      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this.layoutFrame(performance.now()));
        this.resizeObserver.observe(trackEl);
      }

      this.cleanupEvents = () => {
        trackEl.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', endDrag);
        window.removeEventListener('pointercancel', endDrag);
        trackEl.removeEventListener('mouseenter', onMouseEnter);
        trackEl.removeEventListener('mouseleave', onMouseLeave);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };

      this.layoutFrame(performance.now());
      this.ensureLoopState();
    });
  }

  private ensureLoopState(): void {
    if (this.destroyed || !this.activeTrackEl || !this.inViewport || !this.pageVisible) return;
    if (this.reduceMotion && !this.drag && Math.abs(this.velocity) <= 1) return;
    if (this.rafId !== null) return;
    this.lastTime = null;
    this.rafId = requestAnimationFrame(this.tick);
  }

  private stopRaf(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private teardownLoop(): void {
    this.stopRaf();
    this.observer?.disconnect();
    this.observer = undefined;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.cleanupEvents?.();
    this.cleanupEvents = undefined;
    this.activeTrackEl = null;
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (this.destroyed || !this.activeTrackEl || !this.inViewport || !this.pageVisible) return;

    this.layoutFrame(now);

    if (this.reduceMotion && !this.drag && Math.abs(this.velocity) <= 1) {
      return;
    }
    this.rafId = requestAnimationFrame(this.tick);
  };

  private layoutFrame(now: number): void {
    const wrap = this.activeTrackEl;
    if (!wrap) return;
    const cards = Array.from(wrap.querySelectorAll<HTMLElement>('.cr-cc-card'));
    const count = cards.length;
    if (count === 0) return;

    const dt = this.lastTime === null ? 0 : Math.max(0, Math.min(0.1, (now - this.lastTime) / 1000));
    this.lastTime = now;

    const rect = wrap.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    // Match CSS @media (max-width: 767px) using viewport width so scrollbar width never desyncs TS/CSS on 768px tablet
    const isMobile = window.innerWidth <= 767;
    // Scale mobile span to half-viewport so outer cards curve taller & slanted like desktop (avoid flat q < 0.45)
    const u = isMobile ? Math.min(rect.width / 600, 0.85) : Math.min(rect.width / 1440, 1.15);
    const cx = rect.width / 2;
    const span = isMobile ? cx : 706 * u;

    if (!this.drag) {
      if (Math.abs(this.velocity) > 1) {
        this.offset += this.velocity * dt;
        this.velocity *= Math.pow(0.05, dt);
      } else {
        this.velocity = 0;
      }
      if (!this.reduceMotion && !this.isHovered) {
        this.autoScrollPos += AUTO_SCROLL_SPEED * u * dt;
      }
    }

    const totalScroll = this.offset + this.autoScrollPos;
    const pitch = (isMobile ? 192 : 196) * u;
    const loopLen = pitch * count;
    const cy = rect.height / 2;
    const edgePad = loopLen > rect.width ? (loopLen - rect.width) / 2 : pitch * 2;
    const baseHeight = isMobile ? 252 : 280;
    const arcBoost = isMobile ? 96 : 92;
    const arcExp = isMobile ? 2.1 : 2.6;
    const cardHeightAt = (x: number) => {
      const q = Math.min(1.25, Math.abs(x - cx) / span);
      return (baseHeight + arcBoost * Math.pow(q, arcExp)) * u;
    };

    for (let i = 0; i < count; i++) {
      const xl0 = (((i * pitch - totalScroll) % loopLen) + loopLen) % loopLen - edgePad;
      const tt = xl0 - cx;
      const spread = isMobile ? 0.1 : 0.083;
      const x = cx + tt * (1 + spread * (tt / span) * (tt / span));
      const d = Math.min(1.2, Math.abs(x - cx) / span);
      const w = (170 + (isMobile ? 36 : 48) * d * d) * u;
      const hl = cardHeightAt(x - w / 2);
      const hr = cardHeightAt(x + w / 2);
      const hm = Math.max(hl, hr);
      const yc = cy - (isMobile ? 10 : 12) * d * d * u;
      const el = cards[i];

      el.style.width = `${w.toFixed(1)}px`;
      el.style.height = `${hm.toFixed(1)}px`;
      el.style.transform = `translate(${(x - w / 2).toFixed(2)}px, ${(yc - hm / 2).toFixed(2)}px)`;
      el.style.clipPath = roundedQuadPath(
        [
          [0, (hm - hl) / 2],
          [w, (hm - hr) / 2],
          [w, (hm + hr) / 2],
          [0, (hm + hl) / 2],
        ],
        15 * u,
      );
      el.style.setProperty('--cc-pad-left', `${(10 * u).toFixed(1)}px`);
      // Clear the trapezoid bottom slope across full-width title badges on the left side of the arc
      const padLeft = 10 * u;
      const slopeRatio = w > 0 ? Math.max(0.45, Math.min(0.95, (w - padLeft) / w)) : 0.9;
      const leftSlopeClearance = Math.max(0, ((hl - hr) / 2) * slopeRatio);
      el.style.setProperty('--cc-pad-bottom', `${((hm - hl) / 2 + leftSlopeClearance + padLeft).toFixed(1)}px`);
    }
  }
}
