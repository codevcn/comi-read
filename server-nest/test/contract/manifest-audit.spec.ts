import * as fs from 'fs';
import * as path from 'path';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';

describe('OpenAPI Parity Manifest Audit', () => {
  it('verifies every manifest API operation is registered on the NestJS Express router', async () => {
    process.env.NODE_ENV = 'test';
    const manifestPath = path.resolve(__dirname, '../../../contracts/upstream/parity-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.register({
          dbPath: ':memory:',
          configDir: path.join(require('os').tmpdir(), 'comi-manifest-audit'),
          enableSwagger: false,
          wwwrootDir: path.join(require('os').tmpdir(), 'comi-no-ui'),
        }),
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    const expressApp = app.getHttpAdapter().getInstance();
    const registered = new Set<string>();
    const stack = expressApp.router?.stack ?? expressApp._router?.stack ?? [];
    for (const layer of stack) {
      if (layer.route?.path) {
        const normPath = String(layer.route.path)
          .toLowerCase()
          .replace(/:([a-z0-9_]+)/g, '{$1}')
          .replace(/\/$/, '');
        for (const method of Object.keys(layer.route.methods || {})) {
          if (layer.route.methods[method]) {
            registered.add(`${method.toUpperCase()} ${normPath}`);
          }
        }
      }
    }

    // Intentionally removed per Comi Read spec (Invite User feature replaced by self-registration)
    const removedInviteRoutes = new Set([
      'POST /api/account/invite',
      'GET /api/account/invite-url',
      'POST /api/account/resend-confirmation-email',
      'POST /api/account/confirm-email',
    ]);

    const missing: string[] = [];
    let totalApi = 0;
    let intentionallyRemoved = 0;
    for (const item of manifest.items) {
      if (item.kind !== 'api') continue;
      totalApi++;
      const [, method, rawPath] = item.id.split(':');
      const normPath = rawPath.toLowerCase().replace(/\/$/, '');
      const exactKey = `${method.toUpperCase()} ${normPath}`;
      if (removedInviteRoutes.has(exactKey)) {
        intentionallyRemoved++;
        continue;
      }
      // Normalize param names for matching ({seriesId} vs {id})
      const wildcard = (p: string) => p.replace(/\{[^}]+\}/g, '{*}');
      const matched =
        registered.has(exactKey) ||
        [...registered].some((r) => {
          const [rm, rp] = r.split(' ');
          return rm === method.toUpperCase() && wildcard(rp) === wildcard(normPath);
        });
      if (!matched) {
        missing.push(exactKey);
      }
    }

    await app.close();
    console.log(
      `Manifest API routes matched: ${totalApi - intentionallyRemoved - missing.length}/${totalApi - intentionallyRemoved} (intentionally removed: ${intentionallyRemoved}, missing: ${missing.length})`,
    );
    if (missing.length > 0) {
      console.log('Missing routes sample:', missing.slice(0, 30));
    }
    expect(totalApi).toBe(575);
    expect(intentionallyRemoved).toBe(4);
    expect(missing).toEqual([]);
  });
});
