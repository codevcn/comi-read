import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  BookPageLayoutMode,
  LayoutMode,
  PageSplitOption,
  PdfBookMode,
  PdfScrollMode,
  PdfSpreadMode,
  PdfTheme,
  ReaderMode,
  ReadingDirection,
  ReadingProfileKind,
  ScalingOption,
  WritingStyle,
} from '../../common/enums';
import { normalizeSeriesName } from '../../common/path-safety';
import { AppUserReadingProfile, Series } from '../../infrastructure/database/entities';
import { AccessControlService, AuthenticatedRequest } from '../auth/auth.guards';

const VALID_BREAKPOINTS = new Set([0, 768, 1280, 1440]);

@ApiTags('ReadingProfile')
@Controller('api/reading-profile')
export class ReadingProfileController {
  constructor(
    @InjectRepository(AppUserReadingProfile) private readonly repo: Repository<AppUserReadingProfile>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    private readonly accessControl: AccessControlService,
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

  private async resolveEffectiveEntity(
    userId: number,
    libraryId: number,
    seriesId: number,
    skipImplicit: boolean,
  ): Promise<AppUserReadingProfile> {
    const profiles = await this.repo.find({ where: { appUserId: userId }, order: { id: 'ASC' } });
    if (!skipImplicit) {
      const imp = profiles.find((p) => p.kind === ReadingProfileKind.Implicit && (p.seriesIds ?? []).includes(seriesId));
      if (imp) return imp;
    }
    const userSeries = profiles.find((p) => p.kind === ReadingProfileKind.User && (p.seriesIds ?? []).includes(seriesId));
    if (userSeries) return userSeries;
    const userLib = profiles.find((p) => p.kind === ReadingProfileKind.User && (p.libraryIds ?? []).includes(libraryId));
    if (userLib) return userLib;
    return this.ensureDefault(userId);
  }

  private async saveAndReload(entity: AppUserReadingProfile): Promise<AppUserReadingProfile> {
    const saved = await this.repo.save(entity);
    return (await this.repo.findOne({ where: { id: saved.id } })) ?? saved;
  }

  private toDto(p: AppUserReadingProfile) {
    const toNumArray = (v: unknown): number[] =>
      Array.isArray(v)
        ? v.map(Number).filter(Number.isInteger)
        : typeof v === 'number' && Number.isInteger(v)
          ? [v]
          : [];
    const rawBp = Number(p.disableWidthOverride);
    const disableWidthOverride = VALID_BREAKPOINTS.has(rawBp) ? rawBp : 0;
    const widthOverride = typeof p.widthOverride === 'number' && p.widthOverride > 0 ? p.widthOverride : null;
    return {
      ...p,
      seriesIds: toNumArray(p.seriesIds),
      libraryIds: toNumArray(p.libraryIds),
      deviceIds: toNumArray(p.deviceIds),
      userId: p.appUserId,
      widthOverride,
      disableWidthOverride,
      bookReaderThemeName: p.bookThemeName || 'Dark',
      bookReaderDisableBookmarkIcon: false,
    };
  }

  private normalizeFields(body: Record<string, any>, base?: Partial<AppUserReadingProfile>): Partial<AppUserReadingProfile> {
    const pickNum = (val: unknown, fallback: number): number => {
      if (val === null || val === undefined || val === '') return fallback;
      const n = Number(val);
      return Number.isFinite(n) ? Math.trunc(n) : fallback;
    };
    const pickBool = (val: unknown, fallback: boolean): boolean => {
      if (val === null || val === undefined) return fallback;
      return Boolean(val);
    };
    const pickStr = (val: unknown, fallback: string): string => {
      if (typeof val !== 'string' || val.trim() === '') return fallback;
      return val;
    };

    const rawWidth = body.widthOverride;
    const widthOverride =
      rawWidth === null || rawWidth === undefined || rawWidth === ''
        ? 0
        : Math.max(0, Math.min(100, Math.trunc(Number(rawWidth) || 0)));

    const rawBp = body.disableWidthOverride !== undefined ? Number(body.disableWidthOverride) : Number(base?.disableWidthOverride ?? 0);
    const disableWidthOverride = VALID_BREAKPOINTS.has(rawBp) ? rawBp : 0;

    return {
      readingDirection: pickNum(body.readingDirection, base?.readingDirection ?? ReadingDirection.LeftToRight),
      scalingOption: pickNum(body.scalingOption, base?.scalingOption ?? ScalingOption.Automatic),
      pageSplitOption: pickNum(body.pageSplitOption, base?.pageSplitOption ?? PageSplitOption.SplitRightToLeft),
      readerMode: pickNum(body.readerMode, base?.readerMode ?? ReaderMode.LeftRight),
      layoutMode: pickNum(body.layoutMode, base?.layoutMode ?? LayoutMode.Single),
      autoCloseMenu: pickBool(body.autoCloseMenu, base?.autoCloseMenu ?? false),
      showScreenHints: pickBool(body.showScreenHints, base?.showScreenHints ?? true),
      emulateBook: pickBool(body.emulateBook, base?.emulateBook ?? false),
      swipeToPaginate: pickBool(body.swipeToPaginate, base?.swipeToPaginate ?? false),
      allowAutomaticWebtoonReaderDetection: pickBool(
        body.allowAutomaticWebtoonReaderDetection,
        base?.allowAutomaticWebtoonReaderDetection ?? true,
      ),
      backgroundColor: pickStr(body.backgroundColor, base?.backgroundColor ?? '#000000'),
      widthOverride,
      disableWidthOverride,

      bookReaderFontSize: pickNum(body.bookReaderFontSize, base?.bookReaderFontSize ?? 100),
      bookReaderFontFamily: pickStr(body.bookReaderFontFamily, base?.bookReaderFontFamily ?? 'default'),
      bookReaderLineSpacing: pickNum(body.bookReaderLineSpacing, base?.bookReaderLineSpacing ?? 100),
      bookReaderMargin: pickNum(body.bookReaderMargin, base?.bookReaderMargin ?? 15),
      bookReaderReadingDirection: pickNum(
        body.bookReaderReadingDirection,
        base?.bookReaderReadingDirection ?? ReadingDirection.LeftToRight,
      ),
      bookReaderTapToPaginate: pickBool(body.bookReaderTapToPaginate, base?.bookReaderTapToPaginate ?? false),
      bookReaderLayoutMode: pickNum(body.bookReaderLayoutMode, base?.bookReaderLayoutMode ?? BookPageLayoutMode.Default),
      bookThemeName: pickStr(body.bookReaderThemeName ?? body.bookThemeName, base?.bookThemeName ?? 'Dark'),
      bookReaderWritingStyle: pickNum(body.bookReaderWritingStyle, base?.bookReaderWritingStyle ?? WritingStyle.Horizontal),
      bookReaderImmersiveMode: pickBool(body.bookReaderImmersiveMode, base?.bookReaderImmersiveMode ?? false),

      pdfTheme: pickNum(body.pdfTheme, base?.pdfTheme ?? PdfTheme.Dark),
      pdfScrollMode: pickNum(body.pdfScrollMode, base?.pdfScrollMode ?? PdfScrollMode.Vertical),
      pdfSpreadMode: pickNum(body.pdfSpreadMode, base?.pdfSpreadMode ?? PdfSpreadMode.None),
      pdfBookMode: pickNum(body.pdfBookMode, base?.pdfBookMode ?? PdfBookMode.Default),
    };
  }

  @Get('all')
  async getAll(@Req() req: AuthenticatedRequest) {
    await this.ensureDefault(req.user!.userId);
    const rows = await this.repo.find({ where: { appUserId: req.user!.userId }, order: { id: 'ASC' } });
    return rows.filter((p) => p.kind !== ReadingProfileKind.Implicit).map((p) => this.toDto(p));
  }

  @Get('library')
  async getForLibrary(@Req() req: AuthenticatedRequest, @Query('libraryId') libraryId: string) {
    const id = Number(libraryId);
    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId }, order: { id: 'ASC' } });
    return profiles
      .filter((p) => p.kind === ReadingProfileKind.User && (p.libraryIds ?? []).includes(id))
      .map((p) => this.toDto(p));
  }

  @Get('series')
  async getForSeries(@Req() req: AuthenticatedRequest, @Query('seriesId') seriesId: string) {
    const id = Number(seriesId);
    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId }, order: { id: 'ASC' } });
    return profiles
      .filter((p) => p.kind === ReadingProfileKind.User && (p.seriesIds ?? []).includes(id))
      .map((p) => this.toDto(p));
  }

  @Get(':libraryId/:seriesId')
  async getEffective(
    @Req() req: AuthenticatedRequest,
    @Param('libraryId', ParseIntPipe) libraryId: number,
    @Param('seriesId', ParseIntPipe) seriesId: number,
    @Query('skipImplicit') skipImplicit?: string,
  ) {
    const found = await this.resolveEffectiveEntity(req.user!.userId, libraryId, seriesId, skipImplicit === 'true');
    return this.toDto(found);
  }

  @Post('create')
  async create(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const name = String(body?.name ?? 'Custom Profile').trim() || 'Custom Profile';
    const fields = this.normalizeFields(body ?? {});
    const entity = this.repo.create({
      ...fields,
      appUserId: req.user!.userId,
      name,
      normalizedName: normalizeSeriesName(name),
      kind: ReadingProfileKind.User,
      seriesIds: [],
      libraryIds: [],
      deviceIds: Array.isArray(body?.deviceIds) ? body.deviceIds.map(Number).filter(Number.isInteger) : [],
    });
    return this.toDto(await this.saveAndReload(entity));
  }

  @Post()
  @HttpCode(200)
  async update(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const id = Number(body?.id);
    const existing = await this.repo.findOne({ where: { id, appUserId: req.user!.userId } });
    if (!existing) throw new NotFoundException('Reading profile not found');
    const fields = this.normalizeFields(body ?? {}, existing);
    Object.assign(existing, fields);
    if (typeof body?.name === 'string' && body.name.trim()) {
      existing.name = body.name.trim();
      existing.normalizedName = normalizeSeriesName(existing.name);
    }
    return this.toDto(await this.saveAndReload(existing));
  }

  @Delete()
  async remove(@Req() req: AuthenticatedRequest, @Query('profileId') profileId: string) {
    const existing = await this.repo.findOne({ where: { id: Number(profileId), appUserId: req.user!.userId } });
    if (!existing) throw new NotFoundException('Reading profile not found');
    if (existing.kind === ReadingProfileKind.Default) {
      throw new BadRequestException('Cannot delete the default reading profile');
    }
    await this.repo.delete({ id: existing.id, appUserId: req.user!.userId });
    return { ok: true };
  }

  @Post('library/:libraryId')
  @HttpCode(200)
  async bindLibrary(
    @Req() req: AuthenticatedRequest,
    @Param('libraryId', ParseIntPipe) libId: number,
    @Body() body: number[] | { profileId?: number; id?: number; profileIds?: number[] },
  ) {
    const ids = Array.isArray(body)
      ? body.map(Number).filter(Number.isInteger)
      : Array.isArray(body?.profileIds)
        ? body.profileIds.map(Number).filter(Number.isInteger)
        : [Number(body?.profileId ?? body?.id)].filter(Number.isInteger);

    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId } });
    for (const p of profiles) {
      if (p.kind === ReadingProfileKind.User && (p.libraryIds ?? []).includes(libId) && !ids.includes(p.id)) {
        p.libraryIds = p.libraryIds.filter((x) => x !== libId);
        await this.repo.save(p);
      }
    }
    for (const id of ids) {
      const target = profiles.find((p) => p.id === id);
      if (!target) throw new NotFoundException('Reading profile not found');
      if (target.kind === ReadingProfileKind.Default) {
        throw new BadRequestException('Cannot bind the default reading profile');
      }
      if (!(target.libraryIds ?? []).includes(libId)) {
        target.libraryIds = [...(target.libraryIds ?? []), libId];
        await this.repo.save(target);
      }
    }
    return { ok: true };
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
  async bindSeries(
    @Req() req: AuthenticatedRequest,
    @Param('seriesId', ParseIntPipe) sId: number,
    @Body() body: number[] | { profileId?: number; id?: number; profileIds?: number[] },
  ) {
    const ids = Array.isArray(body)
      ? body.map(Number).filter(Number.isInteger)
      : Array.isArray(body?.profileIds)
        ? body.profileIds.map(Number).filter(Number.isInteger)
        : [Number(body?.profileId ?? body?.id)].filter(Number.isInteger);

    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId } });
    // Remove implicit profiles bound to this series and old user bindings
    for (const p of profiles) {
      if (p.kind === ReadingProfileKind.Implicit && (p.seriesIds ?? []).includes(sId)) {
        await this.repo.delete({ id: p.id, appUserId: req.user!.userId });
      } else if (p.kind === ReadingProfileKind.User && (p.seriesIds ?? []).includes(sId) && !ids.includes(p.id)) {
        p.seriesIds = p.seriesIds.filter((x) => x !== sId);
        await this.repo.save(p);
      }
    }
    for (const id of ids) {
      const target = profiles.find((p) => p.id === id);
      if (!target) throw new NotFoundException('Reading profile not found');
      if (target.kind === ReadingProfileKind.Default) {
        throw new BadRequestException('Cannot bind the default reading profile');
      }
      if (!(target.seriesIds ?? []).includes(sId)) {
        target.seriesIds = [...(target.seriesIds ?? []), sId];
        await this.repo.save(target);
      }
    }
    return { ok: true };
  }

  @Delete('series/:seriesId')
  async unbindSeries(@Req() req: AuthenticatedRequest, @Param('seriesId', ParseIntPipe) sId: number) {
    const profiles = await this.repo.find({ where: { appUserId: req.user!.userId } });
    for (const p of profiles) {
      if (p.kind === ReadingProfileKind.Implicit && (p.seriesIds ?? []).includes(sId)) {
        await this.repo.delete({ id: p.id, appUserId: req.user!.userId });
      } else if ((p.seriesIds ?? []).includes(sId)) {
        p.seriesIds = p.seriesIds.filter((x) => x !== sId);
        await this.repo.save(p);
      }
    }
    return { ok: true };
  }

  @Post('series')
  @HttpCode(200)
  async updateSeriesProfile(
    @Req() req: AuthenticatedRequest,
    @Query('libraryId') libraryIdRaw: string,
    @Query('seriesId') seriesIdRaw: string,
    @Body() body: Record<string, any>,
  ) {
    const userId = req.user!.userId;
    const seriesId = Number(seriesIdRaw);
    const libraryId = Number(libraryIdRaw);

    if (Number.isInteger(seriesId) && seriesId > 0) {
      if (!(await this.accessControl.hasAccessToSeries(userId, seriesId, req.user))) {
        throw new ForbiddenException('Access denied');
      }
    }

    const profiles = await this.repo.find({ where: { appUserId: userId }, order: { id: 'ASC' } });
    const existingImplicit = Number.isInteger(seriesId) && seriesId > 0
      ? profiles.find((p) => p.kind === ReadingProfileKind.Implicit && (p.seriesIds ?? []).includes(seriesId))
      : undefined;

    if (existingImplicit) {
      const fields = this.normalizeFields(body ?? {}, existingImplicit);
      Object.assign(existingImplicit, fields);
      return this.toDto(await this.saveAndReload(existingImplicit));
    }

    const parent = await this.resolveEffectiveEntity(
      userId,
      Number.isInteger(libraryId) && libraryId > 0 ? libraryId : 0,
      Number.isInteger(seriesId) && seriesId > 0 ? seriesId : 0,
      true,
    );
    const fields = this.normalizeFields(body ?? {}, parent);
    const implicitName = `Implicit Profile for ${Number.isInteger(seriesId) && seriesId > 0 ? seriesId : Date.now()}`;
    const entity = this.repo.create({
      ...fields,
      appUserId: userId,
      name: implicitName,
      normalizedName: normalizeSeriesName(implicitName),
      kind: ReadingProfileKind.Implicit,
      seriesIds: Number.isInteger(seriesId) && seriesId > 0 ? [seriesId] : [],
      libraryIds: [],
      deviceIds: [],
    });
    return this.toDto(await this.saveAndReload(entity));
  }

  @Post('bulk')
  @HttpCode(200)
  async bulk(
    @Req() req: AuthenticatedRequest,
    @Body() body: { seriesIds: number[]; profileId?: number; profileIds?: number[] },
  ) {
    const ids = Array.isArray(body?.profileIds)
      ? body.profileIds.map(Number).filter(Number.isInteger)
      : [Number(body?.profileId)].filter(Number.isInteger);
    for (const id of ids) {
      const p = await this.repo.findOne({ where: { id, appUserId: req.user!.userId } });
      if (!p) throw new NotFoundException('Profile not found');
      p.seriesIds = [...new Set([...(p.seriesIds ?? []), ...(body.seriesIds ?? [])])];
      await this.repo.save(p);
    }
    return { ok: true };
  }

  @Post('promote')
  @HttpCode(200)
  async promote(
    @Req() req: AuthenticatedRequest,
    @Query('profileId') profileIdQuery?: string,
    @Body() body?: { profileId?: number },
  ) {
    const userId = req.user!.userId;
    const profileId = Number(profileIdQuery ?? body?.profileId);
    const profiles = await this.repo.find({ where: { appUserId: userId }, order: { id: 'ASC' } });
    const target = profiles.find((p) => p.id === profileId);
    if (!target) throw new NotFoundException('Reading profile not found');
    if (target.kind !== ReadingProfileKind.Implicit) {
      throw new BadRequestException('Profile is not implicit');
    }

    const sId = target.seriesIds?.[0];
    if (sId) {
      for (const other of profiles) {
        if (other.id !== target.id && other.kind === ReadingProfileKind.User && (other.seriesIds ?? []).includes(sId)) {
          other.seriesIds = other.seriesIds.filter((x) => x !== sId);
          await this.repo.save(other);
        }
      }
    }

    const series = sId ? await this.seriesRepo.findOne({ where: { id: sId } }) : null;
    const baseName = series ? `${series.name} Reading Profile` : `Reading Profile`;
    let candidate = baseName;
    let counter = 1;
    while (profiles.some((p) => p.id !== target.id && p.name === candidate)) {
      candidate = `${baseName} (${counter++})`;
    }

    target.kind = ReadingProfileKind.User;
    target.name = candidate;
    target.normalizedName = normalizeSeriesName(candidate);
    return this.toDto(await this.saveAndReload(target));
  }

  @Post('update-parent')
  @HttpCode(200)
  async updateParent(
    @Req() req: AuthenticatedRequest,
    @Query('libraryId') libraryIdRaw: string,
    @Query('seriesId') seriesIdRaw: string,
    @Body() body: Record<string, any>,
  ) {
    const userId = req.user!.userId;
    const libraryId = Number(libraryIdRaw);
    const seriesId = Number(seriesIdRaw);

    const parent = await this.resolveEffectiveEntity(
      userId,
      Number.isInteger(libraryId) ? libraryId : 0,
      Number.isInteger(seriesId) ? seriesId : 0,
      true,
    );
    const fields = this.normalizeFields(body ?? {}, parent);
    Object.assign(parent, fields);
    const savedParent = await this.saveAndReload(parent);

    // Delete implicit profile(s) for this series
    const implicitId = Number(body?.id);
    if (Number.isInteger(implicitId) && implicitId !== savedParent.id) {
      const imp = await this.repo.findOne({ where: { id: implicitId, appUserId: userId, kind: ReadingProfileKind.Implicit } });
      if (imp) await this.repo.delete({ id: imp.id, appUserId: userId });
    }
    if (Number.isInteger(seriesId) && seriesId > 0) {
      const all = await this.repo.find({ where: { appUserId: userId, kind: ReadingProfileKind.Implicit } });
      for (const imp of all) {
        if ((imp.seriesIds ?? []).includes(seriesId)) {
          await this.repo.delete({ id: imp.id, appUserId: userId });
        }
      }
    }
    return this.toDto(savedParent);
  }

  @Post('set-devices')
  @HttpCode(200)
  async setDevices(
    @Req() req: AuthenticatedRequest,
    @Query('profileId') profileIdQuery?: string,
    @Body() body?: number[] | { profileId?: number; deviceIds?: number[] },
  ) {
    const profileId = Number(profileIdQuery ?? (Array.isArray(body) ? undefined : body?.profileId));
    const deviceIds = Array.isArray(body) ? body : (body?.deviceIds ?? []);
    const p = await this.repo.findOne({ where: { id: profileId, appUserId: req.user!.userId } });
    if (!p) throw new NotFoundException('Profile not found');
    p.deviceIds = deviceIds.map(Number).filter(Number.isInteger);
    return this.toDto(await this.saveAndReload(p));
  }
}
