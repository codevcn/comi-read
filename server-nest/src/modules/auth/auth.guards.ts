import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { IsNull, In, Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { Headers, PolicyConstants } from '../../common/constants';
import { AgeRating } from '../../common/enums';
import { isValidAuthKeyFormat } from '../../common/password-hasher';
import {
  AppUser,
  AppUserAuthKey,
  Chapter,
  Library,
  LibrarySeries,
  RefreshToken,
  Series,
  Volume,
} from '../../infrastructure/database/entities';
import { RoleHierarchyService } from './role-hierarchy.service';

export const IS_PUBLIC_KEY = 'isPublic';
export const ROLES_KEY = 'roles';
export const ALLOW_DISALLOW_ROLE_KEY = 'disallowRoles';

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const RequireRoles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);
export const DisallowRoles = (...roles: string[]) => SetMetadata(ALLOW_DISALLOW_ROLE_KEY, roles);

export interface AuthenticatedPrincipal {
  userId: number;
  username: string;
  email: string;
  /** Expanded effective roles evaluated from DB `RoleInclusions`. */
  roles: string[];
  /** Directly assigned roles stored in `AspNetUserRoles`. */
  directRoles: string[];
  isAdmin: boolean;
  ageRestriction: AgeRating;
  ageRestrictionIncludeUnknowns: boolean;
  authType: 'JWT' | 'AuthKey' | 'OIDC';
  authKey?: string;
  sessionId?: number;
  clientId?: string;
  scope?: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedPrincipal;
}

@Injectable()
export class AccessControlService {
  constructor(
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(LibrarySeries) private readonly librarySeriesRepo: Repository<LibrarySeries>,
    @InjectRepository(Series) private readonly seriesRepo: Repository<Series>,
    @InjectRepository(Volume) private readonly volumeRepo: Repository<Volume>,
    @InjectRepository(Chapter) private readonly chapterRepo: Repository<Chapter>,
    private readonly roleHierarchy: RoleHierarchyService,
  ) {}

