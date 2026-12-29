import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ReadingProfileKind } from '../../common/enums';
import { normalizeSeriesName } from '../../common/path-safety';
import { AppUserReadingProfile } from '../../infrastructure/database/entities';
import { AuthenticatedRequest } from '../auth/auth.guards';

@ApiTags('ReadingProfile')
@Controller('api/reading-profile')
export class ReadingProfileController {
  constructor(
    @InjectRepository(AppUserReadingProfile) private readonly repo: Repository<AppUserReadingProfile>,
  ) {}

  private async ensureDefault(userId: number): Promise<AppUserReadingProfile> {
    let def = await this.repo.findOne({ where: { appUserId: userId, kind: ReadingProfileKind.Default } });
    if (!def) {
      def = await this.repo.save(
        this.repo.create({ appUserId: userId, name: 'Default', normalizedName: 'default', kind: ReadingProfileKind.Default }),
      );
    }
    return def;
  }

  private toDto(p: AppUserReadingProfile) {
    const rawBp = p.disableWidthOverride as unknown;
    const disableWidthOverride =
      typeof rawBp === 'number' && [0, 768, 1280, 1440].includes(rawBp) ? rawBp : 0;
    return {
      ...p,
      disableWidthOverride,
      bookReaderThemeName: p.bookThemeName ?? 'Dark',
      bookReaderDisableBookmarkIcon: false,
    };
  }

  private normalizeInput(body: Record<string, any>) {
    const copy = { ...body };
    if (copy.bookReaderThemeName !== undefined && copy.bookThemeName === undefined) {
      copy.bookThemeName = copy.bookReaderThemeName;
    }
    if (copy.disableWidthOverride !== undefined) {
      const bp = Number(copy.disableWidthOverride);
      copy.disableWidthOverride = [0, 768, 1280, 1440].includes(bp) ? Boolean(bp) : false;
    }
    return copy;
  }

  @Get('all')
  async getAll(@Req() req: AuthenticatedRequest) {
    await this.ensureDefault(req.user!.userId);
    const rows = await this.repo.find({ where: { appUserId: req.user!.userId }, order: { id: 'ASC' } });
    return rows.map((p) => this.toDto(p));
  }

