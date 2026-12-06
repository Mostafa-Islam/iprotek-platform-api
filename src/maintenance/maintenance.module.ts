/**
 * File: src/maintenance/maintenance.module.ts
 * Purpose: Asset & Maintenance module (module key "maintenance"): categories (4 types) and assets now;
 *          work orders, PPM and spare parts later. Imports only CORE modules (Locations; Staff and
 *          Settings in Step 21) — never another module.
 */
import { Module } from "@nestjs/common";
import { LocationsModule } from "../locations/locations.module.js";
import { AssetsController } from "./assets/assets.controller.js";
import { AssetsService } from "./assets/assets.service.js";
import { CategoriesController } from "./categories/categories.controller.js";
import { CategoriesService } from "./categories/categories.service.js";

@Module({
    imports: [LocationsModule], // UnitsService.assertPlace
    controllers: [CategoriesController, AssetsController],
    providers: [CategoriesService, AssetsService],
})
export class MaintenanceModule { }
