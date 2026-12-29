import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { PolicyConstants } from '../../common/constants';
import { generateSecureToken, sha256Hex } from '../../common/password-hasher';
import { RefreshToken } from '../../infrastructure/database/entities';
import { AuthService } from '../auth/auth.service';
import type { AuthenticatedPrincipal } from '../auth/auth.guards';
import { RoleHierarchyService } from '../auth/role-hierarchy.service';

const CODE_TTL_MS = 120_000; // 2 minutes
const ACCESS_TOKEN_TTL_SEC = 3600; // 1 hour
const ID_TOKEN_TTL_SEC = 3600; // 1 hour
const REFRESH_TOKEN_TTL_DAYS = 90;
const MAX_PENDING_CODES = 500;

const CHALLENGE_RE = /^[A-Za-z0-9\-_]{43,128}$/;
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const LOOPBACK_REDIRECT_RE = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/callback$/;
const ALLOWED_CLIENTS = new Set(['comiread-cli', 'comiread-gui']);
const DEFAULT_SCOPE = 'openid profile email offline_access ingest';

interface PendingAuthCode {
  code: string;
  userId: number;
  username: string;
  email: string;
  roles: string[];
  state: string;
  nonce: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  issuer: string;
  deviceName: string;
  expiresAtMs: number;
}

interface OidcRsaKeyMaterial {
  privateKey: crypto.KeyObject;
  jwk: {
    kty: 'RSA';
    use: 'sig';
    alg: 'RS256';
    kid: string;
    n: string;
    e: string;
  };
}

function base64UrlSha256(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('base64url');
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function loadOrCreateRsaKey(configDir: string): OidcRsaKeyMaterial {
  const keyFile = path.join(configDir, '.oidc-rsa-key.pem');
  let privateKey: crypto.KeyObject;
  try {
    if (fs.existsSync(keyFile)) {
      const pem = fs.readFileSync(keyFile, 'utf8');
      privateKey = crypto.createPrivateKey(pem);
    } else {
      fs.mkdirSync(configDir, { recursive: true });
      const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      privateKey = pair.privateKey;
      const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      fs.writeFileSync(keyFile, pem, { mode: 0o600, encoding: 'utf8' });
    }
  } catch {
    privateKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  }

  const pubJwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as {
    n: string;
    e: string;
  };
  const kid = crypto
    .createHash('sha256')
    .update(`${pubJwk.n}.${pubJwk.e}`, 'utf8')
    .digest('base64url')
    .slice(0, 16);

  return {
    privateKey,
    jwk: {
      kty: 'RSA',
      use: 'sig',
      alg: 'RS256',
      kid,
      n: pubJwk.n,
      e: pubJwk.e,
    },
  };
}

function validateRedirectUri(raw: string): string {
  const uri = String(raw ?? '').trim();
  const match = LOOPBACK_REDIRECT_RE.exec(uri);
  if (!match) {
    throw new BadRequestException(
      'Invalid redirect_uri: only http://127.0.0.1:<port>/callback (RFC 8252 loopback) is allowed',
    );
  }
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new BadRequestException('Invalid loopback redirect_uri port (must be 1024-65535)');
  }
  return uri;
}

function sanitizeClientId(raw?: string): string {
  const cid = String(raw ?? 'comiread-cli').trim();
  if (!ALLOWED_CLIENTS.has(cid)) {
    throw new BadRequestException(`Unsupported client_id: ${cid}`);
  }
  return cid;
}

