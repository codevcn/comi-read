import {ChangeDetectionStrategy, Component, inject} from '@angular/core';
import {NgStyle} from "@angular/common";
import {RouterLink} from "@angular/router";
import {NavService} from "../../../_services/nav.service";

@Component({
  selector: 'app-splash-container',
  templateUrl: './splash-container.component.html',
  styleUrls: ['./splash-container.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
      NgStyle,
      RouterLink
  ]
})
export class SplashContainerComponent {
  protected readonly navService = inject(NavService);
}
