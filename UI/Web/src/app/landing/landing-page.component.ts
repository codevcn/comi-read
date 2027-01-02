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
import {TranslocoDirective, TranslocoService} from '@jsverse/transloco';
import gsap from 'gsap';
import type {ScrollTrigger} from 'gsap/ScrollTrigger';
import {SettingsService} from '../admin/settings.service';
import {NavService} from '../_services/nav.service';
import {AccountService} from '../_services/account.service';
import {LandingCarouselService} from '../_services/landing-carousel.service';
import type {ComiHeroThreeScene} from '../shared/three/hero-three-scene';
import {LandingCoverCarouselComponent} from './landing-cover-carousel/landing-cover-carousel.component';
import {LandingBookShelfComponent} from './landing-book-shelf/landing-book-shelf.component';

type LandingLang = 'vi' | 'en';
type PlatformId = 'windows' | 'macos' | 'linux';

export interface PlatformDownload {
  id: PlatformId;
  name: string;
  available: boolean;
  metaKey: string;
  version?: string;
  url?: string;
  filename?: string;
}

export interface ShowcaseVolume {
  id: string;
  image: string;
  tagKey?: string;
  tagText?: string;
  titleKey?: string;
  titleText?: string;
  metaKey?: string;
  pageKey?: string;
  pages?: number;
  progress?: number;
}

export const DESKTOP_CLIENT_VERSION = 'v0.4.2';
export const INSTALLER_FILENAME = `ComiRead-Setup-${DESKTOP_CLIENT_VERSION.replace(/^v/, '')}.exe`;
export const GITHUB_REPO_URL = 'https://github.com/codevcn/comi-read';
export const INSTALLER_DOWNLOAD_URL = `${GITHUB_REPO_URL}/releases/download/${DESKTOP_CLIENT_VERSION}/${INSTALLER_FILENAME}`;
export const PRIVACY_URL = `${GITHUB_REPO_URL}/blob/main/PRIVACY.md`;
export const SECURITY_URL = `${GITHUB_REPO_URL}/blob/main/SECURITY.md`;
export const LICENSE_URL = `${GITHUB_REPO_URL}/blob/main/LICENSE`;

const LANG_STORAGE_KEY = 'comi-landing-lang';
const WORDMARK_PULSE_INTERVAL_S = 3;
const WORDMARK_BASE_COLOR = 'rgba(239, 239, 239, 0.14)';
const WORDMARK_ACCENT_COLOR = '#4ac694';

const PLATFORM_DOWNLOADS: PlatformDownload[] = [
  {
    id: 'windows',
    name: 'Windows',
    available: true,
    metaKey: 'upload.os-windows-meta',
    version: DESKTOP_CLIENT_VERSION,
    url: INSTALLER_DOWNLOAD_URL,
    filename: INSTALLER_FILENAME,
  },
  {
    id: 'macos',
    name: 'macOS',
    available: false,
    metaKey: 'upload.os-coming-soon',
  },
  {
    id: 'linux',
    name: 'Linux',
    available: false,
    metaKey: 'upload.os-coming-soon',
  },
];

const SHOWCASE_VOLUMES: ShowcaseVolume[] = [
  {
    id: 'webtoon',
    image: 'assets/images/landing/cover-webtoon.webp?v=2',
    tagKey: 'hero.vol-2-tag',
    titleKey: 'hero.vol-2-title',
    metaKey: 'hero.vol-2-meta',
    pageKey: 'hero.vol-2-page',
    progress: 45,
  },
  {
    id: 'manga',
    image: 'assets/images/landing/cover-manga.webp?v=2',
    tagKey: 'hero.vol-1-tag',
    titleKey: 'hero.vol-1-title',
    metaKey: 'hero.vol-1-meta',
    pageKey: 'hero.vol-1-page',
    progress: 100,
  },
  {
    id: 'novel',
    image: 'assets/images/landing/cover-novel.webp?v=2',
    tagKey: 'hero.vol-3-tag',
    titleKey: 'hero.vol-3-title',
    metaKey: 'hero.vol-3-meta',
    pageKey: 'hero.vol-3-page',
    progress: 100,
  },
];

const MARQUEE_WORDS: Record<LandingLang, readonly string[]> = {
  vi: ['MANGA', 'WEBTOON', 'COMIC', 'TIỂU THUYẾT NHẸ', 'ĐỌC CHUNG', 'KỆ RIÊNG', 'TỰ ĐĂNG TẢI', 'ĐÁNH DẤU TRANG', 'BỘ SƯU TẬP'],
  en: ['MANGA', 'WEBTOON', 'COMIC', 'LIGHT NOVEL', 'SHARED SHELVES', 'PERSONAL SHELF', 'OPEN UPLOAD', 'BOOKMARKS', 'COLLECTIONS'],
};

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

