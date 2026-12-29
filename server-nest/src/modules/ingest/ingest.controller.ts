import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthenticatedRequest, Public } from '../auth/auth.guards';
import { IngestAuthGuard } from './ingest.guard';
import { CreateSessionInput, IngestService } from './ingest.service';

@ApiTags('Ingest')
@Public() // Auth enforced exclusively by scoped IngestAuthGuard below
@UseGuards(IngestAuthGuard)
@Controller('api/ingest')
export class IngestController {
  constructor(private readonly ingest: IngestService) {}

  @Get('capabilities')
  capabilities() {
    return this.ingest.getCapabilities();
  }

  @Get('libraries')
  libraries(@Req() req: AuthenticatedRequest) {
    return this.ingest.listLibraries(req.user);
  }

  @Post('sessions')
  @HttpCode(200)
  createSession(@Req() req: AuthenticatedRequest, @Body() body: CreateSessionInput) {
    return this.ingest.createSession(body, req.user);
  }

  @Get('sessions/:id')
  getSession(@Param('id') id: string) {
    return this.ingest.getSessionStatus(id);
  }

  @Put('sessions/:id/chunks/:index')
  @HttpCode(200)
  uploadChunk(
    @Param('id') id: string,
    @Param('index') indexRaw: string,
    @Headers('x-chunk-sha256') chunkSha256: string | undefined,
    @Req() req: Request,
  ) {
    const idx = Number(indexRaw);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new BadRequestException('Invalid chunk index');
    }
    return this.ingest.writeChunkStream(id, idx, req, chunkSha256);
  }

  @Post('sessions/:id/complete')
  @HttpCode(200)
  complete(@Param('id') id: string) {
    return this.ingest.completeSession(id);
  }

  @Delete('sessions/:id')
  abort(@Param('id') id: string) {
    return this.ingest.abortSession(id);
  }

  @Get('jobs/:jobId')
  getJob(@Param('jobId') jobIdRaw: string) {
    const id = Number(jobIdRaw);
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException('Invalid jobId');
    }
    return this.ingest.getJobStatus(id);
  }
}