  private async getBaseLibraryAccessContext(userId: number, isAdmin?: boolean) {
    if (isAdmin) {
      const libs = await this.libraryRepo.find({ select: { id: true } });
      return { allIds: libs.map((l) => l.id), user: null };
    }
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: { libraries: true, userRoles: { role: true } },
    });
    if (!user) return { allIds: [] as number[], user: null };
    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
    if (effectiveRoles.includes(PolicyConstants.AdminRole)) {
      const libs = await this.libraryRepo.find({ select: { id: true } });
      return { allIds: libs.map((l) => l.id), user: null };
    }
    return { allIds: null, user };
  }

  async getAccessibleLibraryIds(userId: number, isAdmin?: boolean): Promise<number[]> {
    const { allIds, user } = await this.getBaseLibraryAccessContext(userId, isAdmin);
    if (allIds !== null) return allIds;
    if (!user) return [];
    const [owned, shared] = await Promise.all([
      this.libraryRepo.find({ where: { ownerUserId: userId }, select: { id: true } }),
      this.libraryRepo.find({ where: { ownerUserId: IsNull(), isShared: true }, select: { id: true } }),
    ]);
    const idSet = new Set<number>();
    for (const l of user.libraries ?? []) idSet.add(l.id);
    for (const l of owned) idSet.add(l.id);
    for (const l of shared) idSet.add(l.id);
    return [...idSet];
  }

  /**
   * Libraries a user may upload/ingest into: explicit AppUserLibrary grants + owned personal libraries.
   * Excludes read-only Community Libraries (`isShared = true`) unless explicitly granted.
   */
  async getUploadableLibraryIds(userId: number, isAdmin?: boolean): Promise<number[]> {
    const { allIds, user } = await this.getBaseLibraryAccessContext(userId, isAdmin);
    if (allIds !== null) return allIds;
    if (!user) return [];
    const owned = await this.libraryRepo.find({
      where: { ownerUserId: userId },
      select: { id: true },
    });
    const idSet = new Set<number>();
    for (const l of user.libraries ?? []) idSet.add(l.id);
    for (const l of owned) idSet.add(l.id);
    return [...idSet];
  }

  async canUploadToLibrary(userId: number, libraryId: number, isAdmin?: boolean): Promise<boolean> {
    const ids = await this.getUploadableLibraryIds(userId, isAdmin);
    return ids.includes(libraryId);
  }

  async hasAccessToLibrary(userId: number, libraryId: number, isAdmin?: boolean): Promise<boolean> {
    const ids = await this.getAccessibleLibraryIds(userId, isAdmin);
    return ids.includes(libraryId);
  }

  async canManageLibrary(userId: number, libraryId: number, isAdmin?: boolean): Promise<boolean> {
    if (isAdmin) return true;
    const lib = await this.libraryRepo.findOne({
      where: { id: libraryId },
      select: { id: true, ownerUserId: true },
    });
    if (!lib) return false;
    return lib.ownerUserId === userId;
  }

  isAgeRatingAllowed(
    contentRating: AgeRating,
    userRestriction: AgeRating,
    includeUnknowns: boolean,
  ): boolean {
    if (userRestriction === AgeRating.NotApplicable) return true;
    if (contentRating === AgeRating.Unknown) return includeUnknowns;
    if (contentRating === AgeRating.NotApplicable) return true;
    return contentRating <= userRestriction;
  }

  async getSeriesIdsInLibraries(libraryIds: number[]): Promise<number[]> {
    if (libraryIds.length === 0) return [];
    const rows = await this.librarySeriesRepo.find({
      where: { libraryId: In(libraryIds) },
      select: { seriesId: true },
    });
    return [...new Set(rows.map((r) => r.seriesId))];
  }

  async getSeriesMembershipMap(libraryIds: number[]): Promise<Map<number, Set<number>>> {
    const map = new Map<number, Set<number>>();
    if (libraryIds.length === 0) return map;
    const rows = await this.librarySeriesRepo.find({
      where: { libraryId: In(libraryIds) },
      select: { libraryId: true, seriesId: true },
    });
    for (const r of rows) {
      let set = map.get(r.seriesId);
      if (!set) {
        set = new Set<number>();
        map.set(r.seriesId, set);
      }
      set.add(r.libraryId);
    }
    return map;
  }

  async getLibraryIdsForSeries(seriesId: number): Promise<number[]> {
    const rows = await this.librarySeriesRepo.find({
      where: { seriesId },
      select: { libraryId: true },
    });
    return rows.map((r) => r.libraryId);
  }

  /**
   * Resolves an accessible effective library (id/name/type) for each series so
   * non-admin users linked via `LibrarySeries` never get routed to a private
   * home library (e.g. `library/1`) and bounced back to `/home` by `libraryAccessGuard`.
   * Physical `Series.libraryId` in DB remains untouched for scanner & analytics.
   */
  async resolveEffectiveLibraryMap(
    userId: number,
    seriesList: Array<{ id: number; libraryId: number; library?: { id?: number; name?: string; type?: number } | null }>,
    options?: {
      isAdmin?: boolean;
      preferredLibraryIds?: number[];
      allowedLibraryIds?: number[];
      membership?: Map<number, Set<number>>;
    },
  ): Promise<Map<number, { libraryId: number; libraryName: string; libraryType: number; isVirtualLink: boolean }>> {
    const out = new Map<number, { libraryId: number; libraryName: string; libraryType: number; isVirtualLink: boolean }>();
    if (seriesList.length === 0) return out;

    const isAdmin = Boolean(options?.isAdmin);
    const allowedIds = options?.allowedLibraryIds ?? (await this.getAccessibleLibraryIds(userId, isAdmin));
    const allowedSet = new Set(allowedIds);
    const preferred = (options?.preferredLibraryIds ?? []).filter((id) => Number.isInteger(id) && id > 0 && allowedSet.has(id));

    const needMembershipIds = new Set<number>();
    for (const s of seriesList) {
      if (preferred.length > 0 || !allowedSet.has(s.libraryId)) {
        needMembershipIds.add(s.id);
      }
    }

    let membership = options?.membership;
    if (!membership && needMembershipIds.size > 0 && allowedIds.length > 0) {
      const rows = await this.librarySeriesRepo.find({
        where: { seriesId: In([...needMembershipIds]), libraryId: In(allowedIds) },
        select: { libraryId: true, seriesId: true },
      });
      membership = new Map<number, Set<number>>();
      for (const r of rows) {
        let set = membership.get(r.seriesId);
        if (!set) {
          set = new Set<number>();
          membership.set(r.seriesId, set);
        }
        set.add(r.libraryId);
      }
    }

    const chosenIdBySeries = new Map<number, number>();
    const missingMetaLibIds = new Set<number>();

    for (const s of seriesList) {
      let chosenId = 0;
      const memberLibs = membership?.get(s.id);

      if (preferred.length > 0) {
        const hit = preferred.find((pid) => memberLibs?.has(pid));
        if (hit !== undefined) chosenId = hit;
      }
      if (chosenId === 0 && allowedSet.has(s.libraryId)) {
        chosenId = s.libraryId;
      }
      if (chosenId === 0 && memberLibs && memberLibs.size > 0) {
        const accessibleMembers = [...memberLibs].filter((lid) => allowedSet.has(lid)).sort((a, b) => a - b);
        if (accessibleMembers.length > 0) chosenId = accessibleMembers[0];
      }
      if (chosenId === 0 && isAdmin) {
        chosenId = s.libraryId;
      }

      chosenIdBySeries.set(s.id, chosenId);
      if (chosenId > 0 && (!s.library || chosenId !== s.libraryId || !s.library.name)) {
        missingMetaLibIds.add(chosenId);
      }
    }

    const libInfoMap = new Map<number, { name: string; type: number }>();
    if (missingMetaLibIds.size > 0) {
      const libs = await this.libraryRepo.find({
        where: { id: In([...missingMetaLibIds]) },
        select: { id: true, name: true, type: true },
      });
      for (const l of libs) {
        libInfoMap.set(l.id, { name: l.name, type: l.type });
      }
    }

    for (const s of seriesList) {
      const chosenId = chosenIdBySeries.get(s.id) ?? 0;
      const fromRelation = chosenId === s.libraryId ? s.library : null;
      const fetched = libInfoMap.get(chosenId);
      out.set(s.id, {
        libraryId: chosenId,
        libraryName: fromRelation?.name ?? fetched?.name ?? '',
        libraryType: fromRelation?.type ?? fetched?.type ?? 0,
        isVirtualLink: chosenId > 0 && chosenId !== s.libraryId,
      });
    }

    return out;
  }

  async resolveEffectiveLibraryForSeries(
    userId: number,
    series: { id: number; libraryId: number; library?: { id?: number; name?: string; type?: number } | null },
    principal?: Partial<AuthenticatedPrincipal>,
    preferredLibraryIds?: number[],
  ): Promise<{ libraryId: number; libraryName: string; libraryType: number; isVirtualLink: boolean }> {
    const isAdmin = principal?.isAdmin ?? (await this.isUserAdmin(userId));
    const map = await this.resolveEffectiveLibraryMap(userId, [series], { isAdmin, preferredLibraryIds });
    return (
      map.get(series.id) ?? {
        libraryId: isAdmin ? series.libraryId : 0,
        libraryName: isAdmin ? series.library?.name ?? '' : '',
        libraryType: isAdmin ? series.library?.type ?? 0 : 0,
        isVirtualLink: false,
      }
    );
  }

  async hasAccessToSeries(
    userId: number,
    seriesId: number,
    principal?: Partial<AuthenticatedPrincipal>,
  ): Promise<boolean> {
    return (await this.findAccessibleSeries(userId, seriesId, principal)) !== null;
  }

  async findAccessibleSeries(
    userId: number,
    seriesId: number,
    principal?: Partial<AuthenticatedPrincipal>,
  ): Promise<Series | null> {
    const series = await this.seriesRepo.findOne({
      where: { id: seriesId },
      relations: { metadata: true },
    });
    if (!series) return null;
    const isAdmin = principal?.isAdmin ?? (await this.isUserAdmin(userId));
    if (isAdmin) return series;
    const accessibleLibIds = await this.getAccessibleLibraryIds(userId, false);
    if (accessibleLibIds.length === 0) return null;
    const link = await this.librarySeriesRepo.findOne({
      where: { seriesId, libraryId: In(accessibleLibIds) },
      select: { libraryId: true },
    });
    if (!link) return null;
    const rating = series.metadata?.ageRating ?? AgeRating.Unknown;
    if (principal?.ageRestriction !== undefined && principal.ageRestrictionIncludeUnknowns !== undefined) {
      return this.isAgeRatingAllowed(rating, principal.ageRestriction, principal.ageRestrictionIncludeUnknowns) ? series : null;
    }
    const user = await this.userRepo.findOne({ where: { id: userId } });
    return user && this.isAgeRatingAllowed(rating, user.ageRestriction, user.ageRestrictionIncludeUnknowns) ? series : null;
  }

  async hasAccessToVolume(userId: number, volumeId: number, principal?: Partial<AuthenticatedPrincipal>): Promise<boolean> {
    const vol = await this.volumeRepo.findOne({ where: { id: volumeId } });
    if (!vol) return false;
    return this.hasAccessToSeries(userId, vol.seriesId, principal);
  }

  async hasAccessToChapter(
    userId: number,
    chapterId: number,
    principal?: Partial<AuthenticatedPrincipal>,
  ): Promise<boolean> {
    const chapter = await this.chapterRepo.findOne({
      where: { id: chapterId },
      relations: { volume: true },
    });
    if (!chapter || !chapter.volume) return false;
    const okSeries = await this.hasAccessToSeries(userId, chapter.volume.seriesId, principal);
    if (!okSeries) return false;
    const isAdmin = principal?.isAdmin ?? (await this.isUserAdmin(userId));
    if (isAdmin) return true;
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) return false;
    if (chapter.ageRating !== AgeRating.Unknown) {
      return this.isAgeRatingAllowed(chapter.ageRating, user.ageRestriction, user.ageRestrictionIncludeUnknowns);
    }
    return true;
  }

  async isUserAdmin(userId: number): Promise<boolean> {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: { userRoles: { role: true } },
    });
    if (!user) return false;
    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effective = await this.roleHierarchy.expandRoles(directRoles);
    return effective.includes(PolicyConstants.AdminRole);
  }

  assertDownloadAllowed(principal: AuthenticatedPrincipal): void {
    if (!principal.roles.includes(PolicyConstants.DownloadRole)) {
      throw new ForbiddenException('You do not have download permissions');
    }
  }

  assertBookmarkAllowed(principal: AuthenticatedPrincipal): void {
    if (!principal.roles.includes(PolicyConstants.BookmarkRole)) {
      throw new ForbiddenException('You do not have bookmark permissions');
    }
  }

  assertAdmin(principal: AuthenticatedPrincipal): void {
    if (!principal.roles.includes(PolicyConstants.AdminRole)) {
      throw new ForbiddenException('Admin role required');
    }
  }
}

