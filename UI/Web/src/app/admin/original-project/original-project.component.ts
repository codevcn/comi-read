import {ChangeDetectionStrategy, Component} from '@angular/core';
import {TranslocoDirective} from '@jsverse/transloco';

interface ProjectLink {
  labelKey: string;
  descriptionKey: string;
  url: string;
  displayUrl: string;
  icon: string;
}

@Component({
  selector: 'app-original-project',
  imports: [TranslocoDirective],
  templateUrl: './original-project.component.html',
  styleUrl: './original-project.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OriginalProjectComponent {
  protected readonly upstreamLinks: ProjectLink[] = [
    {
      labelKey: 'link-github-label',
      descriptionKey: 'link-github-desc',
      url: 'https://github.com/Kareadita/Kavita',
      displayUrl: 'github.com/Kareadita/Kavita',
      icon: 'fa-brands fa-github',
    },
    {
      labelKey: 'link-website-label',
      descriptionKey: 'link-website-desc',
      url: 'https://www.kavitareader.com',
      displayUrl: 'kavitareader.com',
      icon: 'fa-solid fa-globe',
    },
    {
      labelKey: 'link-docs-label',
      descriptionKey: 'link-docs-desc',
      url: 'https://wiki.kavitareader.com',
      displayUrl: 'wiki.kavitareader.com',
      icon: 'fa-solid fa-book',
    },
  ];

  protected readonly licenseUrl = 'https://github.com/Kareadita/Kavita/blob/develop/LICENSE';
}
