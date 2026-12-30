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
import {ScrollTrigger} from 'gsap/ScrollTrigger';
import {SettingsService} from '../admin/settings.service';
import {NavService} from '../_services/nav.service';
import {AccountService} from '../_services/account.service';
import type {ComiHeroThreeScene} from './hero-three-scene';

gsap.registerPlugin(ScrollTrigger);

type CliTab = 'agent' | 'upload' | 'update';
type LandingLang = 'vi' | 'en';

interface CliSnippet {
  tab: CliTab;
  lines: string[];
}

export interface ShowcaseVolume {
  id: 'webtoon' | 'manga' | 'novel';
  image: string;
  tagKey: string;
  titleKey: string;
  metaKey: string;
  pageKey: string;
  progress: number;
}

export const DESKTOP_CLIENT_VERSION = 'v0.4.0';
export const INSTALLER_FILENAME = `ComiRead-Setup-${DESKTOP_CLIENT_VERSION.replace(/^v/, '')}.exe`;
export const GITHUB_REPO_URL = 'https://github.com/codevcn/comi-read';
export const RELEASES_LATEST_URL = `${GITHUB_REPO_URL}/releases/latest`;
export const INSTALLER_DOWNLOAD_URL = `${GITHUB_REPO_URL}/releases/download/${DESKTOP_CLIENT_VERSION}/${INSTALLER_FILENAME}`;
export const CLI_README_URL = `${GITHUB_REPO_URL}/blob/main/client-desktop/README.md`;
export const PRIVACY_URL = `${GITHUB_REPO_URL}/blob/main/PRIVACY.md`;
export const SECURITY_URL = `${GITHUB_REPO_URL}/blob/main/SECURITY.md`;
export const LICENSE_URL = `${GITHUB_REPO_URL}/blob/main/LICENSE`;

const LANG_STORAGE_KEY = 'comi-landing-lang';
const WORDMARK_PULSE_INTERVAL_S = 3;
const WORDMARK_BASE_COLOR = 'rgba(239, 239, 239, 0.14)';
const WORDMARK_ACCENT_COLOR = '#4ac694';

const CLI_SNIPPETS: Record<CliTab, CliSnippet> = {
  agent: {
    tab: 'agent',
    lines: [
      'comiread-cli --version',
      'comiread-cli auth status --json',
      'comiread-cli libraries --json',
      'comiread-cli upload --input "./my-manga" --mode auto --dry-run --json',
      'comiread-cli upload --library 1 --input "./my-manga" --wait-scan --json',
    ],
  },
  upload: {
    tab: 'upload',
    lines: [
      'comiread-cli auth login --server https://your-server.example',
      'comiread-cli capabilities --json',
      'comiread-cli pack --input "./ch01-images" --out "./packed"',
      'comiread-cli upload --library 2 --input "./packed" --wait-scan --json',
    ],
  },
  update: {
    tab: 'update',
    lines: [
      'comiread-cli update --check --json',
      'comiread-cli update --dry-run --json',
      'comiread-cli update --yes --close-gui --json',
    ],
  },
};

const SHOWCASE_VOLUMES: ShowcaseVolume[] = [
  {
    id: 'webtoon',
    image: 'assets/images/landing/cover-webtoon.webp',
    tagKey: 'hero.vol-2-tag',
    titleKey: 'hero.vol-2-title',
    metaKey: 'hero.vol-2-meta',
    pageKey: 'hero.vol-2-page',
    progress: 34,
  },
  {
    id: 'manga',
    image: 'assets/images/landing/cover-manga.webp',
    tagKey: 'hero.vol-1-tag',
    titleKey: 'hero.vol-1-title',
    metaKey: 'hero.vol-1-meta',
    pageKey: 'hero.vol-1-page',
    progress: 68,
  },
  {
    id: 'novel',
    image: 'assets/images/landing/cover-novel.webp',
    tagKey: 'hero.vol-3-tag',
    titleKey: 'hero.vol-3-title',
    metaKey: 'hero.vol-3-meta',
    pageKey: 'hero.vol-3-page',
    progress: 85,
  },
];

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

