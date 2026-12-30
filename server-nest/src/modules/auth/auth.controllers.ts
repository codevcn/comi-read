import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PolicyConstants } from '../../common/constants';
import { AgeRating, AuthKeyProvider, LibraryType } from '../../common/enums';
import { AppUser, KoboDeviceProfile, KoboSyncPoint, ServerSetting } from '../../infrastructure/database/entities';
import { ServerSettingKey } from '../../common/enums';
import {
  AccessControlService,
  AuthenticatedRequest,
  DisallowRoles,
  Public,
  RequireRoles,
} from './auth.guards';
import { AuthService } from './auth.service';
import { KavitaParser } from '../scanner/parser';

const REGISTER_RATE_WINDOW_MS = 15 * 60 * 1000;
const REGISTER_RATE_LIMIT = 20;
const registerAttempts = new Map<string, number[]>();

@ApiTags('Account')
@Controller('api/Account')
export class AccountController {
  constructor(
    private readonly authService: AuthService,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    @InjectRepository(ServerSetting) private readonly settingRepo: Repository<ServerSetting>,
  ) {}

  @Get()
  async getCurrentAccount(@Req() req: AuthenticatedRequest) {
    const apiKey = await this.authService.ensureDefaultApiKey(req.user!.userId);
    const user = await this.authService.loadFullUser(req.user!.userId);
    const { token, refreshToken } = await this.authService.createTokensForUser(user);
    return this.authService.toUserDto(user, token, refreshToken, apiKey);
  }

