// Load .env (DATABASE_URL, PORT) before anything else runs
import "dotenv/config";
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

async function bootstrap() {
  // rawBody: the WhatsApp webhook signs the bytes as they arrived (Step 44); 1 MB = the same limit as its Next route
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.useBodyParser('json', { limit: '1mb' });
  await app.listen(process.env.PORT ?? 4000);
}
await bootstrap();
