/**
 * File: src/residents/residents.module.ts
 * Purpose: Residents feature module. Uses UnitsService (from LocationsModule) to keep
 *          unit occupancy in sync, and SettingsService for the company's today (stay dates).
 *          Resident documents (Step 34): ResidentDocumentsService + routes /residents/:id/documents, files through the
 *          core StorageService; exported for the core dashboard ("Documents expiring").
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { ResidentDocumentsController } from "./documents/resident-documents.controller.js";
import { ResidentDocumentsService } from "./documents/resident-documents.service.js";
import { ResidentsController } from "./residents.controller.js";
import { ResidentsService } from "./residents.service.js";
import { StayEventRegistry } from "./stay-events.js";

@Module({
    imports: [LocationsModule, AuthModule, SettingsModule, StorageModule], // UnitsService · PortalAccessService + DataScopeService · company today · files
    controllers: [ResidentsController, ResidentDocumentsController],
    providers: [ResidentsService, ResidentDocumentsService, StayEventRegistry],
    exports: [ResidentsService, ResidentDocumentsService, StayEventRegistry], // bulk import creates residents; the dashboard reads document alerts
})
export class ResidentsModule { }