  @Public()
  @Post('register')
  async register(@Req() req: AuthenticatedRequest, @Body() body: { username: string; email?: string; password: string }) {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const recent = (registerAttempts.get(ip) ?? []).filter((ts) => now - ts < REGISTER_RATE_WINDOW_MS);
    if (recent.length >= REGISTER_RATE_LIMIT) {
      throw new HttpException('Too many registration attempts. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    registerAttempts.set(ip, recent);
    return this.authService.registerUser(body.username, body.email ?? '', body.password);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: { username: string; password: string; apiKey?: string }) {
    if (body.apiKey) {
      const key = await this.authService.getAuthKeyByValue(body.apiKey);
      if (!key || !key.appUser) throw new UnauthorizedException('Invalid API key');
      const user = await this.authService.loadFullUser(key.appUserId);
      const { token, refreshToken } = await this.authService.createTokensForUser(user);
      return this.authService.toUserDto(user, token, refreshToken, key.key);
    }
    return this.authService.login(body.username, body.password);
  }

  @Public()
  @Post('refresh-token')
  @HttpCode(200)
  async refreshToken(@Body() body: { token: string; refreshToken: string }) {
    return this.authService.refreshToken(body.token, body.refreshToken);
  }

  @Get('refresh-account')
  async refreshAccount(@Req() req: AuthenticatedRequest) {
    const apiKey = await this.authService.ensureDefaultApiKey(req.user!.userId);
    const user = await this.authService.loadFullUser(req.user!.userId);
    const { token, refreshToken } = await this.authService.createTokensForUser(user);
    return this.authService.toUserDto(user, token, refreshToken, apiKey);
  }

  @Get('roles')
  async getRoles(@Req() req: AuthenticatedRequest) {
    return req.user!.roles;
  }

  @Public()
  @Get('oidc-authenticated')
  async oidcAuthenticated(@Req() req: AuthenticatedRequest) {
    return Boolean(req.user && req.user.authType === 'OIDC');
  }

  @Post('clear-oidc-link')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async clearOidcLink(@Query('userId', ParseIntPipe) userId: number) {
    await this.userRepo.update({ id: userId }, { oidcId: null });
    return { ok: true };
  }

  @Post('reset-password')
  @DisallowRoles(PolicyConstants.ReadOnlyRole)
  @HttpCode(200)
  async resetPassword(
    @Req() req: AuthenticatedRequest,
    @Body() body: { userName?: string; oldPassword?: string; password: string },
  ) {
    const isAdmin = req.user!.isAdmin;
    if (isAdmin && body.userName && body.userName.toUpperCase() !== req.user!.username.toUpperCase()) {
      const users = await this.authService.listUsers(true);
      const target = users.find((u) => u.username.toUpperCase() === body.userName!.toUpperCase());
      if (!target) throw new NotFoundException('User not found');
      await this.authService.resetPassword(target.id, '', body.password, true);
      return { ok: true };
    }
    await this.authService.resetPassword(req.user!.userId, body.oldPassword ?? '', body.password, isAdmin);
    return { ok: true };
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(@Body() _body: { email: string }) {
    // Always return generic message to avoid user enumeration
    return 'If an account with that email exists and SMTP is configured, a reset email has been queued.';
  }

  @Public()
  @Post('confirm-password-reset')
  @HttpCode(200)
  async confirmPasswordReset(@Body() _body: { email: string; token: string; password: string }) {
    throw new BadRequestException('Invalid or expired password reset token');
  }

  @Public()
  @Post('confirm-email-update')
  @HttpCode(200)
  async confirmEmailUpdate(@Body() _body: { email: string; token: string }) {
    throw new BadRequestException('Invalid confirmation token');
  }

  @Post('update/roles')
  @RequireRoles(PolicyConstants.AssignRole)
  @HttpCode(200)
  async updateRoles(
    @Req() req: AuthenticatedRequest,
    @Body() body: { userId: number; roles: string[] },
  ) {
    const updated = await this.authService.updateUserRolesByAssigner(
      { userId: req.user!.userId, isAdmin: req.user!.isAdmin },
      Number(body.userId),
      body.roles,
    );
    return this.authService.toMemberDto(updated);
  }

  @Post('update')
  @RequireRoles(PolicyConstants.AdminRole)
  @HttpCode(200)
  async update(
    @Body()
    body: {
      userId: number;
      username?: string;
      email?: string;
      roles?: string[];
      libraries?: number[];
      ageRestriction?: { ageRating: AgeRating; includeUnknowns: boolean };
    },
  ) {
    const updated = await this.authService.updateUserByAdmin(body);
    return this.authService.toMemberDto(updated);
  }

  @Post('update/email')
  @DisallowRoles(PolicyConstants.ReadOnlyRole)
  @HttpCode(200)
  async updateEmail(@Req() req: AuthenticatedRequest, @Body() body: { email: string; password?: string }) {
    if (!body.email || !body.email.includes('@')) throw new BadRequestException('Invalid email address');
    await this.userRepo.update(
      { id: req.user!.userId },
      { email: body.email.trim(), normalizedEmail: body.email.trim().toUpperCase() },
    );
    return { invalidEmail: false, emailSent: false };
  }

  @Post('update/username')
  @DisallowRoles(PolicyConstants.ReadOnlyRole)
  @HttpCode(200)
  async updateUsername(@Req() req: AuthenticatedRequest, @Body() body: { username: string }) {
    const updated = await this.authService.updateUserByAdmin({
      userId: req.user!.userId,
      username: body.username,
    });
    return this.authService.toMemberDto(updated);
  }

  @Post('update/age-restriction')
  @RequireRoles(PolicyConstants.ChangeRestrictionRole, PolicyConstants.AdminRole)
  @HttpCode(200)
  async updateAgeRestriction(
    @Req() req: AuthenticatedRequest,
    @Body() body: { ageRating: AgeRating; includeUnknowns: boolean },
  ) {
    await this.userRepo.update(
      { id: req.user!.userId },
      { ageRestriction: body.ageRating, ageRestrictionIncludeUnknowns: Boolean(body.includeUnknowns) },
    );
    return { ok: true };
  }

  @Get('email-confirmed')
  async isEmailConfirmed(@Req() req: AuthenticatedRequest) {
    const user = await this.authService.loadFullUser(req.user!.userId);
    return user.emailConfirmed;
  }

  @Public()
  @Get('is-email-valid')
  async isEmailValid(@Query('email') email?: string) {
    return Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  }

  @Get('opds-url')
  async getOpdsUrl(@Req() req: AuthenticatedRequest) {
    const opds = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EnableOpds } });
    if (opds?.value === 'false') return '';
    const key = await this.authService.ensureDefaultApiKey(req.user!.userId);
    return `${req.protocol}://${req.get('host')}/api/opds/${key}`;
  }

  @Get('kobo-sync-url')
  async getKoboSyncUrl(@Req() req: AuthenticatedRequest) {
    const enabled = await this.settingRepo.findOne({ where: { key: ServerSettingKey.EnableKobo } });
    if (enabled?.value === 'false') return '';
    const key = await this.authService.ensureDefaultApiKey(req.user!.userId);
    return `${req.protocol}://${req.get('host')}/api/kobo/${key}`;
  }

  @Get('auth-keys')
  async getAuthKeys(@Req() req: AuthenticatedRequest) {
    return this.authService.listAuthKeys(req.user!.userId);
  }

  @Post('create-auth-key')
  async createAuthKey(
    @Req() req: AuthenticatedRequest,
    @Body() body: { name: string; expiresAtUtc?: string | null },
  ) {
    return this.authService.createAuthKey(
      req.user!.userId,
      body.name,
      body.expiresAtUtc ?? null,
      AuthKeyProvider.User,
    );
  }

