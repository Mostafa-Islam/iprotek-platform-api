/**
 * File: src/import/import.module.ts
 * Purpose: Bulk import (CORE): the framework (registry, engine, templates, jobs, routes) and the core
 *          importers (units, residents, staff). Modules add their own importers by importing this module and
 *          registering them in ImportRegistry (e.g. MaintenanceModule: assets, vendors, parts).
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { ResidentsModule } from "../residents/residents.module.js";
import { StaffModule } from "../staff/staff.module.js";
import { ImportRegistry } from "./import-registry.js";
import { ImportController } from "./import.controller.js";
import { ImportService } from "./import.service.js";
import { ResidentsImporter } from "./importers/residents.importer.js";
import { StaffImporter } from "./importers/staff.importer.js";
import { UnitsImporter } from "./importers/units.importer.js";

@Module({
    imports: [AuthModule, LocationsModule, ResidentsModule, StaffModule], // DataScopeService · Units/Levels · Residents · Staff
    controllers: [ImportController],
    providers: [ImportRegistry, ImportService, UnitsImporter, ResidentsImporter, StaffImporter],
    exports: [ImportRegistry], // modules register their importers
})
export class ImportModule { }
