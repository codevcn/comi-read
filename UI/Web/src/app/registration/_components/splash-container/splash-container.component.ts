import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import {NgStyle} from '@angular/common';
import {RouterLink} from '@angular/router';
import {AccountService} from '../../../_services/account.service';
import {NavService} from '../../../_services/nav.service';
import type {ComiHeroThreeScene} from '../../../shared/three/hero-three-scene';

@Component({
  selector: 'app-splash-container',
  templateUrl: './splash-container.component.html',
  styleUrls: ['./splash-container.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    NgStyle,
    RouterLink,
  ],
})
export class SplashContainerComponent implements AfterViewInit {
  protected readonly navService = inject(NavService);
  private readonly accountService = inject(AccountService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly threeHost = viewChild<ElementRef<HTMLElement>>('threeHost');
  protected readonly webglReady = signal(false);

  private threeScene?: ComiHeroThreeScene;
  private mountToken = 0;
  private destroyed = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.mountToken++;
      this.destroyScene();
    });
  }

  ngAfterViewInit(): void {
    if (this.prefersReducedMotion()) return;
    const isMobile = window.matchMedia('(max-width: 767px)').matches;
    void this.mountAmbientScene(isMobile ? 'mobile' : 'desktop');
  }

  private async mountAmbientScene(quality: 'desktop' | 'mobile'): Promise<void> {
    const host = this.threeHost()?.nativeElement;
    if (!host) return;
    const token = ++this.mountToken;
    try {
      const mod = await import('../../../shared/three/hero-three-scene');
      if (token !== this.mountToken || this.destroyed || !host.isConnected) return;
      this.destroyScene();
      this.threeScene = new mod.ComiHeroThreeScene(host, {
        coverUrls: [...mod.DEFAULT_READING_ROOM_COVERS],
        initialActiveIndex: 1,
        quality,
        mode: 'ambient',
      });
      this.webglReady.set(true);
    } catch {
      // Keep static CSS background fallback intact if WebGL is unavailable
      this.webglReady.set(false);
    }
  }

  private destroyScene(): void {
    if (this.threeScene) {
      this.threeScene.dispose();
      this.threeScene = undefined;
    }
    this.webglReady.set(false);
  }

  private prefersReducedMotion(): boolean {
    const userDisabled = this.accountService.userPreferences()?.noTransitions ?? false;
    return userDisabled || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
}