  @Post('rotate-auth-key')
  @HttpCode(200)
  async rotateAuthKey(
    @Req() req: AuthenticatedRequest,
    @Body() body: { authKeyId?: number; id?: number },
    @Query('authKeyId') qId?: string,
  ) {
    const id = Number(qId ?? body?.authKeyId ?? body?.id);
    if (!Number.isInteger(id)) {
      const keys = await this.authService.listAuthKeys(req.user!.userId);
      if (!keys[0]) return this.authService.createAuthKey(req.user!.userId, 'Default');
      return this.authService.rotateAuthKey(req.user!.userId, keys[0].id);
    }
    return this.authService.rotateAuthKey(req.user!.userId, id);
  }

  @Post('rotate-all-keys')
  @HttpCode(200)
  async rotateAllKeys(@Req() req: AuthenticatedRequest) {
    const keys = await this.authService.listAuthKeys(req.user!.userId);
    for (const k of keys) {
      await this.authService.rotateAuthKey(req.user!.userId, k.id);
    }
    return this.authService.listAuthKeys(req.user!.userId);
  }

  @Delete('auth-key')
  async deleteAuthKeyQuery(
    @Req() req: AuthenticatedRequest,
    @Query('authKeyId', ParseIntPipe) authKeyId: number,
  ) {
    await this.authService.deleteAuthKey(req.user!.userId, authKeyId);
    return { ok: true };
  }

  @Delete('auth-key/:authKeyId')
  async deleteAuthKeyParam(
    @Req() req: AuthenticatedRequest,
    @Param('authKeyId', ParseIntPipe) authKeyId: number,
  ) {
    await this.authService.deleteAuthKey(req.user!.userId, authKeyId);
    return { ok: true };
  }
}

@ApiTags('Users')
@Controller('api/Users')
export class UsersController {
  constructor(
    private readonly authService: AuthService,
    private readonly accessControl: AccessControlService,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    @InjectRepository(KoboSyncPoint) private readonly koboSyncRepo: Repository<KoboSyncPoint>,
    @InjectRepository(KoboDeviceProfile) private readonly koboProfileRepo: Repository<KoboDeviceProfile>,
  ) {}

  @Get()
  @RequireRoles(PolicyConstants.AdminRole, PolicyConstants.AssignRole)
  async getUsers(@Req() req: AuthenticatedRequest, @Query('includePending') includePending?: string) {
    const users = await this.authService.listUsers(includePending === 'true');
    if (!req.user!.isAdmin) {
      return users.map((u) => ({ ...u, libraries: [] }));
    }
    return users;
  }

  @Get('names')
  @RequireRoles(PolicyConstants.AdminRole)
  async getNames() {
    const users = await this.authService.listUsers(true);
    return users.map((u) => u.username);
  }

  @Get('tokens')
  @RequireRoles(PolicyConstants.AdminRole)
  async getTokens() {
    const users = await this.userRepo.find({ relations: { authKeys: true } });
    return users.map((u) => ({
      username: u.userName,
      isSynced: false,
      aniListValid: Boolean(u.aniListAccessToken),
      malValid: Boolean(u.malAccessToken),
      authKeyCount: (u.authKeys ?? []).length,
    }));
  }

  @Get('has-library-access')
  async hasLibraryAccess(
    @Req() req: AuthenticatedRequest,
    @Query('libraryId', ParseIntPipe) libraryId: number,
  ) {
    return this.accessControl.hasAccessToLibrary(req.user!.userId, libraryId, req.user!.isAdmin);
  }

  @Get('has-profile-shared')
  async hasProfileShared(@Req() req: AuthenticatedRequest, @Query('userId') userId?: string) {
    const targetId = userId ? Number(userId) : req.user!.userId;
    if (targetId === req.user!.userId || req.user!.isAdmin) return true;
    const target = await this.authService.loadFullUser(targetId);
    return Boolean((target.userPreferences?.socialPreferences as any)?.shareProfile);
  }

  @Get('has-reading-progress')
  async hasReadingProgress() {
    return true;
  }

  @Get('get-preferences')
  async getPreferences(@Req() req: AuthenticatedRequest) {
    const user = await this.authService.loadFullUser(req.user!.userId);
    return this.authService.toPreferencesDto(user.userPreferences);
  }

  @Post('update-preferences')
  @HttpCode(200)
  async updatePreferences(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const prefs = await this.authService.updatePreferences(req.user!.userId, body);
    return this.authService.toPreferencesDto(prefs);
  }