@Injectable()
export class JwtOrAuthKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly jwtService: JwtService,
    private readonly roleHierarchy: RoleHierarchyService,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    @InjectRepository(AppUserAuthKey) private readonly authKeyRepo: Repository<AppUserAuthKey>,
    @InjectRepository(RefreshToken) private readonly refreshRepo: Repository<RefreshToken>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const principal = await this.tryAuthenticate(req);
    if (principal) {
      req.user = principal;
    }

    if (isPublic) return true;

    if (!principal) {
      throw new UnauthorizedException('Unauthorized');
    }

    // Evaluate strictly against effective roles expanded from DB RoleInclusions (no hardcoded Admin bypass)
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requiredRoles && requiredRoles.length > 0) {
      const hasAny = requiredRoles.some((role) => principal.roles.includes(role));
      if (!hasAny) {
        throw new ForbiddenException('Insufficient permissions');
      }
    }

    const disallowedRoles = this.reflector.getAllAndOverride<string[]>(ALLOW_DISALLOW_ROLE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (disallowedRoles && disallowedRoles.length > 0) {
      if (disallowedRoles.some((role) => principal.roles.includes(role))) {
        throw new ForbiddenException('Role is not permitted for this operation');
      }
    }

    return true;
  }

  private extractAuthKey(req: Request): string | undefined {
    const q = req.query?.apiKey;
    if (typeof q === 'string' && q.length > 0) return q;
    const h = req.headers[Headers.ApiKey];
    if (typeof h === 'string' && h.length > 0) return h;
    const p = req.params?.apiKey;
    if (typeof p === 'string' && p.length > 0) return p;
    return undefined;
  }

  private extractBearerToken(req: Request): string | undefined {
    const h = req.headers.authorization;
    if (typeof h === 'string' && h.toLowerCase().startsWith('bearer ')) {
      return h.slice(7).trim();
    }
    const q = req.query?.access_token;
    if (typeof q === 'string' && q.length > 0) return q;
    return undefined;
  }

  private async buildPrincipal(
    user: AppUser,
    authType: 'JWT' | 'AuthKey' | 'OIDC',
    authKey?: string,
    extra?: { sessionId?: number; clientId?: string; scope?: string },
  ): Promise<AuthenticatedPrincipal | null> {
    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
    if (!effectiveRoles.includes(PolicyConstants.LoginRole)) {
      return null;
    }
    return {
      userId: user.id,
      username: user.userName,
      email: user.email,
      roles: effectiveRoles,
      directRoles,
      isAdmin: effectiveRoles.includes(PolicyConstants.AdminRole),
      ageRestriction: user.ageRestriction,
      ageRestrictionIncludeUnknowns: user.ageRestrictionIncludeUnknowns,
      authType,
      authKey,
      sessionId: extra?.sessionId,
      clientId: extra?.clientId,
      scope: extra?.scope,
    };
  }

  private async tryAuthenticate(req: Request): Promise<AuthenticatedPrincipal | null> {
    const apiKey = this.extractAuthKey(req);
    if (apiKey) {
      if (!isValidAuthKeyFormat(apiKey)) return null;
      const keyEntity = await this.authKeyRepo.findOne({
        where: { key: apiKey },
        relations: { appUser: { userRoles: { role: true } } },
      });
      if (!keyEntity || !keyEntity.appUser) return null;
      if (keyEntity.expiresAtUtc && new Date(keyEntity.expiresAtUtc).getTime() <= Date.now()) {
        return null;
      }
      void this.authKeyRepo.update(
        { id: keyEntity.id },
        { lastAccessedAtUtc: new Date().toISOString() },
      );
      return this.buildPrincipal(keyEntity.appUser, 'AuthKey', apiKey);
    }

    const token = this.extractBearerToken(req);
    if (!token) return null;
    try {
      const payload = await this.jwtService.verifyAsync<Record<string, any>>(token, {
        secret: this.config.jwtSecret,
      });
      const userId = Number(payload.nameid ?? payload.sub);
      if (!Number.isInteger(userId) || userId <= 0) return null;

      let authType: 'JWT' | 'OIDC' = 'JWT';
      let sessionId: number | undefined;
      if (payload.sid !== undefined && payload.sid !== null) {
        const sid = Number(payload.sid);
        if (!Number.isInteger(sid) || sid <= 0) return null;
        const rt = await this.refreshRepo.findOne({ where: { id: sid, appUserId: userId } });
        if (!rt || rt.revoked || new Date(rt.expiresAtUtc).getTime() <= Date.now()) {
          return null;
        }
        authType = 'OIDC';
        sessionId = sid;
      }

      const user = await this.userRepo.findOne({
        where: { id: userId },
        relations: { userRoles: { role: true } },
      });
      if (!user) return null;
      return this.buildPrincipal(user, authType, undefined, {
        sessionId,
        clientId: typeof payload.client_id === 'string' ? payload.client_id : undefined,
        scope: typeof payload.scope === 'string' ? payload.scope : undefined,
      });
    } catch {
      return null;
    }
  }
}
