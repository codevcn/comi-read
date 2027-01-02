import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  EventEmitter,
  inject,
  input,
  OnInit
} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import {BulkSelectionService} from '../cards/bulk-selection.service';
import {SeriesAddedEvent} from '../_models/events/series-added-event';
import {Library} from '../_models/library/library';
import {Series} from '../_models/series';
import {FilterEvent, SeriesSortField} from '../_models/metadata/series-filter';
import {ActionFactoryService} from '../_services/action-factory.service';
import {AccountService, Role} from '../_services/account.service';
import {ModalService} from '../_services/modal.service';
import {ConfirmService} from '../shared/confirm.service';
import {ToastrService} from '@openng/ngx-toastr';
import {Action} from '../_models/actionables/action';
import {ActionItem} from '../_models/actionables/action-item';
import {AddComicToLibraryModalComponent} from './_modals/add-comic-to-library-modal/add-comic-to-library-modal.component';
import {LibraryService} from '../_services/library.service';
import {EVENTS, MessageHubService} from '../_services/message-hub.service';
import {SeriesService} from '../_services/series.service';
import {SeriesPages} from '../_services/series-pages';
import {NavService} from '../_services/nav.service';
import {FilterUtilitiesService} from '../shared/_services/filter-utilities.service';
import {SeriesRemovedEvent} from '../_models/events/series-removed-event';
import {takeUntilDestroyed} from "@angular/core/rxjs-interop";
import {BulkOperationsComponent} from '../cards/bulk-operations/bulk-operations.component';
import {SeriesCardComponent} from '../cards/series-card/series-card.component';
import {CardDetailLayoutComponent} from '../cards/card-detail-layout/card-detail-layout.component';
import {DecimalPipe} from '@angular/common';
import {
  SideNavCompanionBarComponent
} from '../sidenav/_components/side-nav-companion-bar/side-nav-companion-bar.component';
import {TranslocoDirective, translate} from "@jsverse/transloco";
import {FilterV2} from "../_models/metadata/v2/filter-v2";
import {FilterComparison} from "../_models/metadata/v2/filter-comparison";
import {SeriesFilterField} from "../_models/metadata/v2/series-filter-field";
import {CardActionablesComponent} from "../_single-module/card-actionables/card-actionables.component";
import {LoadingComponent} from "../shared/loading/loading.component";
import {debounceTime, EMPTY, filter, from, map, ReplaySubject, switchMap, tap} from "rxjs";
import {SeriesFilterSettings} from "../metadata-filter/filter-settings";
import {MetadataService} from "../_services/metadata.service";
import {ActionResult} from "../_models/actionables/action-result";
import {KavitaTitleStrategy} from "../_services/kavita-title.strategy";
import {getWritableResolvedData} from "../../libs/route-util";
import {JumpbarService} from "../_services/jumpbar.service";
import {NotificationProgressEvent} from "../_models/events/notification-progress-event";
import {EmptyStateComponent} from "../shared/_components/empty-state/empty-state.component";

@Component({
    selector: 'app-library-detail',
    templateUrl: './library-detail.component.html',
    styleUrls: ['./library-detail.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [SideNavCompanionBarComponent, CardActionablesComponent,
        CardDetailLayoutComponent, SeriesCardComponent, BulkOperationsComponent, DecimalPipe, TranslocoDirective, LoadingComponent, EmptyStateComponent]
})
export class LibraryDetailComponent implements OnInit {

  private readonly destroyRef = inject(DestroyRef);
  private readonly cdRef = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly seriesService = inject(SeriesService);
  private readonly libraryService = inject(LibraryService);
  private readonly kavitaTitleStrategy = inject(KavitaTitleStrategy);
  private readonly actionFactoryService = inject(ActionFactoryService);
  private readonly accountService = inject(AccountService);
  private readonly modalService = inject(ModalService);
  private readonly confirmService = inject(ConfirmService);
  private readonly toastr = inject(ToastrService);
  private readonly hubService = inject(MessageHubService);
  private readonly filterUtilityService = inject(FilterUtilitiesService);
  public readonly navService = inject(NavService);
  public readonly bulkSelectionService = inject(BulkSelectionService);
  public readonly metadataService = inject(MetadataService);
  private readonly jumpbarService = inject(JumpbarService);

  // From Resolver
  readonly library = getWritableResolvedData(this.route, 'library');
  libraryId = input.required<number>();
  libraryName = computed(() => this.library().name);

  private readonly canManageLibraryAction = (action: ActionItem<Library>, entity: Library | null | undefined, user: { id: number; roles: string[] }) => {
    if (!action.requiredRoles.includes(Role.Library)) {
      return true;
    }
    if (user.roles.includes(Role.Admin)) return true;
    return entity?.ownerUserId != null && entity.ownerUserId === user.id;
  };

  canManageLibrary = computed(() => {
    const user = this.accountService.currentUser();
    const lib = this.library();
    if (!user || !lib) return false;
    if (user.roles.includes(Role.Admin)) return true;
    return user.roles.includes(Role.Library) && lib.ownerUserId != null && lib.ownerUserId === user.id;
  });

