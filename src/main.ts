// Load .env (DATABASE_URL, PORT) before anything else runs
import "dotenv/config";
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  await app.listen(process.env.PORT ?? 4000);
}
await bootstrap();
