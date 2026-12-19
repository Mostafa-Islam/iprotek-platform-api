// Load .env (DATABASE_URL, PORT) before anything else runs
import "dotenv/config";
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module.js';

async function bootstrap() {
  // LOG_FORMAT=json (servers, Step 45): one JSON line per log on stdout, for `docker compose logs`. Default: Nest's coloured text
  const logger = process.env.LOG_FORMAT === 'json' ? new ConsoleLogger({ json: true, colors: false }) : undefined;

  // rawBody: the WhatsApp webhook signs the bytes as they arrived (Step 44); 1 MB = the same limit as its Next route
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, ...(logger ? { logger } : {}) });
  app.useBodyParser('json', { limit: '1mb' });

  // LOG_REQUESTS=on: one line per request — method, path WITHOUT the query (it may hold tokens), status and time. Never bodies or headers
  if (process.env.LOG_REQUESTS === 'on') {
    const http = new Logger('HTTP');
    app.use((req: Request, res: Response, next: NextFunction) => {
      const start = Date.now();
      res.on('finish', () => http.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - start}ms`));
      next();
    });
  }

  await app.listen(process.env.PORT ?? 4000);
}
await bootstrap();
