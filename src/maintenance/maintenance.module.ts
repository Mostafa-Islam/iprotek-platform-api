/**
 * File: src/maintenance/maintenance.module.ts
 * Purpose: Asset & Maintenance module (module key "maintenance"): categories (4 types), assets,
 *          work orders and work requests; PPM and spare parts later. Imports only CORE modules — never
 *          another module: Locations (place rules), Settings (work-order settings), Auth (data scope),
 *          Storage (work-request photos).
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { AssetsController } from "./assets/assets.controller.js";
import { AssetsService } from "./assets/assets.service.js";
import { CategoriesController } from "./categories/categories.controller.js";
import { CategoriesService } from "./categories/categories.service.js";
import { WorkOrdersController } from "./work-orders/work-orders.controller.js";
import { WorkOrdersService } from "./work-orders/work-orders.service.js";
import { WorkRequestsController } from "./work-requests/work-requests.controller.js";
import { WorkRequestsService } from "./work-requests/work-requests.service.js";

@Module({
    imports: [LocationsModule, SettingsModule, AuthModule, StorageModule],
    controllers: [CategoriesController, AssetsController, WorkOrdersController, WorkRequestsController],
    providers: [CategoriesService, AssetsService, WorkOrdersService, WorkRequestsService],
})
export class MaintenanceModule { }
