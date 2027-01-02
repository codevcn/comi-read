import {afterNextRender, DestroyRef, Directive, ElementRef, inject, output} from '@angular/core';

@Directive({selector: '[appDashboardStreamViewport]'})
export class DashboardStreamViewportDirective {
  readonly entered = output<void>();

  constructor() {
    const host = inject(ElementRef<HTMLElement>).nativeElement;
    const destroyRef = inject(DestroyRef);
    let observer: IntersectionObserver | undefined;
    afterNextRender(() => {
      if (typeof IntersectionObserver === 'undefined') {
        this.entered.emit();
        return;
      }
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        this.entered.emit();
      }, {rootMargin: '120px 0px'});
      observer.observe(host);
    });
    destroyRef.onDestroy(() => observer?.disconnect());
  }
}
