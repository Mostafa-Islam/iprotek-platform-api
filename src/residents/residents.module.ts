/**
 * File: src/residents/residents.module.ts
 * Purpose: Residents feature module. Uses UnitsService (from LocationsModule) to keep
 *          unit occupancy in sync.
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { ResidentsController } from "./residents.controller.js";
import { ResidentsService } from "./residents.service.js";

@Module({
    imports: [LocationsModule, AuthModule], // UnitsService · PortalAccessService
    controllers: [ResidentsController],
    providers: [ResidentsService],
})
export class ResidentsModule { }