@Component({
  selector: 'app-landing-page',
  standalone: true,
  imports: [RouterLink, TranslocoDirective, LandingCoverCarouselComponent, LandingBookShelfComponent],
  templateUrl: './landing-page.component.html',
  styleUrl: './landing-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LandingPageComponent implements OnInit {
  private readonly navService = inject(NavService);
  private readonly settingsService = inject(SettingsService);
  private readonly translocoService = inject(TranslocoService);
  private readonly accountService = inject(AccountService);
  private readonly landingCarouselService = inject(LandingCarouselService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly scrollRoot = viewChild<ElementRef<HTMLElement>>('scrollRoot');
  private readonly threeHost = viewChild<ElementRef<HTMLElement>>('threeHost');
  private readonly heroPin = viewChild<ElementRef<HTMLElement>>('heroPin');

  readonly clientVersion = DESKTOP_CLIENT_VERSION;
  readonly githubUrl = GITHUB_REPO_URL;
  readonly privacyUrl = PRIVACY_URL;
  readonly securityUrl = SECURITY_URL;
  readonly licenseUrl = LICENSE_URL;
  readonly platforms = PLATFORM_DOWNLOADS;

  readonly registrationEnabled = signal<boolean | null>(null);
  readonly activeLang = signal<LandingLang>(this.resolveInitialLang());
  readonly mobileMenuOpen = signal(false);
  readonly activeVolumeIndex = signal<number>(1);
  readonly scrolled = signal(false);
  readonly webglReady = signal(false);

  readonly volumes = signal<ShowcaseVolume[]>(SHOWCASE_VOLUMES);
  readonly activeVolume = computed(() => {
    const list = this.volumes();
    const idx = Math.min(Math.max(0, this.activeVolumeIndex()), Math.max(0, list.length - 1));
    return list[idx] ?? SHOWCASE_VOLUMES[0];
  });
  readonly activeBarScale = computed(() => {
    const list = this.volumes();
    const vol = this.activeVolume();
    if (vol.progress !== undefined) return vol.progress / 100;
    return list.length > 0 ? (this.activeVolumeIndex() + 1) / list.length : 1;
  });
  readonly marqueeItems = computed(() => MARQUEE_WORDS[this.activeLang()]);
  readonly footerLetters = ['C', 'O', 'M', 'I', ' ', 'R', 'E', 'A', 'D'] as const;
  readonly spectrumBars = Array.from({length: 18}, (_, i) => ({
    idx: i,
    level: (0.28 + ((i * 37 + 19) % 68) / 100).toFixed(2),
    delay: `${(-i * 0.19).toFixed(2)}s`,
    peak: i % 5 === 2,
  }));

  private mm?: gsap.MatchMedia;
  private mainResizeObserver?: ResizeObserver;
  private scrollRefreshTimer?: ReturnType<typeof setTimeout>;
  private lastMainHeight = 0;
  private threeScene?: ComiHeroThreeScene;
  private footerPointerCleanup?: () => void;
  private wordmarkPulseCall?: gsap.core.Tween;
  private wordmarkPulseObserver?: IntersectionObserver;
  private wordmarkPulseTl?: gsap.core.Timeline;
  private wordmarkVisibilityCleanup?: () => void;
  private hoveredWordmarkChar: HTMLElement | null = null;
  private pulsedWordmarkChar: HTMLElement | null = null;
  private lastWordmarkPulseIndex = -1;
  private readonly wordmarkHoverTweens = new WeakMap<HTMLElement, gsap.core.Tween[]>();
  private threeMountToken = 0;
  private motionInitialized = false;
  private destroyed = false;
  private isMobileViewport = false;

  constructor() {
    this.navService.hideNavBar();
    this.navService.hideSideNav();

    // Wait until *transloco actually stamps #scrollRoot into the DOM
    effect(() => {
      const rootEl = this.scrollRoot()?.nativeElement;
      if (!rootEl || this.motionInitialized || this.destroyed) return;
      this.motionInitialized = true;
      // Give the translated hero a frame to paint before loading scroll effects.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (this.destroyed || !rootEl.isConnected) return;
        void import('gsap/ScrollTrigger').then(({ScrollTrigger}) => {
          if (this.destroyed || !rootEl.isConnected) return;
          gsap.registerPlugin(ScrollTrigger);
          this.setupMotion(rootEl, ScrollTrigger);
        }, () => {
          // The landing page remains usable with its static styles.
        });
      }));
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.scrollRefreshTimer);
      this.mainResizeObserver?.disconnect();
      this.mainResizeObserver = undefined;
      this.stopWordmarkAutoPulse();
      this.footerPointerCleanup?.();
      this.destroyThreeScene();
      this.mm?.revert();
    });
  }

  ngOnInit(): void {
    this.translocoService.setActiveLang(this.activeLang());

    this.settingsService.getRegistrationStatus().subscribe({
      next: status => this.registrationEnabled.set(Boolean(status.enabled)),
      error: () => this.registrationEnabled.set(false),
    });

    this.landingCarouselService.getPublicHeroItems().subscribe({
      next: res => {
        const items = Array.isArray(res?.items) ? res.items : [];
        if (items.length === 0) return;
        const mapped: ShowcaseVolume[] = items.map(item => ({
          id: `hero-${item.seriesId}`,
          image: item.coverUrl,
          tagText: item.formatLabel,
          titleText: item.name,
          pages: item.pages,
        }));
        this.volumes.set(mapped);
        const clampedIdx = Math.min(this.activeVolumeIndex(), mapped.length - 1);
        this.activeVolumeIndex.set(clampedIdx);
        this.threeScene?.setCoverUrls(mapped.map(v => v.image));
        this.threeScene?.setActiveVolume(clampedIdx);
        const barFill = this.scrollRoot()?.nativeElement.querySelector<HTMLElement>('.cr-sample-bar-fill');
        if (barFill) {
          gsap.set(barFill, {scaleX: this.activeBarScale(), transformOrigin: 'left center'});
        }
      },
      error: () => {
        // Keep bundled fallback showcase volumes if API is unavailable
      },
    });
  }

  switchLanguage(lang: LandingLang): void {
    if (this.activeLang() === lang) return;
    this.activeLang.set(lang);
    this.translocoService.setActiveLang(lang);
    try {
      localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // Ignore storage failures in restricted browsing contexts
    }
    this.mobileMenuOpen.set(false);
  }

  toggleMobileMenu(): void {
    this.mobileMenuOpen.update(v => !v);
  }

  scrollToSection(sectionId: string, event: Event): void {
    event.preventDefault();
    this.mobileMenuOpen.set(false);
    const root = this.scrollRoot()?.nativeElement;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(`#${sectionId}`);
    if (!target) return;
    target.scrollIntoView({behavior: this.prefersReducedMotion() ? 'auto' : 'smooth', block: 'start'});
  }

  onScroll(): void {
    const root = this.scrollRoot()?.nativeElement;
    if (!root) return;
    this.scrolled.set(root.scrollTop > 36);
  }

  selectVolume(index: number): void {
    if (this.activeVolumeIndex() === index) return;
    this.activeVolumeIndex.set(index);
    this.threeScene?.setActiveVolume(index);

    const root = this.scrollRoot()?.nativeElement;
    if (!root) return;

    const barFill = root.querySelector<HTMLElement>('.cr-sample-bar-fill');
    if (barFill) {
      gsap.to(barFill, {
        scaleX: this.activeBarScale(),
        duration: this.prefersReducedMotion() ? 0 : 0.45,
        ease: 'power3.out',
        overwrite: 'auto',
      });
    }

    if (this.isMobileViewport) {
      this.animateMobileDeck(index, this.prefersReducedMotion());
    }
  }

  onWordmarkCharEnter(event: MouseEvent): void {
    if (this.prefersReducedMotion() || this.isMobileViewport) return;
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    this.hoveredWordmarkChar = el;
    this.killHoverTweens(el);
    if (this.pulsedWordmarkChar === el) {
      this.wordmarkPulseTl?.kill();
      this.wordmarkPulseTl = undefined;
      this.pulsedWordmarkChar = null;
    }
    const lean = Math.random() > 0.5 ? 5 : -5;
    this.wordmarkHoverTweens.set(el, [
      gsap.to(el, {
        y: -16,
        scale: 1.09,
        rotation: lean,
        duration: 0.28,
        ease: 'back.out(2.2)',
      }),
      gsap.to(el, {
        color: WORDMARK_ACCENT_COLOR,
        duration: 0.22,
        ease: 'power2.out',
      }),
    ]);
  }

  onWordmarkCharLeave(event: MouseEvent): void {
    if (this.prefersReducedMotion() || this.isMobileViewport) return;
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    if (this.hoveredWordmarkChar === el) {
      this.hoveredWordmarkChar = null;
    }
    this.killHoverTweens(el);
    this.wordmarkHoverTweens.set(el, [
      gsap.to(el, {
        y: 0,
        scale: 1,
        rotation: 0,
        duration: 0.55,
        ease: 'elastic.out(1, 0.45)',
      }),
      gsap.to(el, {
        color: WORDMARK_BASE_COLOR,
        duration: 0.38,
        ease: 'power2.out',
      }),
    ]);
  }

  private async mountThreeScene(quality: 'desktop' | 'mobile' = 'desktop'): Promise<void> {
    const host = this.threeHost()?.nativeElement;
    if (!host) return;
    const token = ++this.threeMountToken;
    try {
      const mod = await import('../shared/three/hero-three-scene');
      if (token !== this.threeMountToken || this.destroyed || !host.isConnected) return;
      this.threeScene?.dispose();
      this.threeScene = new mod.ComiHeroThreeScene(host, {
        coverUrls: this.volumes().map(v => v.image),
        initialActiveIndex: this.activeVolumeIndex(),
        quality,
      });
      this.webglReady.set(true);
    } catch {
      // Graceful fallback to atmospheric CSS + static/deck visuals if WebGL is unavailable
      this.webglReady.set(false);
    }
  }

  private destroyThreeScene(): void {
    this.threeMountToken++;
    if (this.threeScene) {
      this.threeScene.dispose();
      this.threeScene = undefined;
    }
    this.webglReady.set(false);
  }

  private applyHeroPresentation(progress: number): void {
    const pin = this.heroPin()?.nativeElement;
    if (!pin) return;
    const p = Math.max(0, Math.min(1, progress));
    const centering = smoothstep(0.08, 0.38, p);
    const retreat = smoothstep(0.38, 0.72, p);
    const framing = smoothstep(0.72, 1.0, p);
    const uiFade = 1 - smoothstep(0.14, 0.44, p);
    const notesFade = 1 - smoothstep(0.32, 0.62, p);

    pin.style.setProperty('--frame-inset', `${(framing * 24).toFixed(2)}px`);
    pin.style.setProperty('--frame-top-inset', `${(framing * 84).toFixed(2)}px`);
    pin.style.setProperty('--frame-radius', `${(framing * 22).toFixed(2)}px`);
    pin.style.setProperty('--frame-border-alpha', (framing * 0.55).toFixed(3));
    pin.style.setProperty('--scene-scale', (1 - framing * 0.04).toFixed(4));
    pin.style.setProperty('--hero-ui-opacity', uiFade.toFixed(3));
    pin.style.setProperty('--hero-scrim-opacity', (1 - smoothstep(0.16, 0.54, p) * 0.85).toFixed(3));
    pin.style.setProperty('--hero-ui-shift', `${(-smoothstep(0.12, 0.46, p) * 28).toFixed(2)}px`);
    pin.style.setProperty('--hero-notes-opacity', notesFade.toFixed(3));
    pin.style.setProperty('--hero-ui-events', uiFade > 0.12 ? 'auto' : 'none');

    this.threeScene?.setPresentation({progress: p, centering, retreat, framing});
  }

  private resetHeroPresentation(): void {
    const pin = this.heroPin()?.nativeElement;
    if (!pin) return;
    ['--frame-inset', '--frame-top-inset', '--frame-radius', '--frame-border-alpha', '--scene-scale', '--hero-ui-opacity', '--hero-scrim-opacity', '--hero-ui-shift', '--hero-notes-opacity', '--hero-ui-events'].forEach(prop => {
      pin.style.removeProperty(prop);
    });
  }

  private animateMobileDeck(activeIndex: number, instant = false): void {
    const root = this.scrollRoot()?.nativeElement;
    if (!root) return;
    const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-mobile-card]'));
    cards.forEach((card, i) => {
      const delta = i - activeIndex;
      const x = delta === 0 ? 0 : delta === -1 || delta === 2 ? -76 : 76;
      const y = delta === 0 ? 0 : 18;
      const rotation = delta === 0 ? 0 : delta === -1 || delta === 2 ? -9.5 : 9.5;
      const scale = delta === 0 ? 1 : 0.86;
      const zIndex = delta === 0 ? 3 : delta === -1 || delta === 2 ? 2 : 1;
      gsap.set(card, {zIndex});
      gsap.to(card, {
        x, y, rotation, scale,
        duration: instant ? 0 : 0.48,
        ease: 'power3.out',
        overwrite: 'auto',
      });
    });
  }

  private resolveInitialLang(): LandingLang {
    try {
      const stored = localStorage.getItem(LANG_STORAGE_KEY);
      if (stored === 'vi' || stored === 'en') return stored;
    } catch {
      // Ignore storage access errors
    }
    const active = (this.translocoService.getActiveLang() || '').toLowerCase();
    return active.startsWith('en') ? 'en' : 'vi';
  }

  private prefersReducedMotion(): boolean {
    const userDisabled = this.accountService.userPreferences()?.noTransitions ?? false;
    return userDisabled || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private setupMotion(root: HTMLElement, scrollTrigger: typeof ScrollTrigger): void {
    this.mm = gsap.matchMedia();
    const userNoMotion = this.accountService.userPreferences()?.noTransitions ?? false;

    this.mm.add(
      {
        isDesktop: '(min-width: 1024px)',
        isTablet: '(min-width: 768px) and (max-width: 1023px)',
        isMobile: '(max-width: 767px)',
        reduceMotion: '(prefers-reduced-motion: reduce)',
      },
      context => {
        const {isDesktop, isTablet, isMobile, reduceMotion} = context.conditions ?? {};
        this.isMobileViewport = Boolean(isMobile);

        const barFill = root.querySelector<HTMLElement>('.cr-sample-bar-fill');
        if (barFill) {
          gsap.set(barFill, {scaleX: this.activeBarScale(), transformOrigin: 'left center'});
        }

        if (reduceMotion || userNoMotion) {
          this.stopWordmarkAutoPulse();
          this.destroyThreeScene();
          this.resetHeroPresentation();
          gsap.set('[data-reveal], .cr-draw-rule, [data-footer-col], .cr-wm-char, .cr-footer-curtain-rule', {
            autoAlpha: 1,
            clearProps: 'transform,clipPath',
          });
          gsap.set('.cr-draw-rule, .cr-footer-curtain-rule', {scaleX: 1});
          this.animateMobileDeck(this.activeVolumeIndex(), true);
          return;
        }

        // Scroll progress bar inside sticky header
        const progressEl = root.querySelector('.cr-scroll-progress');
        if (progressEl) {
          gsap.set(progressEl, {scaleX: 0, transformOrigin: 'left center'});
          gsap.to(progressEl, {
            scaleX: 1,
            ease: 'none',
            scrollTrigger: {
              trigger: root.querySelector('.cr-landing-main') ?? root,
              scroller: root,
              start: 'top top',
              end: 'bottom bottom',
              scrub: isMobile ? true : 0.14,
            },
          });
        }

        // Desktop / Tablet: Three.js 3D reading room + Pinned 3-phase Scroll Storytelling
        if (isDesktop || isTablet) {
          this.applyHeroPresentation(0);
          void this.mountThreeScene('desktop');

          const storyEl = root.querySelector<HTMLElement>('.cr-hero-story');
          if (storyEl) {
            scrollTrigger.create({
              trigger: storyEl,
              scroller: root,
              start: 'top top',
              end: 'bottom bottom',
              scrub: true,
              onUpdate: self => this.applyHeroPresentation(self.progress),
            });
          }
        } else {
          // Mobile: lightweight 3D reading room (6 volumes, 12 pages, 64 dust, dpr <= 1.25, no 225vh pin)
          this.resetHeroPresentation();
          void this.mountThreeScene('mobile');

          const storyEl = root.querySelector<HTMLElement>('.cr-hero-story');
          if (storyEl) {
            scrollTrigger.create({
              trigger: storyEl,
              scroller: root,
              start: 'top top',
              end: 'bottom top',
              scrub: true,
              onUpdate: self => {
                this.threeScene?.setPresentation({
                  progress: self.progress,
                  centering: self.progress * 0.25,
                  retreat: self.progress * 0.85,
                  framing: 0,
                });
              },
            });
          }

          this.animateMobileDeck(this.activeVolumeIndex(), true);
        }

        // Counter-scrolling kinetic reading marquee band
        const trackA = root.querySelector<HTMLElement>('.cr-marquee-track-a');
        const trackB = root.querySelector<HTMLElement>('.cr-marquee-track-b');
        const marqueeBand = root.querySelector<HTMLElement>('.cr-marquee-band');
        if (marqueeBand && trackA && trackB) {
          gsap.fromTo(
            trackA,
            {xPercent: 0},
            {
              xPercent: isMobile ? -18 : -28,
              ease: 'none',
              scrollTrigger: {
                trigger: marqueeBand,
                scroller: root,
                start: 'top bottom',
                end: 'bottom top',
                scrub: isMobile ? true : 0.4,
              },
            }
          );
          gsap.fromTo(
            trackB,
            {xPercent: isMobile ? -18 : -26},
            {
              xPercent: 0,
              ease: 'none',
              scrollTrigger: {
                trigger: marqueeBand,
                scroller: root,
                start: 'top bottom',
                end: 'bottom top',
                scrub: isMobile ? true : 0.4,
              },
            }
          );
        }

        // Accent rule sweeps
        root.querySelectorAll<HTMLElement>('.cr-draw-rule').forEach(rule => {
          gsap.fromTo(
            rule,
            {scaleX: 0, transformOrigin: 'left center'},
            {
              scaleX: 1,
              duration: isMobile ? 0.45 : 0.72,
              ease: 'power3.out',
              scrollTrigger: {
                trigger: rule,
                scroller: root,
                start: 'top 90%',
                once: true,
              },
            }
          );
        });

        // Batch section reveals
        const viewportBottom = root.getBoundingClientRect().bottom;
        const revealEls = Array.from(root.querySelectorAll('[data-reveal]'))
          .filter(el => el.getBoundingClientRect().top >= viewportBottom);
        if (revealEls.length) {
          gsap.set(revealEls, {autoAlpha: 0, y: isMobile ? 14 : isTablet ? 20 : 26});
          scrollTrigger.batch(revealEls, {
            scroller: root,
            start: isMobile ? 'top 93%' : 'top 86%',
            once: true,
            batchMax: isMobile ? 2 : 4,
            interval: 0.08,
            onEnter: batch => {
              gsap.to(batch, {
                autoAlpha: 1,
                y: 0,
                duration: isMobile ? 0.36 : isTablet ? 0.48 : 0.62,
                stagger: isMobile ? 0.05 : 0.08,
                ease: 'power3.out',
                overwrite: true,
                clearProps: 'transform,opacity,visibility',
              });
            },
          });
        }

        // Gentle stagger for upload flow steps
        const flowSteps = root.querySelectorAll('.cr-flow-step');
        if (flowSteps.length) {
          gsap.from(flowSteps, {
            autoAlpha: 0,
            x: isMobile ? 0 : -12,
            duration: isMobile ? 0.32 : 0.48,
            stagger: 0.1,
            ease: 'power2.out',
            clearProps: 'transform,opacity,visibility',
            scrollTrigger: {
              trigger: root.querySelector('.cr-upload-flow'),
              scroller: root,
              start: 'top 88%',
              once: true,
            },
          });
        }

        // Footer Living Colophon Choreography (Curtain Rule + Elastic Mascot + Rotating Stamp + Letter Wave)
        const footerEl = root.querySelector<HTMLElement>('.cr-footer');
        if (footerEl) {
          const curtainRule = footerEl.querySelector<HTMLElement>('.cr-footer-curtain-rule');
          if (curtainRule) {
            gsap.fromTo(
              curtainRule,
              {scaleX: 0, transformOrigin: 'center center'},
              {
                scaleX: 1,
                duration: isMobile ? 0.55 : 0.9,
                ease: 'expo.out',
                scrollTrigger: {trigger: footerEl, scroller: root, start: 'top 92%', once: true},
              }
            );
          }

          const footerCols = footerEl.querySelectorAll<HTMLElement>('[data-footer-col]');
          if (footerCols.length) {
            gsap.from(footerCols, {
              y: isMobile ? 16 : 28,
              autoAlpha: 0,
              duration: isMobile ? 0.4 : 0.62,
              stagger: 0.08,
              ease: 'power3.out',
              clearProps: 'transform,opacity,visibility',
              scrollTrigger: {trigger: footerEl, scroller: root, start: 'top 90%', once: true},
            });
          }

          const footerLogo = footerEl.querySelector<HTMLElement>('.cr-footer-logo');
          if (footerLogo) {
            gsap.from(footerLogo, {
              scale: 0.45,
              rotation: -24,
              duration: 0.78,
              ease: 'back.out(2.2)',
              clearProps: 'transform',
              scrollTrigger: {trigger: footerEl, scroller: root, start: 'top 88%', once: true},
            });

            if (isDesktop) {
              const xTo = gsap.quickTo(footerLogo, 'x', {duration: 0.35, ease: 'power3.out'});
              const yTo = gsap.quickTo(footerLogo, 'y', {duration: 0.35, ease: 'power3.out'});
              const rotTo = gsap.quickTo(footerLogo, 'rotation', {duration: 0.4, ease: 'power3.out'});
              const lockup = footerEl.querySelector<HTMLElement>('.cr-footer-logo-lockup');
              if (lockup) {
                const onMove = (e: MouseEvent) => {
                  const rect = lockup.getBoundingClientRect();
                  const nx = (e.clientX - rect.left) / rect.width - 0.5;
                  const ny = (e.clientY - rect.top) / rect.height - 0.5;
                  xTo(nx * 16);
                  yTo(ny * 10);
                  rotTo(nx * 18);
                };
                const onLeave = () => {
                  xTo(0);
                  yTo(0);
                  rotTo(0);
                };
                lockup.addEventListener('mousemove', onMove, {passive: true});
                lockup.addEventListener('mouseleave', onLeave);
                this.footerPointerCleanup = () => {
                  lockup.removeEventListener('mousemove', onMove);
                  lockup.removeEventListener('mouseleave', onLeave);
                };
              }
            }
          }

          const stampRing = footerEl.querySelector<HTMLElement>('.cr-stamp-ring');
          if (stampRing) {
            gsap.fromTo(
              stampRing,
              {rotation: 0},
              {
                rotation: 180,
                ease: 'none',
                scrollTrigger: {trigger: footerEl, scroller: root, start: 'top bottom', end: 'bottom bottom', scrub: isMobile ? true : 0.4},
              }
            );
          }

          const wmChars = footerEl.querySelectorAll<HTMLElement>('.cr-wm-char');
          if (wmChars.length) {
            gsap.fromTo(
              wmChars,
              {
                yPercent: 118,
                rotation: i => (i % 2 === 0 ? -9 : 9),
                skewY: isMobile ? 4 : 9,
                autoAlpha: 0.08,
              },
              {
                yPercent: 0,
                rotation: 0,
                skewY: 0,
                autoAlpha: 1,
                ease: 'power3.out',
                stagger: {each: 0.055, from: 'center'},
                scrollTrigger: {
                  trigger: footerEl.querySelector('.cr-footer-wordmark-wrap') ?? footerEl,
                  scroller: root,
                  start: 'top 99%',
                  end: 'bottom bottom',
                  scrub: isMobile ? true : 0.55,
                },
              }
            );
            this.setupWordmarkAutoPulse(root, footerEl, wmChars, Boolean(isMobile));
          }
        }

        return () => {
          this.stopWordmarkAutoPulse();
          this.footerPointerCleanup?.();
          this.footerPointerCleanup = undefined;
          this.destroyThreeScene();
          this.resetHeroPresentation();
        };
      },
      root
    );

    this.observeMainHeightForScrollTrigger(root, scrollTrigger);
    requestAnimationFrame(() => {
      if (!this.destroyed) scrollTrigger.refresh();
    });
  }

  private observeMainHeightForScrollTrigger(root: HTMLElement, scrollTrigger: typeof ScrollTrigger): void {
    this.mainResizeObserver?.disconnect();
    const mainEl = root.querySelector<HTMLElement>('.cr-landing-main');
    if (!mainEl || typeof ResizeObserver === 'undefined') return;

    this.lastMainHeight = mainEl.scrollHeight;
    this.mainResizeObserver = new ResizeObserver(() => {
      if (this.destroyed) return;
      const nextHeight = mainEl.scrollHeight;
      if (Math.abs(nextHeight - this.lastMainHeight) < 2) return;
      this.lastMainHeight = nextHeight;
      clearTimeout(this.scrollRefreshTimer);
      this.scrollRefreshTimer = setTimeout(() => {
        if (!this.destroyed) {
          scrollTrigger.refresh();
        }
      }, 120);
    });
    this.mainResizeObserver.observe(mainEl);
  }

  private killHoverTweens(el: HTMLElement): void {
    const prev = this.wordmarkHoverTweens.get(el);
    if (!prev) return;
    prev.forEach(tween => tween.kill());
    this.wordmarkHoverTweens.delete(el);
  }

  private resetWordmarkChar(el: HTMLElement): void {
    if (this.destroyed || el === this.hoveredWordmarkChar) return;
    gsap.set(el, {
      y: 0,
      scale: 1,
      rotation: 0,
      clearProps: 'color',
    });
  }

  private setupWordmarkAutoPulse(
    root: HTMLElement,
    footerEl: HTMLElement,
    wmChars: NodeListOf<HTMLElement>,
    isMobile: boolean
  ): void {
    this.stopWordmarkAutoPulse();
    const chars = Array.from(wmChars);
    if (!chars.length) return;

    let isVisible = false;

    const pauseScheduler = () => {
      this.wordmarkPulseCall?.kill();
      this.wordmarkPulseCall = undefined;
    };

    const runAndReschedule = () => {
      this.wordmarkPulseCall = undefined;
      if (this.destroyed || !isVisible || document.hidden || this.prefersReducedMotion()) return;

      const candidates = chars
        .map((el, idx) => ({el, idx}))
        .filter(item => item.el !== this.hoveredWordmarkChar);
      if (candidates.length) {
        const nonRepeating =
          candidates.length > 1
            ? candidates.filter(item => item.idx !== this.lastWordmarkPulseIndex)
            : candidates;
        const picked = nonRepeating[Math.floor(Math.random() * nonRepeating.length)];
        this.lastWordmarkPulseIndex = picked.idx;

        if (this.wordmarkPulseTl) {
          const prevEl = this.pulsedWordmarkChar;
          this.wordmarkPulseTl.kill();
          this.wordmarkPulseTl = undefined;
          if (prevEl) this.resetWordmarkChar(prevEl);
        }

        this.pulsedWordmarkChar = picked.el;
        const lean = Math.random() > 0.5 ? 5 : -5;
        const lift = isMobile ? -10 : -16;
        const scale = isMobile ? 1.07 : 1.09;

        const tl = gsap.timeline({
          onComplete: () => {
            if (this.wordmarkPulseTl === tl) {
              this.wordmarkPulseTl = undefined;
              this.pulsedWordmarkChar = null;
            }
          },
        });
        tl.to(
          picked.el,
          {
            y: lift,
            scale,
            rotation: lean,
            duration: 0.28,
            ease: 'back.out(2.2)',
          },
          0
        )
          .to(
            picked.el,
            {
              color: WORDMARK_ACCENT_COLOR,
              duration: 0.22,
              ease: 'power2.out',
            },
            0
          )
          .to(
            picked.el,
            {
              y: 0,
              scale: 1,
              rotation: 0,
              duration: 0.62,
              ease: 'elastic.out(1, 0.45)',
            },
            0.46
          )
          .to(
            picked.el,
            {
              color: WORDMARK_BASE_COLOR,
              duration: 0.42,
              ease: 'power2.out',
            },
            0.46
          );
        this.wordmarkPulseTl = tl;
      }

      // Use GSAP's ticker clock so auto-pulse stays in lockstep with tween playback under throttled rAF
      this.wordmarkPulseCall = gsap.delayedCall(WORDMARK_PULSE_INTERVAL_S, runAndReschedule);
    };

    const startScheduler = () => {
      if (this.wordmarkPulseCall || this.destroyed || !isVisible || document.hidden) return;
      this.wordmarkPulseCall = gsap.delayedCall(WORDMARK_PULSE_INTERVAL_S, runAndReschedule);
    };

    const target = footerEl.querySelector<HTMLElement>('.cr-footer-wordmark-wrap') ?? footerEl;
    if (typeof IntersectionObserver !== 'undefined') {
      this.wordmarkPulseObserver = new IntersectionObserver(
        entries => {
          isVisible = entries.some(entry => entry.isIntersecting);
          if (isVisible) {
            startScheduler();
          } else {
            pauseScheduler();
          }
        },
        {root, threshold: 0.05}
      );
      this.wordmarkPulseObserver.observe(target);
    } else {
      isVisible = true;
      startScheduler();
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        pauseScheduler();
      } else if (isVisible) {
        startScheduler();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    this.wordmarkVisibilityCleanup = () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }

  private stopWordmarkAutoPulse(): void {
    this.wordmarkPulseObserver?.disconnect();
    this.wordmarkPulseObserver = undefined;
    this.wordmarkVisibilityCleanup?.();
    this.wordmarkVisibilityCleanup = undefined;
    this.wordmarkPulseCall?.kill();
    this.wordmarkPulseCall = undefined;
    if (this.wordmarkPulseTl) {
      this.wordmarkPulseTl.kill();
      this.wordmarkPulseTl = undefined;
    }
    if (this.pulsedWordmarkChar) {
      this.resetWordmarkChar(this.pulsedWordmarkChar);
      this.pulsedWordmarkChar = null;
    }
  }
}
