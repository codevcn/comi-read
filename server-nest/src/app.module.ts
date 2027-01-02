import { CallHandler, DynamicModule, ExecutionContext, Global, Injectable, Module, NestInterceptor, OnModuleInit } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { map, Observable } from 'rxjs';
import { JwtModule } from '@nestjs/jwt';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_CONFIG, AppConfig, loadAppConfig } from './config/app-config';
import { DatabaseModule } from './infrastructure/database/database.module';
import { ArchiveService } from './infrastructure/media/archive.service';
import { ImageService } from './infrastructure/media/image.service';
import { JobQueueService } from './infrastructure/queue/job-queue.service';
import { SignalRController, SignalRService } from './infrastructure/realtime/signalr.service';
import { StorageService } from './infrastructure/storage/storage.service';
import {
  ActivityController,
  AdminController,
  EmailController,
  ManageController,
  PanelsController,
  ServerController,
  SettingsController,
  StatsController,
  ThemeController,
} from './modules/admin/admin.controllers';
import { AccountController, PluginController, UsersController } from './modules/auth/auth.controllers';
import { AccessControlService, JwtOrAuthKeyGuard } from './modules/auth/auth.guards';
import { AuthService } from './modules/auth/auth.service';
import { RoleHierarchyService } from './modules/auth/role-hierarchy.service';
import { RoleController } from './modules/auth/role.controller';
import {
  ChapterController,
  FilterController,
  SearchController,
  SeriesController,
  StreamController,
  VolumeController,
} from './modules/catalog/catalog.controllers';
import { CatalogDeletionService } from './modules/catalog/catalog-deletion.service';
import {
  CblController,
  CollectionController,
  ReadingListController,
  WantToReadController,
} from './modules/catalog/collections.controllers';
import {
  MetadataController,
  PersonController,
  RatingController,
  ReviewController,
} from './modules/catalog/metadata.controllers';
import {
  AdminLandingCarouselController,
  AdminLandingHeroController,
  AdminLandingShelfController,
  LandingCarouselService,
  PublicLandingCarouselController,
  PublicLandingHeroController,
  PublicLandingShelfController,
} from './modules/admin/landing-carousel.controller';
import { HealthController, LocaleController } from './modules/health/health.controller';
import { AnalyticsCollectorService } from './modules/analytics/analytics-collector.service';
import { AnalyticsController } from './modules/analytics/analytics.controller';
import { IngestAuthController, WellKnownOidcController } from './modules/ingest/ingest-auth.controller';
import { IngestAuthService } from './modules/ingest/ingest-auth.service';
import { IngestController } from './modules/ingest/ingest.controller';
import { IngestAuthGuard } from './modules/ingest/ingest.guard';
import { IngestService } from './modules/ingest/ingest.service';
import { AnnotationController, BookController, FontController } from './modules/integrations/book.controllers';
import {
  DeviceController,
  KavitaPlusAuditController,
  KoboAnnotationController,
  KoboController,
  KoreaderController,
  LicenseController,
  OAuthController,
  OidcController,
  OpdsController,
  ScrobblingController,
  TachiyomiController,
  UploadController,
} from './modules/integrations/external.controllers';
import { LibraryController } from './modules/library/library.controller';
import { ColorScapeController, DownloadController, ImageController } from './modules/reader/image.controller';
import { ReaderController } from './modules/reader/reader.controller';
import { ReadingProfileController } from './modules/reader/reading-profile.controller';
import { FolderWatchService } from './modules/scanner/folder-watch.service';
import { ScannerService } from './modules/scanner/scanner.service';
import { SchedulerService } from './modules/scheduler/scheduler.service';

@Injectable()
class JsonPrimitiveInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const res = context.switchToHttp().getResponse();
    return next.handle().pipe(
      map((data) => {
        if (typeof data === 'boolean' && res && !res.headersSent) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          return JSON.stringify(data);
        }
        return data;
      }),
    );
  }
}

@Global()
@Module({})
class AppConfigModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppConfigModule,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}

@Module({})
export class AppModule implements OnModuleInit {
  constructor(
    private readonly signalR: SignalRService,
    private readonly accessControl: AccessControlService,
  ) {}

  onModuleInit(): void {
    this.signalR.setAccessChecker({
      hasAccessToLibrary: (u, l) => this.accessControl.hasAccessToLibrary(u, l),
      hasAccessToSeries: (u, s) => this.accessControl.hasAccessToSeries(u, s),
    });
  }

  static register(overrides?: Partial<AppConfig>): DynamicModule {
    const config = loadAppConfig(overrides);
    return {
      module: AppModule,
      imports: [
        AppConfigModule.forRoot(config),
        DatabaseModule,
        ScheduleModule.forRoot(),
        JwtModule.register({
          secret: config.jwtSecret,
          signOptions: { expiresIn: config.jwtAccessTtl as any },
        }),
      ],
      controllers: [
        HealthController,
        LocaleController,
        AnalyticsController,
        AdminController,
        AdminLandingCarouselController,
        AdminLandingHeroController,
        AdminLandingShelfController,
        PublicLandingCarouselController,
        PublicLandingHeroController,
        PublicLandingShelfController,
        ActivityController,
        PanelsController,
        AccountController,
        UsersController,
        RoleController,
        PluginController,
        LibraryController,
        SeriesController,
        VolumeController,
        ChapterController,
        SearchController,
        FilterController,
        StreamController,
        MetadataController,
        PersonController,
        RatingController,
        ReviewController,
        CollectionController,
        ReadingListController,
        WantToReadController,
        CblController,
        ReaderController,
        ReadingProfileController,
        ImageController,
        ColorScapeController,
        DownloadController,
        SettingsController,
        ServerController,
        StatsController,
        ThemeController,
        EmailController,
        ManageController,
        BookController,
        AnnotationController,
        FontController,
        OpdsController,
        KoreaderController,
        TachiyomiController,
        KoboController,
        KoboAnnotationController,
        OidcController,
        OAuthController,
        DeviceController,
        LicenseController,
        ScrobblingController,
        KavitaPlusAuditController,
        UploadController,
        IngestController,
        IngestAuthController,
        WellKnownOidcController,
        SignalRController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: JwtOrAuthKeyGuard },
        { provide: APP_INTERCEPTOR, useClass: JsonPrimitiveInterceptor },
        StorageService,
        ArchiveService,
        ImageService,
        JobQueueService,
        SignalRService,
        AnalyticsCollectorService,
        AuthService,
        RoleHierarchyService,
        AccessControlService,
        LandingCarouselService,
        CatalogDeletionService,
        ScannerService,
        FolderWatchService,
        SchedulerService,
        IngestAuthGuard,
        IngestAuthService,
        IngestService,
      ],
      exports: [
        APP_CONFIG,
        StorageService,
        ArchiveService,
        ImageService,
        JobQueueService,
        SignalRService,
        AnalyticsCollectorService,
        AuthService,
        RoleHierarchyService,
        AccessControlService,
        LandingCarouselService,
        ScannerService,
      ],
    };
  }
}
