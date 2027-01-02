import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  EventEmitter,
  inject,
  OnInit
} from '@angular/core';
import {ActivatedRoute} from '@angular/router';
import {debounceTime} from 'rxjs/operators';
import {takeUntilDestroyed} from "@angular/core/rxjs-interop";
import {SeriesCardComponent} from '../../../cards/series-card/series-card.component';
import {CardDetailLayoutComponent} from '../../../cards/card-detail-layout/card-detail-layout.component';
import {BulkOperationsComponent} from '../../../cards/bulk-operations/bulk-operations.component';
import {DecimalPipe} from '@angular/common';
import {
  SideNavCompanionBarComponent
} from '../../../sidenav/_components/side-nav-companion-bar/side-nav-companion-bar.component';
import {translate, TranslocoDirective} from "@jsverse/transloco";
import {FilterV2} from "../../../_models/metadata/v2/filter-v2";
import {FilterComparison} from "../../../_models/metadata/v2/filter-comparison";
import {BrowseTitlePipe} from "../../../_pipes/browse-title.pipe";
import {MetadataService} from "../../../_services/metadata.service";
import {filter, Observable} from "rxjs";
import {SeriesFilterField} from "../../../_models/metadata/v2/series-filter-field";
import {SeriesFilterSettings} from "../../../metadata-filter/filter-settings";
import {FilterStatement} from "../../../_models/metadata/v2/filter-statement";
import {Select2Option} from "ng-select2-component";
import {KavitaTitleStrategy} from "../../../_services/kavita-title.strategy";
import {SeriesService} from "../../../_services/series.service";
import {EVENTS, MessageHubService} from "../../../_services/message-hub.service";
import {FilterUtilitiesService} from "../../../shared/_services/filter-utilities.service";
import {BulkSelectionService} from "../../../cards/bulk-selection.service";
import {SeriesPages} from "../../../_services/series-pages";
import {FilterEvent, SeriesSortField} from "../../../_models/metadata/series-filter";
import {JumpbarService} from "../../../_services/jumpbar.service";
import {Series} from "../../../_models/series";


@Component({
  selector: 'app-all-series',
  templateUrl: './all-series.component.html',
  styleUrls: ['./all-series.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SideNavCompanionBarComponent, BulkOperationsComponent, CardDetailLayoutComponent, SeriesCardComponent,
    DecimalPipe, TranslocoDirective],
})
export class AllSeriesComponent implements OnInit {

  private readonly destroyRef = inject(DestroyRef);
  private readonly seriesService = inject(SeriesService);
  private readonly kavitaTitleStrategy = inject(KavitaTitleStrategy);
  private readonly hubService = inject(MessageHubService);
  private readonly route = inject(ActivatedRoute);
  private readonly filterUtilityService = inject(FilterUtilitiesService);
  private readonly jumpbarService = inject(JumpbarService);
  private readonly cdRef = inject(ChangeDetectorRef);
  protected readonly bulkSelectionService = inject(BulkSelectionService);
  protected readonly metadataService = inject(MetadataService);

  title: string = translate('side-nav.all-series');
  protected readonly pages = new SeriesPages(this.destroyRef);
  readonly series = this.pages.items;
  readonly jumpbarKeys = computed(() => this.jumpbarService.getJumpKeys(this.series(), s => s.sortName ?? s.name));
  filter: FilterV2<SeriesFilterField, SeriesSortField> | undefined = undefined;
  filterSettings: SeriesFilterSettings = new SeriesFilterSettings();
  filterOpen: EventEmitter<boolean> = new EventEmitter();
  filterActiveCheck!: FilterV2<SeriesFilterField>;
  filterActive: boolean = false;
  browseTitlePipe = new BrowseTitlePipe();


  constructor() {
    this.bulkSelectionService.registerDataSource('series', () => this.series());
    this.bulkSelectionService.registerPostAction(res => {
      if (res.effect === 'none') return;

      this.loadPage();
    })

    this.route.data.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(data => {
      this.filter = data['filter'] as FilterV2<SeriesFilterField, SeriesSortField>;

      if (this.filter == null) {
        this.filter = this.metadataService.createDefaultFilterDto('series');
        this.filter.statements.push(this.metadataService.createDefaultFilterStatement('series') as FilterStatement<SeriesFilterField>);
      }

      this.title = this.route.snapshot.queryParamMap.get('title') || this.filter!.name || this.title;
      this.kavitaTitleStrategy.setFormattedTitle(this.title);

      // To provide a richer experience, when we are browsing just a Genre/Tag/etc, we regenerate the title (if not explicitly passed) to "Browse {GenreName}"
      if (this.shouldRewriteTitle()) {
        const field = this.filter!.statements[0].field;

        // This api returns value as string and number, it will complain without the casting
        (this.metadataService.getOptionsForFilterField<SeriesFilterField>(field, 'series') as Observable<Select2Option[]>).subscribe((opts: Select2Option[]) => {

          const matchingOpts = opts.filter(m => `${m.value}` === `${this.filter!.statements[0].value}`);
          if (matchingOpts.length === 0) return;

          const value = matchingOpts[0].label;
          const newTitle = this.browseTitlePipe.transform(field, value);
          if (newTitle !== '') {
            this.title = newTitle;
            this.kavitaTitleStrategy.setFormattedTitle(this.title);
            this.cdRef.markForCheck();
          }
        });

      }

      this.filterActiveCheck = this.metadataService.createDefaultFilterDto('series');
      this.filterActiveCheck.statements.push(this.metadataService.createDefaultFilterStatement('series') as FilterStatement<SeriesFilterField>);
      this.filterSettings.presetsV2 = this.filter;

      this.cdRef.markForCheck();
    });
  }

  ngOnInit(): void {
    this.hubService.messages$.pipe(
      filter(event => event.event === EVENTS.SeriesAdded || event.event === EVENTS.SeriesRemoved ||
        ((event.event === EVENTS.ChapterRemoved || event.event === EVENTS.VolumeRemoved) &&
          this.series().some(series => series.id === (event.payload as {seriesId: number}).seriesId))),
      debounceTime(300),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(() => this.loadPage());
  }

  shouldRewriteTitle() {
    return this.title === translate('side-nav.all-series') && this.filter && this.filter.statements.length === 1 && this.filter.statements[0].comparison === FilterComparison.Equal
  }

  updateFilter(data: FilterEvent<SeriesFilterField, SeriesSortField>) {
    if (data.filterV2 === undefined) return;
    this.filter = data.filterV2;

    if (data.isFirst) {
      this.loadPage();
      return;
    }

    this.filterUtilityService.updateUrlFromFilter(this.filter).subscribe((_) => {
      this.loadPage();
    });
  }

  loadPage() {
    this.filterActive = this.filterUtilityService.isFilterActive(this.filter, this.filterActiveCheck);

    let filterName = this.route.snapshot.queryParamMap.get('name');
    filterName = filterName ? filterName.split('�')[0] : null;

    this.title = this.route.snapshot.queryParamMap.get('title') || filterName || this.filter?.name || translate('all-series.title');
    this.cdRef.markForCheck();
    const filter = this.filter;
    this.pages.reset((page, size) => this.seriesService.getAllSeriesV2(page, size, filter));
  }

  updateSeries(updatedSeries: Series) {
    this.series.update(items => items.map(item => item.id === updatedSeries.id ? {...item, ...updatedSeries} : item));
  }

  trackByIdentity = (_: number, item: Series) => item.id;
}
