import * as crypto from 'crypto';
import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { PolicyConstants } from '../../common/constants';
import type { AuthenticatedRequest } from '../auth/auth.guards';

export const INGEST_KEY_HEADER = 'x-ingest-key';

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

@Injectable()
export class IngestAuthGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();

    // Allow dedicated scoped INGEST_API_KEY (constant-time compare via SHA-256 digests)
    const rawHeader = req.headers[INGEST_KEY_HEADER];
    let presentedKey: string | undefined;
    if (typeof rawHeader === 'string' && rawHeader.trim().length > 0) {
      presentedKey = rawHeader.trim();
    } else if (typeof req.headers.authorization === 'string' && req.headers.authorization.toLowerCase().startsWith('bearer ')) {
      const candidate = req.headers.authorization.slice(7).trim();
      if (candidate && candidate.split('.').length !== 3) {
        presentedKey = candidate;
      }
    }

    if (presentedKey) {
      if (!this.config.ingestApiKey) {
        throw new UnauthorizedException('Ingest API key is not configured on this server');
      }
      const expectedDigest = sha256Buffer(this.config.ingestApiKey);
      const presentedDigest = sha256Buffer(presentedKey);
      if (crypto.timingSafeEqual(expectedDigest, presentedDigest)) {
        return true;
      }
      throw new UnauthorizedException('Invalid ingest API key');
    }

    // Check effective 'Upload' role from DB RoleInclusions (Admin inherits Upload automatically)
    if (req.user) {
      if (req.user.roles.includes(PolicyConstants.UploadRole)) {
        return true;
      }
      throw new ForbiddenException('Upload role or valid ingest API key required');
    }

    throw new UnauthorizedException('Missing ingest credentials');
  }
}
