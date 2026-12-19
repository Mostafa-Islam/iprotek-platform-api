/**
 * File: src/services/services.module.ts
 * Purpose: Resident Services module (module key "services", Step 43): the service catalogue, service requests (office + residents' "My
 *          Services") and the move-in / move-out forms; dashboard widgets and the unit / building history source.
 *          Imports only CORE modules. It talks to Leasing and Maintenance only through the core ModuleLinks, hears about moves through
 *          the core StayEventRegistry and lets residents rate its jobs through the core RatingRegistry.
 *          Every controller has @RequireModule("services").
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { EmailModule } from "../email/email.module.js";
import { HistoryModule } from "../history/history.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { ModuleLinksModule } from "../module-links/module-links.module.js";
import { RatingsModule } from "../ratings/ratings.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ResidentToolsModule } from "../resident-tools/resident-tools.module.js";
import { ServiceToolsService } from "./links/service-tools.service.js";
import { ResidentsModule } from "../residents/residents.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { CatalogueController } from "./catalogue/catalogue.controller.js";
import { CatalogueService } from "./catalogue/catalogue.service.js";
import { ServiceDashboardController, ServiceDashboardService } from "./dashboard/service-dashboard.js";
import { ServiceHistorySource } from "./history/service-history.source.js";
import { InspectionsController, MyInspectionsController } from "./inspections/inspections.controller.js";
import { InspectionsService } from "./inspections/inspections.service.js";
import { MyServicesController } from "./requests/my-services.controller.js";
import { ServiceRequestsController } from "./requests/service-requests.controller.js";
import { ServiceRequestsService } from "./requests/service-requests.service.js";

@Module({
    imports: [LocationsModule, ResidentsModule, SettingsModule, SubscriptionsModule, AuthModule, StorageModule, EmailModule, HistoryModule, RatingsModule, ModuleLinksModule, ResidentToolsModule, NotificationsModule],
    controllers: [CatalogueController, ServiceRequestsController, MyServicesController, InspectionsController, MyInspectionsController, ServiceDashboardController],
    providers: [CatalogueService, ServiceRequestsService, InspectionsService, ServiceDashboardService, ServiceHistorySource, ServiceToolsService],
})
export class ServicesModule { }
