/**
 * File: src/app.module.ts
 * Purpose: Root module: registers all feature modules of the API.
 */
import { LocationsModule } from "./locations/locations.module.js";
import { Module } from "@nestjs/common";
import { AppController } from "./app.controller.js";
import { AppService } from "./app.service.js";
import { PrismaModule } from "./prisma/prisma.module.js";
import { HealthController } from "./health/health.controller.js";

@Module({
  // Database client available everywhere
  imports: [PrismaModule, LocationsModule],
  controllers: [AppController, HealthController],
  providers: [AppService],
})
export class AppModule { }