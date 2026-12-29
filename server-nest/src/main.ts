import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { Headers } from './common/constants';
import { GlobalExceptionFilter } from './common/exceptions';
import { ensureRuntimeDirectories, loadAppConfig } from './config/app-config';
import { SignalRService } from './infrastructure/realtime/signalr.service';

export async function bootstrap() {
  const config = loadAppConfig();
  ensureRuntimeDirectories(config);

  const app = await NestFactory.create(AppModule.register(config), {
    logger: ['error', 'warn', 'log'],
  });
  const logger = new Logger('Bootstrap');

  app.enableShutdownHooks();

  if (!config.isDevelopment) {
    const expressApp = app.getHttpAdapter().getInstance() as express.Express;
    expressApp.set('trust proxy', 1);
  }

  // Express security & transport middleware
  app.use(cookieParser());
  app.use(compression());
  app.use(express.text({ type: 'text/plain', limit: '2mb' }));
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(
    helmet({
      contentSecurityPolicy: false, // Angular SPA & EPUB reader require inline styles/data URLs
      crossOriginEmbedderPolicy: false,
      frameguard: config.allowIFraming ? false : { action: 'sameorigin' },
    }),
  );

  // Add frame-ancestors CSP header when iframing is disallowed (matches Startup.cs)
  app.use((_req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.setHeader(Headers.RobotsTag, 'noindex,nofollow');
    if (!config.allowIFraming) {
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none';");
    }
    next();
  });

  app.enableCors({
    origin: config.isDevelopment ? true : false,
    credentials: true,
    exposedHeaders: [Headers.ContentDisposition, Headers.Pagination],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: false, // Preserve compatibility with extra upstream DTO properties
      forbidUnknownValues: false,
    }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter(config.isDevelopment));

  // Swagger enabled only in development or when explicitly opted in
  if (config.enableSwagger) {
    const swaggerCfg = new DocumentBuilder()
      .setTitle('Comi Read API')
      .setDescription('Standalone NestJS API backend for Comi Read')
      .setVersion(config.version)
      .addApiKey({ type: 'apiKey', name: Headers.ApiKey, in: 'header' }, 'AuthKey')
      .addBearerAuth()
      .build();
    const doc = SwaggerModule.createDocument(app, swaggerCfg);
    SwaggerModule.setup('swagger', app, doc, {
      customSiteTitle: 'Comi Read API Docs',
      customfavIcon: '/assets/icons/favicon-32x32.png?v=2',
    });
  }

  // Static Angular SPA serving with strict non-API fallback exclusion
  const wwwroot = config.wwwrootDir;
  if (fs.existsSync(wwwroot)) {
    const httpAdapter = app.getHttpAdapter();
    const expressApp = httpAdapter.getInstance() as express.Express;
    expressApp.use(
      express.static(wwwroot, {
        index: 'index.html',
        maxAge: '24h',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
          if (filePath.endsWith('.bcmap')) {
            res.setHeader('Content-Type', 'application/octet-stream');
          } else if (filePath.endsWith('.ftl')) {
            res.setHeader('Content-Type', 'text/plain');
          }
        },
      }),
    );

    const excludedPrefixes = ['/api', '/hubs', '/oidc', '/kobo', '/signin-oidc', '/signout-callback-oidc', '/swagger', '/.well-known'];
    expressApp.get(/^(?!\/(?:api|hubs|oidc|kobo|signin-oidc|signout-callback-oidc|swagger|\.well-known)(?:\/|$)).*/, (req, res, next) => {
      if (excludedPrefixes.some((p) => req.path.toLowerCase().startsWith(p))) {
        return next();
      }
      const indexFile = path.join(wwwroot, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexFile);
      } else {
        next();
      }
    });
    logger.log(`Serving Angular SPA from ${wwwroot}`);
  } else {
    logger.log(`Angular build not found at ${wwwroot}; running in API-only mode`);
  }

  const host = config.ipAddresses?.trim() || '0.0.0.0';
  await app.listen(config.port, host);

  // Attach strict SignalR JSON v1 WebSocket gateway
  const server = app.getHttpServer();
  const signalR = app.get(SignalRService);
  signalR.attachToServer(server);

  logger.log(`Comi Read v${config.version} (boot ${config.bootId}) listening on http://${host}:${config.port}${config.baseUrl}`);
  return app;
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error('Fatal bootstrap error:', err);
    process.exit(1);
  });
}
