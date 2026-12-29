import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { AuthKeyNames, DEFAULT_ALLOWED_USERNAME_CHARS, PolicyConstants } from '../../common/constants';
import { AgeRating, AuthKeyProvider, IdentityProvider, ServerSettingKey } from '../../common/enums';
import {
  generateAuthKey,
  generateSecureToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../../common/password-hasher';
import {
  AppRole,
  AppUser,
  AppUserAuthKey,
  AppUserPreferences,
  AppUserRole,
  Library,
  RefreshToken,
  ServerSetting,
} from '../../infrastructure/database/entities';
import { SeedService } from '../../infrastructure/database/seed.service';
import { RoleHierarchyService } from './role-hierarchy.service';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 10 * 60 * 1000;

const DEFAULT_SOCIAL_PREFERENCES = {
  shareReviews: false,
  shareAnnotations: false,
  viewOtherAnnotations: false,
  socialLibraries: [] as number[],
  socialMaxAgeRating: AgeRating.NotApplicable,
  socialIncludeUnknowns: false,
  shareProfile: false,
};

const DEFAULT_OPDS_PREFERENCES = {
  embedProgressIndicator: false,
  includeContinueFrom: false,
};

const DEFAULT_KOBO_SYNC_PREFERENCES = {
  syncItemLimit: 25,
  forwardToKoboStore: false,
  createOnDeckCollection: false,
  librarySyncEnabled: false,
  syncLibraries: [] as number[],
  readingListSyncEnabled: false,
  syncReadingLists: [] as number[],
  collectionSyncEnabled: false,
  syncCollections: [] as number[],
  managedCollection: 0,
};

@Injectable()
export class AuthService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly jwtService: JwtService,
    private readonly dataSource: DataSource,
    private readonly seedService: SeedService,
    private readonly roleHierarchy: RoleHierarchyService,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    @InjectRepository(AppRole) private readonly roleRepo: Repository<AppRole>,
    @InjectRepository(AppUserRole) private readonly userRoleRepo: Repository<AppUserRole>,
    @InjectRepository(AppUserPreferences) private readonly prefsRepo: Repository<AppUserPreferences>,
    @InjectRepository(AppUserAuthKey) private readonly authKeyRepo: Repository<AppUserAuthKey>,
    @InjectRepository(RefreshToken) private readonly refreshRepo: Repository<RefreshToken>,
    @InjectRepository(Library) private readonly libraryRepo: Repository<Library>,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
  ) {}

  async hasAdminUser(): Promise<boolean> {
    const adminRole = await this.roleRepo.findOne({
      where: { normalizedName: PolicyConstants.AdminRole.toUpperCase() },
    });
    if (!adminRole) return false;
    const count = await this.userRoleRepo.count({ where: { roleId: adminRole.id } });
    return count > 0;
  }

  async isPublicRegistrationEnabled(): Promise<boolean> {
    const row = await this.settingRepo.findOne({ where: { key: ServerSettingKey.AllowPublicRegistration } });
    if (!row) return true;
    return row.value !== 'false';
  }

  async createTokensForUser(user: AppUser): Promise<{ token: string; refreshToken: string }> {
    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
    const payload = {
      nameid: String(user.id),
      sub: String(user.id),
      unique_name: user.userName,
      name: user.userName,
      email: user.email,
      role: effectiveRoles,
      iss: 'ComiRead',
    };
    const token = await this.jwtService.signAsync(payload, {
      secret: this.config.jwtSecret,
      expiresIn: this.config.jwtAccessTtl as any,
    });
    const rawRefresh = generateSecureToken(32);
    const expiresAt = new Date(Date.now() + this.config.jwtRefreshDays * 86_400_000).toISOString();
    await this.refreshRepo.save(
      this.refreshRepo.create({
        appUserId: user.id,
        tokenHash: sha256Hex(rawRefresh),
        expiresAtUtc: expiresAt,
        revoked: false,
      }),
    );
    return { token, refreshToken: rawRefresh };
  }

  async ensureSystemAuthKeys(userId: number): Promise<{ imageOnlyKey: string; opdsKey: string }> {
    const existing = await this.authKeyRepo.find({ where: { appUserId: userId } });
    let imageOnly = existing.find((k) => k.name === AuthKeyNames.ImageOnly);
    if (!imageOnly) {
      imageOnly = await this.createAuthKey(userId, AuthKeyNames.ImageOnly, null, AuthKeyProvider.System);
    }
    let opds = existing.find((k) => k.name === AuthKeyNames.Opds);
    if (!opds) {
      opds = await this.createAuthKey(userId, AuthKeyNames.Opds, null, AuthKeyProvider.System);
    }
    return { imageOnlyKey: imageOnly.key, opdsKey: opds.key };
  }

  async ensureDefaultApiKey(userId: number): Promise<string> {
    const { opdsKey } = await this.ensureSystemAuthKeys(userId);
    return opdsKey;
  }

  async createAuthKey(
    userId: number,
    name: string,
    expiresAtUtc: string | null = null,
    provider: AuthKeyProvider = AuthKeyProvider.User,
  ): Promise<AppUserAuthKey> {
    const key = generateAuthKey(32);
    const entity = this.authKeyRepo.create({
      name: name?.trim() || 'API Key',
      key,
      provider,
      expiresAtUtc,
      appUserId: userId,
    });
    return this.authKeyRepo.save(entity);
  }

  async rotateAuthKey(userId: number, keyId: number): Promise<AppUserAuthKey> {
    const existing = await this.authKeyRepo.findOne({ where: { id: keyId, appUserId: userId } });
    if (!existing) throw new NotFoundException('Auth key not found');
    existing.key = generateAuthKey(32);
    existing.createdAtUtc = new Date().toISOString();
    return this.authKeyRepo.save(existing);
  }

  async deleteAuthKey(userId: number, keyId: number): Promise<void> {
    const existing = await this.authKeyRepo.findOne({ where: { id: keyId, appUserId: userId } });
    if (!existing) throw new NotFoundException('Auth key not found');
    await this.authKeyRepo.delete({ id: existing.id });
  }

  async listAuthKeys(userId: number): Promise<AppUserAuthKey[]> {
    return this.authKeyRepo.find({ where: { appUserId: userId }, order: { id: 'ASC' } });
  }

  async getAuthKeyByValue(apiKey: string): Promise<AppUserAuthKey | null> {
    return this.authKeyRepo.findOne({
      where: { key: apiKey },
      relations: { appUser: { userRoles: { role: true }, userPreferences: true } },
    });
  }

  async registerUser(username: string, email: string, password: string) {
    this.validateUsernameAndPassword(username, password);
    const cleanUsername = username.trim();
    const cleanEmail = (email ?? '').trim();
    const normalizedUserName = cleanUsername.toUpperCase();
    const normalizedEmail = cleanEmail.toUpperCase();

    const { userId, isFirstAdmin } = await this.dataSource.transaction(async (manager) => {
      const adminRole = await manager.findOne(AppRole, {
        where: { normalizedName: PolicyConstants.AdminRole.toUpperCase() },
      });
      if (!adminRole) throw new BadRequestException('Roles not seeded');

      const existingAdmins = await manager.count(AppUserRole, { where: { roleId: adminRole.id } });
      const firstAdmin = existingAdmins === 0;

      if (!firstAdmin) {
        const regSetting = await manager.findOne(ServerSetting, {
          where: { key: ServerSettingKey.AllowPublicRegistration },
        });
        if (regSetting && regSetting.value === 'false') {
          throw new ForbiddenException('Public registration is currently disabled');
        }
        if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          throw new BadRequestException('A valid email address is required');
        }
      }

      const dupUser = await manager.findOne(AppUser, { where: { normalizedUserName } });
      if (dupUser) {
        throw new ConflictException('Username already exists');
      }
      if (normalizedEmail) {
        const dupEmail = await manager.findOne(AppUser, { where: { normalizedEmail } });
        if (dupEmail) {
          throw new ConflictException('Email address is already registered');
        }
      }

      const passwordHash = await hashPassword(password);
      const now = new Date().toISOString();
      const user = await manager.save(
        manager.create(AppUser, {
          userName: cleanUsername,
          normalizedUserName,
          email: cleanEmail,
          normalizedEmail,
          emailConfirmed: true,
          passwordHash,
          securityStamp: generateSecureToken(16),
          ageRestriction: AgeRating.NotApplicable,
          identityProvider: IdentityProvider.Kavita,
          created: now,
          createdUtc: now,
          lastActive: now,
          lastActiveUtc: now,
        }),
      );

      // Assign direct role only; permissions expand dynamically via RoleInclusions
      const targetRoleName = firstAdmin ? PolicyConstants.AdminRole : PolicyConstants.UserRole;
      const targetRole = await manager.findOne(AppRole, {
        where: { normalizedName: targetRoleName.toUpperCase() },
      });
      if (!targetRole) {
        throw new BadRequestException(`Role '${targetRoleName}' not seeded`);
      }
      await manager.save(manager.create(AppUserRole, { userId: user.id, roleId: targetRole.id }));
      return { userId: user.id, isFirstAdmin: firstAdmin };
    });

    await this.seedService.ensureUserDefaults(userId);
    const apiKey = await this.ensureDefaultApiKey(userId);
    const fullUser = await this.loadFullUser(userId);
    const { token, refreshToken } = await this.createTokensForUser(fullUser);
    return this.toUserDto(fullUser, token, refreshToken, apiKey, isFirstAdmin);
  }

  async login(username: string, password: string) {
    if (!username || !password) {
      throw new UnauthorizedException('Invalid credentials');
    }
    const normalized = username.trim().toUpperCase();
    const user = await this.userRepo.findOne({
      where: [{ normalizedUserName: normalized }, { normalizedEmail: normalized }],
      relations: { userRoles: { role: true }, userPreferences: { theme: true } },
    });
    if (!user) {
      throw new UnauthorizedException('Invalid username or password');
    }

    if (user.lockoutEnd && new Date(user.lockoutEnd).getTime() > Date.now()) {
      throw new UnauthorizedException('Account is temporarily locked due to failed attempts');
    }

    const { valid, needsRehash } = await verifyPassword(user.passwordHash, password);
    if (!valid) {
      user.accessFailedCount = (user.accessFailedCount ?? 0) + 1;
      if (user.accessFailedCount >= MAX_FAILED_ATTEMPTS) {
        user.lockoutEnd = new Date(Date.now() + LOCKOUT_MS).toISOString();
      }
      await this.userRepo.save(user);
      throw new UnauthorizedException('Invalid username or password');
    }

    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
    if (!effectiveRoles.includes(PolicyConstants.LoginRole)) {
      throw new UnauthorizedException('User is not allowed to login');
    }

    user.accessFailedCount = 0;
    user.lockoutEnd = null;
    user.lastActive = new Date().toISOString();
    user.lastActiveUtc = user.lastActive;
    if (needsRehash) {
      user.passwordHash = await hashPassword(password);
    }
    await this.userRepo.save(user);

    await this.seedService.ensureUserDefaults(user.id);
    const apiKey = await this.ensureDefaultApiKey(user.id);
    const fullUser = await this.loadFullUser(user.id);
    const { token, refreshToken } = await this.createTokensForUser(fullUser);
    return this.toUserDto(fullUser, token, refreshToken, apiKey);
  }

  async refreshToken(token: string, refreshToken: string) {
    if (!refreshToken) throw new UnauthorizedException('Invalid refresh token');
    const hash = sha256Hex(refreshToken);
    const stored = await this.refreshRepo.findOne({ where: { tokenHash: hash } });
    if (!stored || stored.revoked || new Date(stored.expiresAtUtc).getTime() <= Date.now()) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    // Rotate refresh token
    stored.revoked = true;
    await this.refreshRepo.save(stored);

    const user = await this.loadFullUser(stored.appUserId);
    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
    if (!effectiveRoles.includes(PolicyConstants.LoginRole)) {
      throw new UnauthorizedException('User is not allowed to login');
    }

    const pair = await this.createTokensForUser(user);
    return { token: pair.token, refreshToken: pair.refreshToken };
  }

  async revokeUserTokens(userId: number): Promise<void> {
    await this.refreshRepo.update({ appUserId: userId }, { revoked: true });
  }

  async resetPassword(userId: number, oldPassword: string, newPassword: string, isAdminAction = false): Promise<void> {
    if (!newPassword || newPassword.length < 6) {
      throw new BadRequestException('Password must be at least 6 characters');
    }
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    if (!isAdminAction) {
      const check = await verifyPassword(user.passwordHash, oldPassword);
      if (!check.valid) throw new BadRequestException('Current password is incorrect');
    }

    user.passwordHash = await hashPassword(newPassword);
    user.securityStamp = generateSecureToken(16);
    await this.userRepo.save(user);
    await this.revokeUserTokens(userId);
  }

  async updateUserRolesByAssigner(
    actor: { userId: number; isAdmin: boolean },
    targetUserId: number,
    nextDirectRoles: string[],
  ) {
    if (!Array.isArray(nextDirectRoles)) {
      throw new BadRequestException('roles must be an array of role names');
    }
    const target = await this.loadFullUser(targetUserId);
    const currentDirect = (target.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const currentEffective = await this.roleHierarchy.expandRoles(currentDirect);
    const nextEffective = await this.roleHierarchy.expandRoles(nextDirectRoles);

    // Anti privilege escalation rules for non-Admin users holding 'Assign'
    if (!actor.isAdmin) {
      if (actor.userId === targetUserId) {
        throw new ForbiddenException('You cannot modify your own roles');
      }
      if (currentEffective.includes(PolicyConstants.AdminRole)) {
        throw new ForbiddenException('Only Admin accounts can modify roles of an Admin user');
      }
      if (nextEffective.includes(PolicyConstants.AdminRole)) {
        throw new ForbiddenException('Only Admin accounts can grant the Admin role');
      }
    }

    await this.assignRoles(target.id, nextDirectRoles);
    return this.loadFullUser(target.id);
  }

  async updateUserByAdmin(dto: {
    userId: number;
    username?: string;
    email?: string;
    roles?: string[];
    libraries?: number[];
    ageRestriction?: { ageRating: AgeRating; includeUnknowns: boolean };
  }) {
    const user = await this.loadFullUser(dto.userId);
    if (dto.username && dto.username.trim() !== user.userName) {
      if (!DEFAULT_ALLOWED_USERNAME_CHARS.test(dto.username.trim())) {
        throw new BadRequestException('Invalid username');
      }
      user.userName = dto.username.trim();
      user.normalizedUserName = user.userName.toUpperCase();
    }
    if (typeof dto.email === 'string') {
      user.email = dto.email.trim();
      user.normalizedEmail = user.email.toUpperCase();
    }
    if (dto.ageRestriction) {
      user.ageRestriction = dto.ageRestriction.ageRating;
      user.ageRestrictionIncludeUnknowns = dto.ageRestriction.includeUnknowns;
    }
    if (Array.isArray(dto.libraries)) {
      user.libraries =
        dto.libraries.length > 0
          ? await this.libraryRepo.find({ where: { id: In(dto.libraries) } })
          : [];
    }
    await this.userRepo.save(user);
    if (Array.isArray(dto.roles)) {
      await this.assignRoles(user.id, dto.roles);
    }
    return this.loadFullUser(user.id);
  }

  async deleteUser(userId: number, requesterId: number): Promise<void> {
    if (userId === requesterId) {
      throw new ForbiddenException('Cannot delete your own account');
    }
    const target = await this.userRepo.findOne({ where: { id: userId } });
    if (!target) throw new NotFoundException('User not found');
    await this.userRepo.delete({ id: userId });
  }

  async assignRoles(userId: number, roleNames: string[]): Promise<void> {
    await this.userRoleRepo.delete({ userId });
    const unique = [...new Set(roleNames)];
    for (const rName of unique) {
      const role = await this.roleRepo.findOne({ where: { normalizedName: rName.toUpperCase() } });
      if (role) {
        await this.userRoleRepo.save(this.userRoleRepo.create({ userId, roleId: role.id }));
      }
    }
  }

  async loadFullUser(userId: number): Promise<AppUser> {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      relations: {
        userRoles: { role: true },
        userPreferences: { theme: true },
        libraries: true,
        authKeys: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async updatePreferences(userId: number, dto: Record<string, any>): Promise<AppUserPreferences> {
    await this.seedService.ensureUserDefaults(userId);
    const prefs = await this.prefsRepo.findOneOrFail({ where: { appUserId: userId } });
    const allowlist = [
      'themeId', 'bookThemeName', 'backgroundColor', 'globalPageLayoutMode',
      'bookReaderWritingStyle', 'locale', 'aniListScrobblingEnabled', 'wantToReadSync',
      'allowAutomaticWebtoonReaderDetection', 'colorScapeEnabled', 'promptForRereadsAfter',
      'onDeckProgressDays', 'onDeckUpdateDays', 'blurUnreadSummaries',
      'collapseSeriesRelationships', 'shareReviews', 'dataSaver', 'noTransitions',
      'bookReaderImmersiveMode', 'bookReaderHighlightSlots', 'customKeyBinds',
      'socialPreferences', 'opdsPreferences', 'readingListPreferences',
    ] as const;
    for (const k of allowlist) {
      if (dto[k] !== undefined) {
        if (k === 'socialPreferences' && dto.socialPreferences && typeof dto.socialPreferences === 'object') {
          prefs.socialPreferences = { ...DEFAULT_SOCIAL_PREFERENCES, ...dto.socialPreferences };
        } else if (k === 'opdsPreferences' && dto.opdsPreferences && typeof dto.opdsPreferences === 'object') {
          prefs.opdsPreferences = { ...DEFAULT_OPDS_PREFERENCES, ...dto.opdsPreferences };
        } else {
          (prefs as any)[k] = dto[k];
        }
      }
    }
    const incomingThemeId = Number(dto.themeId ?? dto.theme?.id);
    if (Number.isInteger(incomingThemeId) && incomingThemeId > 0) {
      prefs.themeId = incomingThemeId;
    }
    await this.prefsRepo.save(prefs);
    // Reload with theme relation so toPreferencesDto never strips theme from client state
    return this.prefsRepo.findOneOrFail({
      where: { appUserId: userId },
      relations: { theme: true },
    });
  }

  async listUsers(includePending = false) {
    const users = await this.userRepo.find({
      relations: { userRoles: { role: true }, libraries: true },
      order: { id: 'ASC' },
    });
    const out = [];
    for (const u of users) {
      if (!includePending && !u.emailConfirmed) continue;
      out.push(await this.toMemberDto(u));
    }
    return out;
  }

  async toUserDto(user: AppUser, token: string, refreshToken: string, apiKey: string, _isFirstAdmin?: boolean) {
    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
    return {
      id: user.id,
      username: user.userName,
      email: user.email,
      token,
      refreshToken,
      apiKey,
      roles: effectiveRoles,
      directRoles,
      preferences: this.toPreferencesDto(user.userPreferences),
      ageRestriction: {
        ageRating: user.ageRestriction,
        includeUnknowns: user.ageRestrictionIncludeUnknowns,
      },
      kavitaVersion: this.config.version,
      identityProvider: user.identityProvider,
      created: user.created,
      createdUtc: user.createdUtc,
      lastActive: user.lastActive,
      lastActiveUtc: user.lastActiveUtc,
      isPending: false,
      coverImage: user.coverImageFileId ? `user-${user.id}` : null,
      hasCoverImage: Boolean(user.coverImageFileId),
      authKeys: (user.authKeys ?? []).map((k) => ({
        id: k.id,
        name: k.name,
        key: k.key,
        provider: k.provider,
        expiresAtUtc: k.expiresAtUtc,
        lastAccessedAtUtc: k.lastAccessedAtUtc,
        createdAtUtc: k.createdAtUtc,
      })),
    };
  }

  async toMemberDto(user: AppUser) {
    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
    return {
      id: user.id,
      username: user.userName,
      email: user.email,
      roles: directRoles,
      effectiveRoles,
      libraries: (user.libraries ?? []).map((l) => ({ id: l.id, name: l.name, type: l.type })),
      ageRestriction: {
        ageRating: user.ageRestriction,
        includeUnknowns: user.ageRestrictionIncludeUnknowns,
      },
      identityProvider: user.identityProvider,
      created: user.created,
      createdUtc: user.createdUtc,
      lastActive: user.lastActive,
      lastActiveUtc: user.lastActiveUtc,
      isPending: false,
      coverImage: user.coverImageFileId ? `user-${user.id}` : null,
      hasCoverImage: Boolean(user.coverImageFileId),
    };
  }

  toPreferencesDto(prefs?: AppUserPreferences | null) {
    if (!prefs) return {};
    return {
      theme: prefs.theme
        ? {
            id: prefs.theme.id,
            name: prefs.theme.name,
            normalizedName: prefs.theme.normalizedName,
            fileName: prefs.theme.fileName,
            isDefault: prefs.theme.isDefault,
            provider: prefs.theme.provider,
            selector: prefs.theme.selector,
          }
        : undefined,
      bookThemeName: prefs.bookThemeName,
      backgroundColor: prefs.backgroundColor,
      globalPageLayoutMode: prefs.globalPageLayoutMode,
      bookReaderWritingStyle: prefs.bookReaderWritingStyle,
      locale: prefs.locale,
      aniListScrobblingEnabled: prefs.aniListScrobblingEnabled,
      wantToReadSync: prefs.wantToReadSync,
      allowAutomaticWebtoonReaderDetection: prefs.allowAutomaticWebtoonReaderDetection,
      colorScapeEnabled: prefs.colorScapeEnabled,
      promptForRereadsAfter: prefs.promptForRereadsAfter,
      onDeckProgressDays: prefs.onDeckProgressDays,
      onDeckUpdateDays: prefs.onDeckUpdateDays,
      blurUnreadSummaries: prefs.blurUnreadSummaries,
      collapseSeriesRelationships: prefs.collapseSeriesRelationships,
      shareReviews: prefs.shareReviews,
      dataSaver: prefs.dataSaver,
      noTransitions: prefs.noTransitions,
      bookReaderImmersiveMode: prefs.bookReaderImmersiveMode,
      bookReaderHighlightSlots: prefs.bookReaderHighlightSlots ?? [],
      customKeyBinds: prefs.customKeyBinds ?? {},
      socialPreferences: {
        ...DEFAULT_SOCIAL_PREFERENCES,
        ...(prefs.socialPreferences ?? {}),
        socialLibraries: Array.isArray((prefs.socialPreferences as any)?.socialLibraries)
          ? (prefs.socialPreferences as any).socialLibraries
          : [],
      },
      opdsPreferences: {
        ...DEFAULT_OPDS_PREFERENCES,
        ...(prefs.opdsPreferences ?? {}),
      },
      koboSyncPreferences: {
        ...DEFAULT_KOBO_SYNC_PREFERENCES,
        ...((prefs as any).koboSyncPreferences ?? {}),
      },
      promptForDownloadSize: Boolean((prefs as any).promptForDownloadSize ?? false),
      readingListPreferences: prefs.readingListPreferences ?? {},
    };
  }

  private validateUsernameAndPassword(username: string, password: string): void {
    if (!username || username.trim().length < 1 || !DEFAULT_ALLOWED_USERNAME_CHARS.test(username.trim())) {
      throw new BadRequestException('Invalid username');
    }
    if (!password || password.length < 6) {
      throw new BadRequestException('Password must be at least 6 characters');
    }
  }
}
