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
import { AuthModule } from "./auth/auth.module.js";
import { RolesModule } from "./roles/roles.module.js";
import { AdminsModule } from "./admins/admins.module.js";
import { ResidentsModule } from "./residents/residents.module.js";
@Module({
  // Database client available everywhere
  imports: [PrismaModule, AuthModule, LocationsModule, RolesModule, AdminsModule, ResidentsModule],
  controllers: [AppController, HealthController],
  providers: [AppService],
})
export class AppModule { }