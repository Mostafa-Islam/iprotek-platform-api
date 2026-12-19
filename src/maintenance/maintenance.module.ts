/**
 * File: src/maintenance/maintenance.module.ts
 * Purpose: Asset & Maintenance module (module key "maintenance"): categories (4 types), assets,
 *          work orders, work requests, PPM plans (+ the PPM scheduler timer), tenant appointments (Step 35), DLP periods + defects
 *          (Step 36), vendors, stores and spare parts
 *          (StockService = the only way stock changes). Imports only CORE modules — never
 *          another module: Locations (place rules), Settings (work-order settings), Auth (data scope),
 *          Storage (work-request photos), Import (bulk import: it registers its assets / vendors / parts importers).
 *          Subscriptions: every controller has @RequireModule("maintenance") (403 without the module) and the
 *          PPM scheduler skips companies without it.
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { HistoryModule } from "../history/history.module.js";
import { ImportModule } from "../import/import.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { ModuleLinksModule } from "../module-links/module-links.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ResidentToolsModule } from "../resident-tools/resident-tools.module.js";
import { RequestToolsService } from "./links/request-tools.service.js";
import { RatingsModule } from "../ratings/ratings.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { AppointmentsController } from "./appointments/appointments.controller.js";
import { AppointmentsService } from "./appointments/appointments.service.js";
import { MyAppointmentsController } from "./appointments/my-appointments.controller.js";
import { AssetsController } from "./assets/assets.controller.js";
import { AssetFilesService } from "./assets/asset-files.service.js";
import { AssetsService } from "./assets/assets.service.js";
import { CategoriesController } from "./categories/categories.controller.js";
import { CategoriesService } from "./categories/categories.service.js";
import { DefectsController } from "./defects/defects.controller.js";
import { DefectsService } from "./defects/defects.service.js";
import { DlpPeriodsController } from "./dlp-periods/dlp-periods.controller.js";
import { DlpPeriodsService } from "./dlp-periods/dlp-periods.service.js";
import { MaintenanceHistorySource } from "./history/maintenance-history.source.js";
import { AssetsImporter } from "./import/assets.importer.js";
import { PartsImporter } from "./import/parts.importer.js";
import { VendorsImporter } from "./import/vendors.importer.js";
import { MaintenanceLinksService } from "./links/maintenance-links.service.js";
import { PartsController } from "./parts/parts.controller.js";
import { PartsService } from "./parts/parts.service.js";
import { StockService } from "./parts/stock.service.js";
import { PpmGeneratorService } from "./ppm/ppm-generator.service.js";
import { PpmSchedulerService } from "./ppm/ppm-scheduler.service.js";
import { PpmController } from "./ppm/ppm.controller.js";
import { PpmService } from "./ppm/ppm.service.js";
import { ReportsController } from "./reports/reports.controller.js";
import { MaintenanceDashboardController } from "./dashboard/maintenance-dashboard.controller.js";
import { MaintenanceDashboardService } from "./dashboard/maintenance-dashboard.service.js";
import { ReportsService } from "./reports/reports.service.js";
import { StoresController } from "./stores/stores.controller.js";
import { StoresService } from "./stores/stores.service.js";
import { VendorsController } from "./vendors/vendors.controller.js";
import { VendorsService } from "./vendors/vendors.service.js";
import { WorkOrdersController } from "./work-orders/work-orders.controller.js";
import { WorkOrderPhotosService } from "./work-orders/work-order-photos.service.js";
import { WorkOrdersService } from "./work-orders/work-orders.service.js";
import { WorkRequestsController } from "./work-requests/work-requests.controller.js";
import { WorkRequestsService } from "./work-requests/work-requests.service.js";

@Module({
    // All core; ImportModule = bulk import (this module registers its importers there)
    // SubscriptionsModule = the PPM scheduler skips companies without this module
    // ModuleLinksModule + RatingsModule (core, Step 43) = what other modules may ask, and which work orders can be rated
    // HistoryModule = unit / building history (this module registers its source there)
    imports: [LocationsModule, SettingsModule, AuthModule, StorageModule, ImportModule, SubscriptionsModule, HistoryModule, ModuleLinksModule, RatingsModule, ResidentToolsModule, NotificationsModule],
    controllers: [CategoriesController, AssetsController, WorkOrdersController, WorkRequestsController, PpmController, VendorsController, StoresController, PartsController, ReportsController, MaintenanceDashboardController, AppointmentsController, MyAppointmentsController, DlpPeriodsController, DefectsController],
    providers: [
        CategoriesService,
        AssetsService,
        AssetFilesService, // asset photos + PDF documents (Step 29)
        AppointmentsService, // tenant appointments (Step 35) — used by work orders, the PPM generator and the dashboard
        WorkOrdersService,
        WorkOrderPhotosService, // before / after photos (Step 29)
        WorkRequestsService,
        DlpPeriodsService, // DLP periods (Step 36) — used by defects (eligibility)
        DefectsService, // defects (Step 36) — used by work requests (convert to defect)
        PpmService,
        PpmGeneratorService,
        PpmSchedulerService,
        VendorsService,
        StoresService,
        StockService,
        PartsService,
        ReportsService, // reports (Step 27b)
        MaintenanceDashboardService, // home dashboard widgets (Step 28)
        // Bulk import (Settings → Import): assets, vendors, parts
        AssetsImporter,
        VendorsImporter,
        PartsImporter,
        // Unit / building history (Step 31): work orders, PPM, requests, assets, parts
        MaintenanceHistorySource,
        MaintenanceLinksService, // registers itself in ModuleLinks and RatingRegistry (Step 43)
        RequestToolsService, // what residents' chats may ask and prepare (Step 44)
    ],
})
export class MaintenanceModule { }