  protected readonly pages = new SeriesPages(this.destroyRef);
  readonly series = this.pages.items;
  readonly jumpKeys = computed(() => this.jumpbarService.getJumpKeys(this.series(), s => s.sortName));
  actions = computed(() => this.actionFactoryService.getLibraryActions(this.canManageLibraryAction));
  removeFromLibraryActions: ActionItem<Series>[] = [
    {
      action: Action.RemoveFromLibrary,
      title: 'remove-from-library',
      description: 'remove-from-library-tooltip',
      requiredRoles: [Role.Library],
      children: [],
      shouldRender: (_action, entity) =>
        this.canManageLibrary() && entity != null && (entity.isVirtualLink ?? entity.libraryId !== this.libraryId()),
      callback: (action, entity) => {
        if (!entity) return EMPTY;
        return from(this.confirmService.confirm(translate('add-comic-modal.confirm-remove', {series: entity.name, library: this.library().name}))).pipe(
          filter((confirmed) => confirmed),
          switchMap(() => this.libraryService.removeSeriesFromLibrary(this.libraryId(), entity.id)),
          tap(() => {
            this.toastr.success(translate('add-comic-modal.removed-toast', {series: entity.name, library: this.library().name}));
            this.loadPage();
          }),
          map(() => ({action: action.action, entity, effect: 'remove' as const})),
        );
      },
    },
  ];
  filter: FilterV2<SeriesFilterField> | undefined = undefined;
  filterSettings: SeriesFilterSettings = new SeriesFilterSettings();
  filterOpen: EventEmitter<boolean> = new EventEmitter();
  filterActive: boolean = false;
  filterActiveCheck!: FilterV2<SeriesFilterField>;
  refresh: EventEmitter<void> = new EventEmitter();
  bulkLoader: boolean = false;

  tabs: Array<{title: string, fragment: string, icon: string}> = [
    {title: 'library-tab', fragment: '', icon: 'fa-landmark'},
    {title: 'recommended-tab', fragment: 'recommended', icon: 'fa-award'},
  ];
  active = this.tabs[0];

  loadPageSource = new ReplaySubject(1);
  loadPage$ = this.loadPageSource.asObservable();


  ngOnInit(): void {

    this.bulkSelectionService.registerDataSource('series', () => this.series());
    this.bulkSelectionService.registerPostAction((res: ActionResult<Series>) => {
      if (res.effect === 'none') return;
      this.loadPage();
    });

    this.route.data.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(data => {
      this.filter = data['filter'] as FilterV2<SeriesFilterField, SeriesSortField>;

      const defaultStmt = {field: SeriesFilterField.Libraries, value: this.libraryId() + '', comparison: FilterComparison.Equal};

      if (this.filter == null) {
        this.filter = this.metadataService.createDefaultFilterDto('series');
        this.filter.statements.push(defaultStmt);
      }


      this.filterActiveCheck = this.metadataService.createDefaultFilterDto('series');
      this.filterActiveCheck!.statements.push(defaultStmt);
      this.filterSettings.presetsV2 =  this.filter;

      this.loadPage$.pipe(takeUntilDestroyed(this.destroyRef), debounceTime(100), tap(_ => this.loadPage())).subscribe();

      this.cdRef.markForCheck();
    });

    this.hubService.messages$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((event) => {
      if (event.event === EVENTS.SeriesAdded || event.event === EVENTS.SeriesRemoved) {
        const changed = event.payload as SeriesAddedEvent | SeriesRemovedEvent;
        if (Number(changed.libraryId) === Number(this.libraryId())) this.loadPageSource.next(true);
      } else if (event.event === EVENTS.ChapterRemoved || event.event === EVENTS.VolumeRemoved) {
        const {seriesId} = event.payload as {seriesId: number};
        if (this.series().some(series => series.id === seriesId)) this.loadPageSource.next(true);
      } else if (event.event === EVENTS.NotificationProgress) {
        const progressEvent = event.payload as NotificationProgressEvent;
        if (progressEvent.body.libraryName === this.library().name && progressEvent.eventType === 'ended') {
          this.loadPageSource.next(true);
        }
        return;
      }
    });
  }

  updateFilter(data: FilterEvent<SeriesFilterField, SeriesSortField>) {
    if (data.filterV2 === undefined) return;
    this.filter = data.filterV2;

    if (data.isFirst) {
      this.loadPageSource.next(true);
      return;
    }

    this.filterUtilityService.updateUrlFromFilter(this.filter).subscribe((encodedFilter) => {
      this.loadPageSource.next(true);
    });
  }

  loadPage() {
    this.filterActive = this.filterUtilityService.isFilterActive(this.filter, this.filterActiveCheck);
    const libraryId = String(this.libraryId());
    const statements = (this.filter?.statements ?? []).filter(statement =>
      !(statement.field === SeriesFilterField.Libraries && statement.comparison === FilterComparison.Equal &&
        String(statement.value) === libraryId));
    const filter = {
      ...this.metadataService.createDefaultFilterDto('series'),
      ...this.filter,
      statements: [...statements, {field: SeriesFilterField.Libraries, comparison: FilterComparison.Equal, value: libraryId}],
    };
    this.pages.reset((page, size) => this.seriesService.getSeriesForLibraryV2(page, size, filter));
    this.cdRef.markForCheck();
  }

  trackByIdentity = (index: number, item: Series) => item.id;

  protected openAddComicModal(): void {
    const modalRef = this.modalService.open(AddComicToLibraryModalComponent, {
      scrollable: true,
      size: 'lg',
      fullscreen: 'sm',
    });
    modalRef.setInput('library', this.library());
    from(modalRef.closed).subscribe((addedCount: number) => {
      if (addedCount > 0) {
        this.loadPage();
      }
    });
  }

  protected handleActionCallback(event: ActionResult<Library>) {
    switch (event.effect) {
      case 'update':
        this.library.set({...event.entity});
        this.kavitaTitleStrategy.setFormattedTitle(event.entity.name);
        break;
      case 'remove':
        this.router.navigateByUrl(this.router.url); // TODO: This is a hack until we have an api for non-admin users
        break;
      case 'reload':
        this.loadPage();
        break;
      case 'none':
        break;
    }
  }
}