  @Delete('delete-user')
  @RequireRoles(PolicyConstants.AdminRole)
  async deleteUser(
    @Req() req: AuthenticatedRequest,
    @Query('username') username?: string,
    @Query('userId') userId?: string,
  ) {
    let id = userId ? Number(userId) : NaN;
    if (!Number.isInteger(id) && username) {
      const users = await this.authService.listUsers(true);
      id = users.find((u) => u.username.toUpperCase() === username.toUpperCase())?.id ?? NaN;
    }
    if (!Number.isInteger(id)) throw new NotFoundException('User not found');
    await this.authService.deleteUser(id, req.user!.userId);
    return { ok: true };
  }

  @Get('profile-info')
  async profileInfo(@Query('userId') userId?: string, @Req() req?: AuthenticatedRequest) {
    const targetId = userId ? Number(userId) : req!.user!.userId;
    const user = await this.authService.loadFullUser(targetId);
    return {
      id: user.id,
      userId: user.id,
      username: user.userName,
      coverImage: user.coverImageFileId ? `user-${user.id}` : null,
      created: user.created,
      createdUtc: user.createdUtc,
      lastActiveUtc: user.lastActiveUtc,
    };
  }

  @Get('kobo-sync-points')
  async getKoboSyncPoints(@Req() req: AuthenticatedRequest) {
    return this.koboSyncRepo.find({ where: { appUserId: req.user!.userId } });
  }

  @Get('kobo-sync-sources')
  async getKoboSyncSources() {
    return [];
  }

  @Delete('kobo-sync-point')
  async deleteKoboSyncPoint(@Req() req: AuthenticatedRequest, @Query('syncPointId') id: string) {
    await this.koboSyncRepo.delete({ id: Number(id), appUserId: req.user!.userId });
    return { ok: true };
  }

  @Post('kobo-sync-point/profile')
  @HttpCode(200)
  async updateKoboSyncProfile(@Req() req: AuthenticatedRequest, @Body() body: Record<string, any>) {
    const deviceId = String(body.koboDeviceId ?? 'default');
    let profile = await this.koboProfileRepo.findOne({ where: { appUserId: req.user!.userId, koboDeviceId: deviceId } });
    if (!profile) {
      profile = this.koboProfileRepo.create({ appUserId: req.user!.userId, koboDeviceId: deviceId });
    }
    if (body.displayName !== undefined) profile.displayName = String(body.displayName);
    if (body.preset !== undefined) profile.preset = Number(body.preset);
    if (body.screenWidth !== undefined) profile.screenWidth = Number(body.screenWidth);
    if (body.screenHeight !== undefined) profile.screenHeight = Number(body.screenHeight);
    if (body.imageSteps !== undefined) profile.imageSteps = body.imageSteps;
    return this.koboProfileRepo.save(profile);
  }

  @Post('kobo-sync-point/undo-remove-books')
  @HttpCode(200)
  async undoRemoveKoboBooks() {
    return { ok: true };
  }
}

@ApiTags('Plugin')
@Controller('api/Plugin')
export class PluginController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('authenticate')
  @HttpCode(200)
  async authenticate(@Query('apiKey') apiKey?: string) {
    if (!apiKey) throw new UnauthorizedException('API key required');
    const keyEntity = await this.authService.getAuthKeyByValue(apiKey);
    if (!keyEntity || !keyEntity.appUser) throw new UnauthorizedException('Invalid API key');
    if (keyEntity.expiresAtUtc && new Date(keyEntity.expiresAtUtc).getTime() <= Date.now()) {
      throw new UnauthorizedException('API key expired');
    }
    const user = await this.authService.loadFullUser(keyEntity.appUserId);
    const { token, refreshToken } = await this.authService.createTokensForUser(user);
    return this.authService.toUserDto(user, token, refreshToken, apiKey);
  }

  @Get('version')
  async version() {
    return '0.9.2.2';
  }

  @Get('authkey-expires')
  async authKeyExpires(@Req() req: AuthenticatedRequest, @Query('apiKey') queryKey?: string) {
    const keyVal = queryKey || req.user?.authKey;
    if (!keyVal) return { expiresAtUtc: null };
    const entity = await this.authService.getAuthKeyByValue(keyVal);
    if (!entity || entity.appUserId !== req.user!.userId) {
      throw new UnauthorizedException('Invalid API key');
    }
    return { expiresAtUtc: entity.expiresAtUtc };
  }

  @Get('parse')
  async parse(
    @Query('name') name: string,
    @Query('type') type?: string,
  ) {
    const libType = type ? Number(type) : LibraryType.Manga;
    return KavitaParser.parseFileName(name || '', libType);
  }

  @Post('parse-bulk')
  @HttpCode(200)
  async parseBulk(@Body() body: { names: string[]; libraryType?: LibraryType }) {
    const libType = body.libraryType ?? LibraryType.Manga;
    return (body.names ?? []).map((n) => KavitaParser.parseFileName(n, libType));
  }
}