  @Get('library')
  async getForLibrary(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string) {
    const id = Number(libraryId);
    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId } });
    const found = profiles.find((p) => (p.libraryIds ?? []).includes(id)) ?? (await this.ensureDefault(req.user!.userId));
    return this.toDto(found);
  }

  @Get('series')
  async getForSeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const id = Number(seriesId);
    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId } });
    const found = profiles.find((p) => (p.seriesIds ?? []).includes(id)) ?? (await this.ensureDefault(req.user!.userId));
    return this.toDto(found);
  }

  @Get(':libraryId/:seriesId')
  async getEffective(
    @Req() req: AuthenticatedRequest,
    @Param('libraryId', ParseIntPipe) libraryId: number,
    @Param('seriesId', ParseIntPipe) seriesId: number,
  ) {
    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId } });
    const found =
      profiles.find((p) => (p.seriesIds ?? []).includes(seriesId)) ??
      profiles.find((p) => (p.libraryIds ?? []).includes(libraryId)) ??
      (await this.ensureDefault(req.user!.userId));
    return this.toDto(found);
  }

  @Post('create')
  async create(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const norm = this.normalizeInput(body);
    const name = String(norm.name ?? 'Custom Profile').trim();
    const entity = this.repo.create({
      ...norm,
      id: undefined,
      appUserId: req.user!.userId,
      name,
      normalizedName: normalizeSeriesName(name),
      kind: ReadingProfileKind.User,
    });
    return this.toDto(await this.repo.save(entity));
  }

  @Post()
  @HttpCode(200)
  async update(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const norm = this.normalizeInput(body);
    const id = Number(norm.id);
    const existing = await this.repo.findOne({ where: { id, appUserId: req.user!.userId } });
    if (!existing) throw new NotFoundException('Reading profile not found');
    Object.assign(existing, norm, { id: existing.id, appUserId: existing.appUserId });
    if (norm.name) existing.normalizedName = normalizeSeriesName(String(norm.name));
    return this.toDto(await this.repo.save(existing));
  }

  @Delete()
  async remove(@Req() req: AuthenticatedRequest, @Query('profileId') profileId: string) {
    await this.repo.delete({ id: Number(profileId), appUserId: req.user!.userId });
    return { ok: true };
  }

  @Post('library/:libraryId')
  @HttpCode(200)
  async bindLibrary(@Req() req: AuthenticatedRequest, @Param('libraryId', ParseIntPipe) libId: number, @Body() body: { profileId?: number; id?: number }) {
    const p = await this.repo.findOne({ where: { id: Number(body.profileId ?? body.id), appUserId: req.user!.userId } });
    if (!p) throw new NotFoundException('Profile not found');
    p.libraryIds = [...new Set([...(p.libraryIds ?? []), libId])];
    return this.repo.save(p);
  }

  @Delete('library/:libraryId')
  async unbindLibrary(@Req() req: AuthenticatedRequest, @Param('libraryId', ParseIntPipe) libId: number) {
    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId } });
    for (const p of profiles) {
      if ((p.libraryIds ?? []).includes(libId)) {
        p.libraryIds = p.libraryIds.filter((x) => x !== libId);
        await this.repo.save(p);
      }
    }
    return { ok: true };
  }

  @Post('series/:seriesId')
  @HttpCode(200)
  async bindSeries(@Req() req: AuthenticatedRequest, @Param('seriesId', ParseIntPipe) sId: number, @Body() body: { profileId?: number; id?: number }) {
    const p = await this.repo.findOne({ where: { id: Number(body.profileId ?? body.id), appUserId: req.user!.userId } });
    if (!p) throw new NotFoundException('Profile not found');
    p.seriesIds = [...new Set([...(p.seriesIds ?? []), sId])];
    return this.repo.save(p);
  }

  @Delete('series/:seriesId')
  async unbindSeries(@Req() req: AuthenticatedRequest, @Param('seriesId', ParseIntPipe) sId: number) {
    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId } });
    for (const p of profiles) {
      if ((p.seriesIds ?? []).includes(sId)) {
        p.seriesIds = p.seriesIds.filter((x) => x !== sId);
        await this.repo.save(p);
      }
    }
    return { ok: true };
  }

  @Post('series')
  @HttpCode(200)
  async updateSeriesProfile(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    return this.create(req, body);
  }

  @Post('bulk')
  @HttpCode(200)
  async bulk(@Req() req: AuthenticatedRequest, @Body() body: { seriesIds: number[]; profileId: number }) {
    const p = await this.repo.findOne({ where: { id: Number(body.profileId), appUserId: req.user!.userId } });
    if (!p) throw new NotFoundException('Profile not found');
    p.seriesIds = [...new Set([...(p.seriesIds ?? []), ...(body.seriesIds ?? [])])];
    return this.repo.save(p);
  }

  @Post('promote')
  @HttpCode(200)
  async promote(@Req() req: AuthenticatedRequest, @Body() body: { profileId?: number }) {
    const p = await this.repo.findOne({ where: { id: Number(body.profileId), appUserId: req.user!.userId } });
    if (!p) throw new NotFoundException('Profile not found');
    p.kind = ReadingProfileKind.User;
    return this.repo.save(p);
  }

  @Post('update-parent')
  @HttpCode(200)
  async updateParent(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    return this.update(req, body);
  }

  @Post('set-devices')
  @HttpCode(200)
  async setDevices(@Req() req: AuthenticatedRequest, @Body() body: { profileId: number; deviceIds: number[] }) {
    const p = await this.repo.findOne({ where: { id: Number(body.profileId), appUserId: req.user!.userId } });
    if (!p) throw new NotFoundException('Profile not found');
    p.deviceIds = body.deviceIds ?? [];
    return this.repo.save(p);
  }
}
