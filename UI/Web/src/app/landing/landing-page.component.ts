import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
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
  accent: 'primary' | 'warm' | 'cool';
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
    accent: 'cool',
  },
  {
    id: 'manga',
    image: 'assets/images/landing/cover-manga.webp',
    tagKey: 'hero.vol-1-tag',
    titleKey: 'hero.vol-1-title',
    metaKey: 'hero.vol-1-meta',
    pageKey: 'hero.vol-1-page',
    progress: 68,
    accent: 'primary',
  },
  {
    id: 'novel',
    image: 'assets/images/landing/cover-novel.webp',
    tagKey: 'hero.vol-3-tag',
    titleKey: 'hero.vol-3-title',
    metaKey: 'hero.vol-3-meta',
    pageKey: 'hero.vol-3-page',
    progress: 85,
    accent: 'warm',
  },
];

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
  private readonly heroStage = viewChild<ElementRef<HTMLElement>>('heroStage');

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

  readonly volumes = SHOWCASE_VOLUMES;
  readonly activeVolume = computed(() => this.volumes[this.activeVolumeIndex()]);
  readonly currentSnippet = computed(() => CLI_SNIPPETS[this.activeCliTab()]);
  readonly currentCommandText = computed(() => this.currentSnippet().lines.join('\n'));
  readonly protocols = ['Web Reader', 'OPDS', 'KOReader', 'Tachiyomi', 'Kobo'] as const;
  readonly archiveFormats = ['CBZ', 'ZIP', 'CBR', 'RAR', 'CBT'] as const;
  readonly bookFormats = ['EPUB', 'PDF'] as const;
  readonly marqueeItems = ['MANGA', 'WEBTOON', 'COMIC', 'LIGHT NOVEL', 'EPUB', 'PDF', 'CBZ', 'OPDS', 'KOREADER', 'KOBO'] as const;

  private mm?: gsap.MatchMedia;
  private copyTimer?: ReturnType<typeof setTimeout>;
  private pointerCleanup?: () => void;
  private isMobileViewport = false;
  private isTabletViewport = false;

  constructor() {
    this.navService.hideNavBar();
    this.navService.hideSideNav();

    afterNextRender(() => {
      this.setupMotion();
    });

    this.destroyRef.onDestroy(() => {
      this.pointerCleanup?.();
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
    this.scrolled.set(root.scrollTop > 24);
  }

  selectVolume(index: number): void {
    if (this.activeVolumeIndex() === index) return;
    this.activeVolumeIndex.set(index);
    this.animateDeckPositions(index, this.prefersReducedMotion());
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

  private getVolumeSlotTransform(cardIndex: number, activeIndex: number): {x: number; y: number; rotation: number; scale: number; zIndex: number} {
    const delta = cardIndex - activeIndex;
    const spreadX = this.isMobileViewport ? 78 : this.isTabletViewport ? 118 : 142;
    const dropY = this.isMobileViewport ? 20 : 26;
    const tilt = this.isMobileViewport ? 9.5 : 11.5;

    if (delta === 0) {
      return {x: 0, y: 0, rotation: 0, scale: 1, zIndex: 3};
    }
    if (delta === -1 || delta === 2) {
      return {x: -spreadX, y: dropY, rotation: -tilt, scale: 0.87, zIndex: 2};
    }
    return {x: spreadX, y: dropY + 4, rotation: tilt, scale: 0.87, zIndex: 1};
  }

  private animateDeckPositions(activeIndex: number, instant = false): void {
    const root = this.scrollRoot()?.nativeElement;
    if (!root) return;
    const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-volume-card]'));
    const barFill = root.querySelector<HTMLElement>('.cr-reader-bar-fill');
    const stripInfo = root.querySelector<HTMLElement>('.cr-reader-strip-info');

    cards.forEach((card, i) => {
      const pose = this.getVolumeSlotTransform(i, activeIndex);
      gsap.set(card, {zIndex: pose.zIndex});
      gsap.to(card, {
        x: pose.x,
        y: pose.y,
        rotation: pose.rotation,
        scale: pose.scale,
        duration: instant ? 0 : 0.56,
        ease: 'power3.out',
        overwrite: 'auto',
      });
    });

    if (barFill) {
      const targetScale = this.volumes[activeIndex].progress / 100;
      gsap.to(barFill, {
        scaleX: targetScale,
        duration: instant ? 0 : 0.5,
        ease: 'power3.out',
        overwrite: 'auto',
      });
    }

    if (stripInfo && !instant) {
      gsap.fromTo(
        stripInfo,
        {autoAlpha: 0, y: 5},
        {autoAlpha: 1, y: 0, duration: 0.28, ease: 'power2.out', clearProps: 'transform,opacity,visibility'}
      );
    }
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
        canHover: '(hover: hover) and (pointer: fine)',
        reduceMotion: '(prefers-reduced-motion: reduce)',
      },
      context => {
        const {isDesktop, isTablet, isMobile, canHover, reduceMotion} = context.conditions ?? {};
        this.isMobileViewport = Boolean(isMobile);
        this.isTabletViewport = Boolean(isTablet);

        const activeIdx = this.activeVolumeIndex();
        const barFill = root.querySelector<HTMLElement>('.cr-reader-bar-fill');
        const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-volume-card]'));

        if (reduceMotion || userNoMotion) {
          gsap.set('[data-hero-line], [data-hero-item], [data-reveal], .cr-term-line, .cr-reader-strip, .cr-float-badge', {
            autoAlpha: 1,
            clearProps: 'transform,clipPath',
          });
          this.animateDeckPositions(activeIdx, true);
          gsap.set('.cr-draw-rule', {scaleX: 1});
          return;
        }

        // Scroll progress bar pinned inside sticky header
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

        // Focal Moment 1: Masked headline entrance + Comic Volume Deck Fan-Out
        const heroTl = gsap.timeline({defaults: {ease: 'power4.out'}});
        const heroLines = root.querySelectorAll('[data-hero-line]');
        const heroItems = root.querySelectorAll('[data-hero-item]');
        const readerStrip = root.querySelector('.cr-reader-strip');
        const floatBadge = root.querySelector('.cr-float-badge');

        if (heroLines.length) {
          heroTl.from(heroLines, {
            yPercent: 108,
            autoAlpha: 0,
            duration: isMobile ? 0.48 : 0.72,
            stagger: 0.09,
            clearProps: 'transform,opacity,visibility',
          });
        }

        if (heroItems.length) {
          heroTl.from(
            heroItems,
            {
              y: isMobile ? 12 : 20,
              autoAlpha: 0,
              duration: isMobile ? 0.36 : 0.55,
              stagger: 0.06,
              clearProps: 'transform,opacity,visibility',
            },
            '-=0.38'
          );
        }

        if (cards.length) {
          cards.forEach((card, i) => {
            const pose = this.getVolumeSlotTransform(i, activeIdx);
            gsap.set(card, {zIndex: pose.zIndex, autoAlpha: 0, x: 0, y: 36, rotation: 0, scale: 0.86});
            heroTl.to(
              card,
              {
                autoAlpha: 1,
                x: pose.x,
                y: pose.y,
                rotation: pose.rotation,
                scale: pose.scale,
                duration: isMobile ? 0.55 : 0.82,
                ease: i === activeIdx ? 'power4.out' : 'back.out(1.3)',
              },
              0.14 + (i === activeIdx ? 0 : 0.14)
            );
          });
        }

        if (readerStrip) {
          heroTl.from(
            readerStrip,
            {y: 22, autoAlpha: 0, scale: 0.96, duration: 0.52, ease: 'power3.out', clearProps: 'transform,opacity,visibility'},
            isMobile ? 0.34 : 0.48
          );
        }

        if (barFill) {
          gsap.set(barFill, {scaleX: 0, transformOrigin: 'left center'});
          heroTl.to(barFill, {scaleX: this.volumes[activeIdx].progress / 100, duration: 0.78, ease: 'power3.out'}, isMobile ? 0.42 : 0.58);
        }

        if (floatBadge) {
          heroTl.from(
            floatBadge,
            {y: -14, autoAlpha: 0, scale: 0.88, duration: 0.45, ease: 'back.out(1.6)', clearProps: 'transform,opacity,visibility'},
            isMobile ? 0.46 : 0.62
          );
        }

        // Focal Moment 2: Scroll-scrubbed shelf fan-spread on hero exit (desktop & tablet)
        const deckSpread = root.querySelector<HTMLElement>('.cr-deck-scroll-layer');
        if (deckSpread && !isMobile) {
          gsap.to(deckSpread, {
            yPercent: -8,
            scale: 1.04,
            ease: 'none',
            scrollTrigger: {
              trigger: '#hero',
              scroller: root,
              start: 'top top',
              end: 'bottom top',
              scrub: 0.65,
            },
          });

          const leftCard = cards[0];
          const rightCard = cards[2];
          if (leftCard) {
            gsap.to(leftCard, {
              xPercent: -26,
              ease: 'none',
              scrollTrigger: {
                trigger: '#hero',
                scroller: root,
                start: 'top top',
                end: 'bottom top',
                scrub: 0.7,
              },
            });
          }
          if (rightCard) {
            gsap.to(rightCard, {
              xPercent: 26,
              ease: 'none',
              scrollTrigger: {
                trigger: '#hero',
                scroller: root,
                start: 'top top',
                end: 'bottom top',
                scrub: 0.7,
              },
            });
          }
        }

        // Desktop-only ambient float + multi-depth pointer parallax
        if (isDesktop) {
          if (floatBadge) {
            gsap.to(floatBadge, {
              y: -7,
              duration: 2.6,
              ease: 'sine.inOut',
              repeat: -1,
              yoyo: true,
              delay: 1.1,
            });
          }

          const stage = this.heroStage()?.nativeElement;
          const parallaxLayer = root.querySelector<HTMLElement>('.cr-deck-inner');
          if (stage && parallaxLayer && canHover) {
            const xTo = gsap.quickTo(parallaxLayer, 'x', {duration: 0.45, ease: 'power3.out'});
            const yTo = gsap.quickTo(parallaxLayer, 'y', {duration: 0.45, ease: 'power3.out'});
            const rotYTo = gsap.quickTo(parallaxLayer, 'rotationY', {duration: 0.55, ease: 'power3.out'});
            const rotXTo = gsap.quickTo(parallaxLayer, 'rotationX', {duration: 0.55, ease: 'power3.out'});
            const badgeXTo = floatBadge ? gsap.quickTo(floatBadge, 'x', {duration: 0.5, ease: 'power3.out'}) : null;
            const onMove = (e: MouseEvent) => {
              const rect = stage.getBoundingClientRect();
              const nx = (e.clientX - rect.left) / rect.width - 0.5;
              const ny = (e.clientY - rect.top) / rect.height - 0.5;
              xTo(nx * 14);
              yTo(ny * 8);
              rotYTo(nx * 9);
              rotXTo(-ny * 6);
              badgeXTo?.(-nx * 18);
            };
            const onLeave = () => {
              xTo(0);
              yTo(0);
              rotYTo(0);
              rotXTo(0);
              badgeXTo?.(0);
            };
            stage.addEventListener('mousemove', onMove, {passive: true});
            stage.addEventListener('mouseleave', onLeave);
            this.pointerCleanup = () => {
              stage.removeEventListener('mousemove', onMove);
              stage.removeEventListener('mouseleave', onLeave);
            };
          }
        }

        // Focal Moment 3: Counter-scrolling kinetic format marquee band (scrubbed directly to scroll)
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

        // Ink divider rule sweeps on section entry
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

        return () => {
          this.pointerCleanup?.();
          this.pointerCleanup = undefined;
        };
      },
      root
    );

    requestAnimationFrame(() => ScrollTrigger.refresh());
  }
}
