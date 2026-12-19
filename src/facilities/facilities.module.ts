/**
 * File: src/facilities/facilities.module.ts
 * Purpose: Facility Booking module (module key "facilities", Step 37): facilities with their booking rules and photos,
 *          closures, bookings (office + residents' "My Bookings") and the "bookings blocked" unit hook; the Facility Usage
 *          report, the dashboard widgets and the unit / building history source (Step 37c).
 *          Imports only CORE modules — never another module (CLAUDE.md §3.1): Locations (place rules), Settings (time zone,
 *          week start), Auth (data scope), Storage (photos), History (this module registers its source there).
 *          Every controller has @RequireModule("facilities").
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { HistoryModule } from "../history/history.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { BookingsController } from "./bookings/bookings.controller.js";
import { BookingsService } from "./bookings/bookings.service.js";
import { MyBookingsController } from "./bookings/my-bookings.controller.js";
import { ClosuresController } from "./closures/closures.controller.js";
import { ClosuresService } from "./closures/closures.service.js";
import { FacilityDashboardController } from "./dashboard/facility-dashboard.controller.js";
import { FacilityDashboardService } from "./dashboard/facility-dashboard.service.js";
import { FacilityHistorySource } from "./history/facility-history.source.js";
import { FacilityReportsController } from "./reports/facility-reports.controller.js";
import { FacilityReportsService } from "./reports/facility-reports.service.js";
import { FacilitiesController } from "./facilities/facilities.controller.js";
import { FacilitiesService } from "./facilities/facilities.service.js";
import { FacilityPhotosService } from "./facilities/facility-photos.service.js";
import { UnitBlocksController } from "./unit-blocks/unit-blocks.controller.js";
import { UnitBlocksService } from "./unit-blocks/unit-blocks.service.js";

import { ModuleLinksModule } from "../module-links/module-links.module.js";
import { FacilityLinksService } from "./links/facility-links.service.js";
import { FacilityToolsService } from "./links/facility-tools.service.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ResidentToolsModule } from "../resident-tools/resident-tools.module.js";

@Module({
    imports: [LocationsModule, SettingsModule, AuthModule, StorageModule, HistoryModule, ModuleLinksModule, ResidentToolsModule, NotificationsModule],
    controllers: [FacilitiesController, BookingsController, MyBookingsController, ClosuresController, UnitBlocksController, FacilityReportsController, FacilityDashboardController],
    providers: [FacilityLinksService, FacilityToolsService, 
        FacilitiesService,
        FacilityPhotosService,
        BookingsService,
        ClosuresService,
        UnitBlocksService,
        FacilityReportsService, // Facility Usage report (Step 37c)
        FacilityDashboardService, // home dashboard widgets
        FacilityHistorySource, // unit / building history (registers itself in the core HistoryRegistry)
    ],
})
export class FacilitiesModule { }
