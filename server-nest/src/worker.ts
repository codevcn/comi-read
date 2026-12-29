import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ensureRuntimeDirectories, loadAppConfig } from './config/app-config';
import { JobQueueService } from './infrastructure/queue/job-queue.service';

async function bootstrapWorker() {
  const config = loadAppConfig();
  ensureRuntimeDirectories(config);

  const ctx = await NestFactory.createApplicationContext(AppModule.register(config), {
    logger: ['error', 'warn', 'log'],
  });
  ctx.enableShutdownHooks();

  const queue = ctx.get(JobQueueService);
  queue.setWorkersEnabled(true);

  const logger = new Logger('Worker');
  logger.log(`Comi Read background worker started (db=${config.dbPath})`);
}

bootstrapWorker().catch((err) => {
  console.error('Fatal worker error:', err);
  process.exit(1);
});