@Injectable()
export class IngestAuthService {
  private readonly logger = new Logger(IngestAuthService.name);
  private readonly pendingCodes = new Map<string, PendingAuthCode>();
  private readonly rsaKey: OidcRsaKeyMaterial;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authService: AuthService,
    private readonly jwtService: JwtService,
    private readonly roleHierarchy: RoleHierarchyService,
    @InjectRepository(RefreshToken) private readonly refreshRepo: Repository<RefreshToken>,
  ) {
    this.rsaKey = loadOrCreateRsaKey(config.configDir);
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.pendingCodes) {
      if (v.expiresAtMs <= now) {
        this.pendingCodes.delete(k);
      }
    }
  }

  resolveIssuer(protocol?: string, host?: string): string {
    if (this.config.publicUrl) {
      return this.config.publicUrl.replace(/\/+$/, '');
    }
    const safeProto = protocol === 'https' || protocol === 'http' ? protocol : 'http';
    const safeHost = (host ?? `127.0.0.1:${this.config.port}`).replace(/[^A-Za-z0-9.\-:[\]]/g, '');
    return `${safeProto}://${safeHost}`;
  }

  getOpenIdConfiguration(issuer: string) {
    return {
      issuer,
      authorization_endpoint: `${issuer}/auth/cli-authorize`,
      token_endpoint: `${issuer}/api/ingest/auth/token`,
      userinfo_endpoint: `${issuer}/api/ingest/auth/userinfo`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      revocation_endpoint: `${issuer}/api/ingest/auth/revoke`,
      end_session_endpoint: `${issuer}/api/ingest/auth/logout`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['openid', 'profile', 'email', 'offline_access', 'ingest'],
      claims_supported: [
        'sub',
        'iss',
        'aud',
        'exp',
        'iat',
        'auth_time',
        'nonce',
        'preferred_username',
        'name',
        'email',
        'roles',
      ],
      token_endpoint_auth_methods_supported: ['none'],
    };
  }

  getJwks() {
    return { keys: [this.rsaKey.jwk] };
  }

  private signIdToken(claims: Record<string, unknown>): string {
    const header = Buffer.from(
      JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: this.rsaKey.jwk.kid }),
      'utf8',
    ).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const signingInput = `${header}.${payload}`;
    const signature = crypto
      .sign('RSA-SHA256', Buffer.from(signingInput, 'ascii'), this.rsaKey.privateKey)
      .toString('base64url');
    return `${signingInput}.${signature}`;
  }

  private async issueOidcTokenSet(params: {
    userId: number;
    username: string;
    email: string;
    roles: string[];
    issuer: string;
    clientId: string;
    scope: string;
    nonce?: string;
  }) {
    const rawRefresh = generateSecureToken(32);
    const refreshExpiresAtUtc = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 86_400_000).toISOString();
    const rt = await this.refreshRepo.save(
      this.refreshRepo.create({
        appUserId: params.userId,
        tokenHash: sha256Hex(rawRefresh),
        expiresAtUtc: refreshExpiresAtUtc,
        revoked: false,
      }),
    );

    const nowSec = Math.floor(Date.now() / 1000);
    const accessToken = await this.jwtService.signAsync(
      {
        nameid: String(params.userId),
        sub: String(params.userId),
        unique_name: params.username,
        name: params.username,
        email: params.email,
        role: params.roles,
        iss: params.issuer,
        aud: params.clientId,
        client_id: params.clientId,
        scope: params.scope,
        sid: rt.id,
        jti: crypto.randomUUID(),
      },
      {
        secret: this.config.jwtSecret,
        expiresIn: ACCESS_TOKEN_TTL_SEC,
      },
    );

    const idTokenClaims: Record<string, unknown> = {
      iss: params.issuer,
      sub: String(params.userId),
      aud: params.clientId,
      iat: nowSec,
      exp: nowSec + ID_TOKEN_TTL_SEC,
      auth_time: nowSec,
      preferred_username: params.username,
      name: params.username,
      email: params.email,
      roles: params.roles,
    };
    if (params.nonce) {
      idTokenClaims.nonce = params.nonce;
    }
    const idToken = this.signIdToken(idTokenClaims);

    return {
      token_type: 'Bearer',
      access_token: accessToken,
      id_token: idToken,
      refresh_token: rawRefresh,
      expires_in: ACCESS_TOKEN_TTL_SEC,
      scope: params.scope,
      username: params.username,
      expires_at_utc: refreshExpiresAtUtc,
    };
  }

  createAuthorizationCode(
    principal: AuthenticatedPrincipal,
    issuer: string,
    input: {
      responseType?: string;
      response_type?: string;
      clientId?: string;
      client_id?: string;
      clientName?: string;
      redirectUri?: string;
      redirect_uri?: string;
      scope?: string;
      state: string;
      nonce?: string;
      codeChallenge?: string;
      code_challenge?: string;
      codeChallengeMethod?: string;
      code_challenge_method?: string;
      deviceName?: string;
    },
  ) {
    if (!principal.roles.includes(PolicyConstants.UploadRole)) {
      throw new ForbiddenException('Only accounts with the Upload role can authorize Comi Read desktop/CLI clients');
    }

    const responseType = String(input.responseType ?? input.response_type ?? 'code').trim();
    if (responseType !== 'code') {
      throw new BadRequestException('Only response_type=code is supported');
    }

    const codeChallengeMethod = String(input.codeChallengeMethod ?? input.code_challenge_method ?? '').trim();
    if (codeChallengeMethod !== 'S256') {
      throw new BadRequestException('Only PKCE code_challenge_method=S256 is supported');
    }

    const redirectUri = validateRedirectUri(input.redirectUri ?? input.redirect_uri ?? '');
    const clientId = sanitizeClientId(input.clientId ?? input.client_id ?? input.clientName);

    const state = String(input.state ?? '').trim();
    const codeChallenge = String(input.codeChallenge ?? input.code_challenge ?? '').trim();
    if (state.length < 16 || state.length > 256) {
      throw new BadRequestException('Invalid OAuth state parameter');
    }
    if (!CHALLENGE_RE.test(codeChallenge)) {
      throw new BadRequestException('Invalid PKCE code_challenge');
    }

    const rawScope = String(input.scope ?? DEFAULT_SCOPE).trim() || DEFAULT_SCOPE;
    const scopeParts = rawScope.split(/\s+/).filter(Boolean);
    if (!scopeParts.includes('openid')) {
      throw new BadRequestException('OIDC scope must include openid');
    }
    const nonce = String(input.nonce ?? '').trim();
    if (nonce.length < 16 || nonce.length > 256) {
      throw new BadRequestException('OIDC nonce parameter is required (16-256 characters)');
    }

    this.pruneExpired();
    if (this.pendingCodes.size >= MAX_PENDING_CODES) {
      const oldestKey = this.pendingCodes.keys().next().value;
      if (oldestKey) this.pendingCodes.delete(oldestKey);
    }

    const deviceName =
      String(input.deviceName ?? 'device')
        .replace(/[^A-Za-z0-9._\- ]/g, '')
        .trim()
        .slice(0, 60) || 'device';

    const code = crypto.randomBytes(32).toString('base64url');
    this.pendingCodes.set(code, {
      code,
      userId: principal.userId,
      username: principal.username,
      email: principal.email,
      roles: principal.roles,
      state,
      nonce,
      clientId,
      redirectUri,
      scope: scopeParts.join(' '),
      codeChallenge,
      codeChallengeMethod: 'S256',
      issuer,
      deviceName,
      expiresAtMs: Date.now() + CODE_TTL_MS,
    });

    this.logger.log(`Issued OIDC authorization code for "${clientId}" (${deviceName}) user "${principal.username}"`);

    return {
      code,
      state,
      redirect_uri: redirectUri,
      expires_in: Math.floor(CODE_TTL_MS / 1000),
    };
  }

  async handleTokenRequest(
    issuer: string,
    input: {
      grant_type?: string;
      grantType?: string;
      code?: string;
      code_verifier?: string;
      codeVerifier?: string;
      redirect_uri?: string;
      redirectUri?: string;
      client_id?: string;
      clientId?: string;
      refresh_token?: string;
      refreshToken?: string;
    },
  ) {
    const grantType = String(input.grant_type ?? input.grantType ?? 'authorization_code').trim();
    if (grantType === 'refresh_token') {
      return this.handleRefreshTokenGrant(issuer, input);
    }
    if (grantType !== 'authorization_code') {
      throw new BadRequestException(`Unsupported grant_type: ${grantType}`);
    }
    return this.handleAuthorizationCodeGrant(input);
  }

  private async handleAuthorizationCodeGrant(input: {
    code?: string;
    code_verifier?: string;
    codeVerifier?: string;
    redirect_uri?: string;
    redirectUri?: string;
    client_id?: string;
    clientId?: string;
  }) {
    this.pruneExpired();
    const code = String(input.code ?? '').trim();
    const verifier = String(input.code_verifier ?? input.codeVerifier ?? '').trim();
    const redirectUri = String(input.redirect_uri ?? input.redirectUri ?? '').trim();
    const clientId = String(input.client_id ?? input.clientId ?? '').trim();

    if (!code || !VERIFIER_RE.test(verifier)) {
      throw new BadRequestException('Invalid authorization code or PKCE code_verifier format');
    }

    const entry = this.pendingCodes.get(code);
    if (!entry) {
      throw new UnauthorizedException('Authorization code is invalid or expired');
    }
    // Single-use: consume immediately before PKCE check to defeat brute-force replay
    this.pendingCodes.delete(code);

    if (entry.expiresAtMs <= Date.now()) {
      throw new UnauthorizedException('Authorization code expired');
    }
    if (redirectUri && redirectUri !== entry.redirectUri) {
      throw new UnauthorizedException('redirect_uri mismatch');
    }
    if (clientId && clientId !== entry.clientId) {
      throw new UnauthorizedException('client_id mismatch');
    }

    const computedChallenge = base64UrlSha256(verifier);
    if (!safeEqualStrings(computedChallenge, entry.codeChallenge)) {
      throw new UnauthorizedException('PKCE S256 verification failed');
    }

    const tokens = await this.issueOidcTokenSet({
      userId: entry.userId,
      username: entry.username,
      email: entry.email,
      roles: entry.roles,
      issuer: entry.issuer,
      clientId: entry.clientId,
      scope: entry.scope,
      nonce: entry.nonce,
    });

    this.logger.log(`Exchanged OIDC code for "${entry.clientId}" (${entry.deviceName}) user "${entry.username}"`);
    return tokens;
  }

  private async handleRefreshTokenGrant(
    issuer: string,
    input: {
      refresh_token?: string;
      refreshToken?: string;
      client_id?: string;
      clientId?: string;
    },
  ) {
    const rawRefresh = String(input.refresh_token ?? input.refreshToken ?? '').trim();
    if (!rawRefresh) {
      throw new BadRequestException('Missing refresh_token');
    }
    const clientId = sanitizeClientId(input.client_id ?? input.clientId ?? 'comiread-cli');

    const tokenHash = sha256Hex(rawRefresh);
    const stored = await this.refreshRepo.findOne({ where: { tokenHash } });
    if (!stored || stored.revoked || new Date(stored.expiresAtUtc).getTime() <= Date.now()) {
      throw new UnauthorizedException('Invalid or expired refresh_token');
    }

    // Rotate refresh token atomically (single-use)
    stored.revoked = true;
    await this.refreshRepo.save(stored);

    const user = await this.authService.loadFullUser(stored.appUserId);
    const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
    const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
    if (!effectiveRoles.includes(PolicyConstants.UploadRole)) {
      throw new ForbiddenException('Upload role required for ingest client tokens');
    }

    return this.issueOidcTokenSet({
      userId: user.id,
      username: user.userName,
      email: user.email,
      roles: effectiveRoles,
      issuer,
      clientId,
      scope: DEFAULT_SCOPE,
    });
  }

  async revokeToken(input: { token?: string; refresh_token?: string }) {
    const raw = String(input.token ?? input.refresh_token ?? '').trim();
    if (!raw) {
      return {};
    }

    // 1. Try matching opaque refresh token
    const rt = await this.refreshRepo.findOne({ where: { tokenHash: sha256Hex(raw) } });
    if (rt && !rt.revoked) {
      rt.revoked = true;
      await this.refreshRepo.save(rt);
      this.logger.log(`Revoked OIDC refresh session #${rt.id} for userId=${rt.appUserId}`);
      return {};
    }

    // 2. Try matching access JWT carrying `sid`
    if (raw.split('.').length === 3) {
      try {
        const payload = await this.jwtService.verifyAsync<Record<string, any>>(raw, {
          secret: this.config.jwtSecret,
          ignoreExpiration: true,
        });
        const sid = Number(payload.sid);
        if (Number.isInteger(sid) && sid > 0) {
          await this.refreshRepo.update({ id: sid }, { revoked: true });
          this.logger.log(`Revoked OIDC session #${sid} via access token`);
        }
      } catch {
        // RFC 7009 §2.2: invalid tokens still return 200 OK
      }
    }

    return {};
  }

  getUserInfo(principal: AuthenticatedPrincipal) {
    return {
      sub: String(principal.userId),
      preferred_username: principal.username,
      name: principal.username,
      email: principal.email,
      roles: principal.roles,
      is_admin: principal.isAdmin,
    };
  }

  async whoami(principal?: AuthenticatedPrincipal) {
    if (!principal) {
      return {
        authenticated: true,
        authType: 'IngestKey',
        username: 'ingest-service-key',
        isAdmin: true,
        expiresAtUtc: null,
      };
    }
    let expiresAtUtc: string | null = null;
    let keyName: string | null = principal.clientId ?? null;
    if (principal.authType === 'AuthKey' && principal.authKey) {
      const entity = await this.authService.getAuthKeyByValue(principal.authKey);
      expiresAtUtc = entity?.expiresAtUtc ?? null;
      keyName = entity?.name ?? null;
    } else if (principal.authType === 'OIDC' && principal.sessionId) {
      const rt = await this.refreshRepo.findOne({ where: { id: principal.sessionId } });
      expiresAtUtc = rt?.expiresAtUtc ?? null;
    }
    return {
      authenticated: true,
      authType: principal.authType,
      userId: principal.userId,
      username: principal.username,
      email: principal.email,
      isAdmin: principal.isAdmin,
      keyName,
      expiresAtUtc,
    };
  }

  async revokeCurrentSession(principal?: AuthenticatedPrincipal, refreshToken?: string) {
    if (refreshToken) {
      await this.revokeToken({ token: refreshToken });
    }
    if (principal?.authType === 'OIDC' && principal.sessionId) {
      await this.refreshRepo.update({ id: principal.sessionId }, { revoked: true });
      this.logger.log(`Revoked OIDC session #${principal.sessionId} for user "${principal.username}"`);
      return { revoked: true, sessionId: principal.sessionId };
    }
    if (principal?.authType === 'AuthKey' && principal.authKey) {
      const entity = await this.authService.getAuthKeyByValue(principal.authKey);
      if (!entity) {
        return { revoked: Boolean(refreshToken), reason: 'Key already revoked' };
      }
      await this.authService.deleteAuthKey(principal.userId, entity.id);
      this.logger.log(`Revoked client auth key "${entity.name}" for user "${principal.username}"`);
      return { revoked: true, keyName: entity.name };
    }
    return { revoked: Boolean(refreshToken), reason: 'No revocable session on current credential' };
  }
}
