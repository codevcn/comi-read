import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { PolicyConstants } from '../../common/constants';
import { AuthenticatedRequest, Public, RequireRoles } from '../auth/auth.guards';
import { IngestAuthGuard } from './ingest.guard';
import { IngestAuthService } from './ingest-auth.service';

@ApiTags('OIDC Discovery')
@Controller('.well-known')
export class WellKnownOidcController {
  constructor(private readonly ingestAuth: IngestAuthService) {}

  @Public()
  @Get('openid-configuration')
  discovery(@Req() req: Request) {
    const issuer = this.ingestAuth.resolveIssuer(req.protocol, req.get('host'));
    return this.ingestAuth.getOpenIdConfiguration(issuer);
  }

  @Public()
  @Get('jwks.json')
  jwks() {
    return this.ingestAuth.getJwks();
  }
}

@ApiTags('Ingest Auth')
@Controller('api/ingest/auth')
export class IngestAuthController {
  constructor(private readonly ingestAuth: IngestAuthService) {}

  /**
   * Browser-authenticated endpoint: user logged into Comi Read Web UI approves RFC 8252 + OIDC authorization.
   */
  @Post('authorize')
  @RequireRoles(PolicyConstants.UploadRole)
  @HttpCode(200)
  authorize(
    @Req() req: AuthenticatedRequest,
    @Body()
    body: {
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
    const issuer = this.ingestAuth.resolveIssuer(req.protocol, req.get('host'));
    return this.ingestAuth.createAuthorizationCode(req.user!, issuer, body);
  }

  /**
   * Standard OAuth 2.0 / OIDC token endpoint (authorization_code with PKCE S256, and refresh_token rotation).
   * Accepts both application/x-www-form-urlencoded (RFC 6749) and application/json.
   */
  @Public()
  @Post('token')
  @HttpCode(200)
  token(@Req() req: Request, @Body() body: Record<string, any>) {
    const issuer = this.ingestAuth.resolveIssuer(req.protocol, req.get('host'));
    return this.ingestAuth.handleTokenRequest(issuer, body ?? {});
  }

  /**
   * Compatibility alias for token endpoint.
   */
  @Public()
  @Post('exchange')
  @HttpCode(200)
  exchange(@Req() req: Request, @Body() body: Record<string, any>) {
    const issuer = this.ingestAuth.resolveIssuer(req.protocol, req.get('host'));
    return this.ingestAuth.handleTokenRequest(issuer, body ?? {});
  }

  /**
   * RFC 7009 token revocation endpoint.
   */
  @Public()
  @Post('revoke')
  @HttpCode(200)
  revoke(@Body() body: { token?: string; refresh_token?: string }) {
    return this.ingestAuth.revokeToken(body ?? {});
  }

  /**
   * Standard OIDC UserInfo endpoint.
   */
  @Get('userinfo')
  userinfo(@Req() req: AuthenticatedRequest) {
    return this.ingestAuth.getUserInfo(req.user!);
  }

  @Public()
  @UseGuards(IngestAuthGuard)
  @Get('whoami')
  whoami(@Req() req: AuthenticatedRequest) {
    return this.ingestAuth.whoami(req.user);
  }

  @Public()
  @UseGuards(IngestAuthGuard)
  @Post('logout')
  @HttpCode(200)
  logout(@Req() req: AuthenticatedRequest, @Body() body?: { refresh_token?: string }) {
    return this.ingestAuth.revokeCurrentSession(req.user, body?.refresh_token);
  }
}
