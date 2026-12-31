import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Series } from '../../infrastructure/database/entities';
import { AccessControlService, AuthenticatedRequest } from '../auth/auth.guards';
import { AnalyticsCollectorService } from './analytics-collector.service';

@ApiTags('Analytics')
@Controller('api/Analytics')
export class AnalyticsController {
  constructor(
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    private readonly accessControl: AccessControlService,
    private readonly analytics: AnalyticsCollectorService,
  ) {}

  @Post('search-event')
  @HttpCode(204)
  async recordSearchEvent(
    @Req() req: AuthenticatedRequest,
    @Body() body?: { query?: string; seriesId?: number; resultCount?: number },
  ): Promise<void> {
    const rawSeriesId = Number(body?.seriesId);
    let seriesId: number | null = null;
    let libraryId: number | null = null;

    if (Number.isSafeInteger(rawSeriesId) && rawSeriesId > 0) {
      const allowed = await this.accessControl.hasAccessToSeries(req.user!.userId, rawSeriesId, req.user);
      if (allowed) {
        const series = await this.seriesRepo.findOne({
          where: { id: rawSeriesId },
          select: { id: true, libraryId: true },
        });
        if (series) {
          seriesId = series.id;
          libraryId = series.libraryId;
        }
      }
    }

    const resultCount =
      typeof body?.resultCount === 'number' && Number.isFinite(body.resultCount) && body.resultCount >= 0
        ? Math.trunc(body.resultCount)
        : null;

    this.analytics.trackSearchEvent({
      query: typeof body?.query === 'string' ? body.query : null,
      seriesId,
      libraryId,
      resultCount,
    });
  }
}