@Component({
  selector: 'app-landing-page',
  standalone: true,
  imports: [RouterLink, TranslocoDirective],
  templateUrl: './landing-page.component.html',
  styleUrl: './landing-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LandingPageComponent implements OnInit {
  private readonly navService = inject(NavService);
  private readonly settingsService = inject(SettingsService);
  private readonly translocoService = inject(TranslocoService);
  private readonly accountService = inject(AccountService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly scrollRoot = viewChild<ElementRef<HTMLElement>>('scrollRoot');
  private readonly threeHost = viewChild<ElementRef<HTMLElement>>('threeHost');
  private readonly heroPin = viewChild<ElementRef<HTMLElement>>('heroPin');

  readonly clientVersion = DESKTOP_CLIENT_VERSION;
  readonly installerFilename = INSTALLER_FILENAME;
  readonly installerDownloadUrl = INSTALLER_DOWNLOAD_URL;
  readonly githubUrl = GITHUB_REPO_URL;
  readonly releasesUrl = RELEASES_LATEST_URL;
  readonly cliReadmeUrl = CLI_README_URL;
  readonly privacyUrl = PRIVACY_URL;
  readonly securityUrl = SECURITY_URL;
  readonly licenseUrl = LICENSE_URL;

  readonly registrationEnabled = signal<boolean | null>(null);
  readonly activeLang = signal<LandingLang>(this.resolveInitialLang());
  readonly mobileMenuOpen = signal(false);
  readonly activeCliTab = signal<CliTab>('agent');
  readonly activeVolumeIndex = signal<number>(1);
  readonly copied = signal(false);
  readonly scrolled = signal(false);
  readonly webglReady = signal(false);

  readonly volumes = SHOWCASE_VOLUMES;
  readonly activeVolume = computed(() => this.volumes[this.activeVolumeIndex()]);
  readonly currentSnippet = computed(() => CLI_SNIPPETS[this.activeCliTab()]);
  readonly currentCommandText = computed(() => this.currentSnippet().lines.join('\n'));
  readonly protocols = ['Web Reader', 'OPDS', 'KOReader', 'Tachiyomi', 'Kobo'] as const;
  readonly archiveFormats = ['CBZ', 'ZIP', 'CBR', 'RAR', 'CBT'] as const;
  readonly bookFormats = ['EPUB', 'PDF'] as const;
  readonly marqueeItems = ['MANGA', 'WEBTOON', 'COMIC', 'LIGHT NOVEL', 'EPUB', 'PDF', 'CBZ', 'OPDS', 'KOREADER', 'KOBO'] as const;
  readonly footerLetters = ['C', 'O', 'M', 'I', ' ', 'R', 'E', 'A', 'D'] as const;
  readonly spectrumBars = Array.from({length: 18}, (_, i) => ({
    idx: i,
    level: (0.28 + ((i * 37 + 19) % 68) / 100).toFixed(2),
    delay: `${(-i * 0.19).toFixed(2)}s`,
    peak: i % 5 === 2,
  }));

  private mm?: gsap.MatchMedia;
  private copyTimer?: ReturnType<typeof setTimeout>;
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
      requestAnimationFrame(() => {
        if (!this.destroyed && rootEl.isConnected) {
          this.setupMotion();
        }
      });
    });

    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.stopWordmarkAutoPulse();
      this.footerPointerCleanup?.();
      this.destroyThreeScene();
      this.mm?.revert();
      if (this.copyTimer) clearTimeout(this.copyTimer);
    });
  }

  ngOnInit(): void {
    this.translocoService.setActiveLang(this.activeLang());

    this.settingsService.getRegistrationStatus().subscribe({
      next: status => this.registrationEnabled.set(Boolean(status.enabled)),
      error: () => this.registrationEnabled.set(false),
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
        scaleX: this.volumes[index].progress / 100,
        duration: this.prefersReducedMotion() ? 0 : 0.45,
        ease: 'power3.out',
        overwrite: 'auto',
      });
    }

    if (this.isMobileViewport) {
      this.animateMobileDeck(index, this.prefersReducedMotion());
    }
  }

  selectCliTab(tab: CliTab): void {
    if (this.activeCliTab() === tab) return;
    this.activeCliTab.set(tab);
    this.copied.set(false);

    if (this.prefersReducedMotion()) return;
    requestAnimationFrame(() => {
      const root = this.scrollRoot()?.nativeElement;
      if (!root) return;
      const lines = root.querySelectorAll('.cr-term-line');
      if (!lines.length) return;
      gsap.fromTo(
        lines,
        {autoAlpha: 0, x: -8},
        {autoAlpha: 1, x: 0, duration: 0.24, stagger: 0.04, ease: 'power2.out', clearProps: 'transform,opacity,visibility'}
      );
    });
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

  async copySnippet(): Promise<void> {
    const text = this.currentCommandText();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    this.copied.set(true);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => this.copied.set(false), 1800);
  }

  private async mountThreeScene(): Promise<void> {
    const host = this.threeHost()?.nativeElement;
    if (!host) return;
    const token = ++this.threeMountToken;
    try {
      const mod = await import('./hero-three-scene');
      if (token !== this.threeMountToken || this.destroyed || !host.isConnected) return;
      this.threeScene?.dispose();
      this.threeScene = new mod.ComiHeroThreeScene(host, {
        coverUrls: this.volumes.map(v => v.image),
        initialActiveIndex: this.activeVolumeIndex(),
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

  private setupMotion(): void {
    const root = this.scrollRoot()?.nativeElement;
    if (!root) return;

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
          gsap.set(barFill, {scaleX: this.volumes[this.activeVolumeIndex()].progress / 100, transformOrigin: 'left center'});
        }

        if (reduceMotion || userNoMotion) {
          this.stopWordmarkAutoPulse();
          this.destroyThreeScene();
          this.resetHeroPresentation();
          gsap.set('[data-hero-line], [data-hero-item], [data-reveal], .cr-term-line, .cr-draw-rule, [data-footer-col], .cr-wm-char, .cr-footer-curtain-rule', {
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

        // Hero entrance choreography (never blocks visibility waiting on WebGL)
        const heroTl = gsap.timeline({defaults: {ease: 'power4.out'}});
        const heroLines = root.querySelectorAll('[data-hero-line]');
        const heroItems = root.querySelectorAll('[data-hero-item]');
        if (heroLines.length) {
          heroTl.from(heroLines, {
            yPercent: 108,
            autoAlpha: 0,
            duration: isMobile ? 0.48 : 0.72,
            stagger: 0.08,
            clearProps: 'transform,opacity,visibility',
          });
        }
        if (heroItems.length) {
          heroTl.from(
            heroItems,
            {
              y: isMobile ? 12 : 18,
              autoAlpha: 0,
              duration: isMobile ? 0.36 : 0.56,
              stagger: 0.06,
              clearProps: 'transform,opacity,visibility',
            },
            '-=0.38'
          );
        }

        // Desktop / Tablet: Lazy-load Three.js 3D reading room + Pinned 3-phase Scroll Storytelling
        if (isDesktop || isTablet) {
          this.applyHeroPresentation(0);
          void this.mountThreeScene();

          const storyEl = root.querySelector<HTMLElement>('.cr-hero-story');
          if (storyEl) {
            ScrollTrigger.create({
              trigger: storyEl,
              scroller: root,
              start: 'top top',
              end: 'bottom bottom',
              scrub: true,
              onUpdate: self => this.applyHeroPresentation(self.progress),
            });
          }
        } else {
          // Mobile: crisp CSS fanned deck (zero Three.js download, zero sticky 225vh)
          this.destroyThreeScene();
          this.resetHeroPresentation();
          const mCards = Array.from(root.querySelectorAll<HTMLElement>('[data-mobile-card]'));
          const activeIdx = this.activeVolumeIndex();
          mCards.forEach((card, i) => {
            const delta = i - activeIdx;
            const x = delta === 0 ? 0 : delta === -1 || delta === 2 ? -76 : 76;
            const y = delta === 0 ? 0 : 18;
            const rotation = delta === 0 ? 0 : delta === -1 || delta === 2 ? -9.5 : 9.5;
            const scale = delta === 0 ? 1 : 0.86;
            const zIndex = delta === 0 ? 3 : delta === -1 || delta === 2 ? 2 : 1;
            gsap.set(card, {zIndex, autoAlpha: 0, x: 0, y: 28, rotation: 0, scale: 0.88});
            heroTl.to(card, {autoAlpha: 1, x, y, rotation, scale, duration: 0.55, ease: 'back.out(1.25)'}, 0.16);
          });
        }

        // Counter-scrolling kinetic format marquee band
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
        const revealEls = root.querySelectorAll('[data-reveal]');
        if (revealEls.length) {
          gsap.set(revealEls, {autoAlpha: 0, y: isMobile ? 14 : isTablet ? 20 : 26});
          ScrollTrigger.batch(revealEls, {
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

        // Terminal line cascade on entry
        const termEl = root.querySelector('.cr-terminal');
        if (termEl) {
          gsap.from(termEl.querySelectorAll('.cr-term-line'), {
            autoAlpha: 0,
            x: isMobile ? 0 : -12,
            duration: isMobile ? 0.25 : 0.38,
            stagger: 0.08,
            ease: 'power2.out',
            clearProps: 'transform,opacity,visibility',
            scrollTrigger: {
              trigger: termEl,
              scroller: root,
              start: 'top 86%',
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

    requestAnimationFrame(() => ScrollTrigger.refresh());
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
