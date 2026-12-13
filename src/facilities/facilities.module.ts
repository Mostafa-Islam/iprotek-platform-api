/**
 * File: src/facilities/facilities.module.ts
 * Purpose: Facility Booking module (module key "facilities", Step 37): facilities with their booking rules and photos,
 *          closures, bookings (office + residents' "My Bookings") and the "bookings blocked" unit hook.
 *          Imports only CORE modules — never another module (CLAUDE.md §3.1): Locations (place rules), Settings (time zone,
 *          week start), Auth (data scope), Storage (photos). Every controller has @RequireModule("facilities").
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { BookingsController } from "./bookings/bookings.controller.js";
import { BookingsService } from "./bookings/bookings.service.js";
import { MyBookingsController } from "./bookings/my-bookings.controller.js";
import { ClosuresController } from "./closures/closures.controller.js";
import { ClosuresService } from "./closures/closures.service.js";
import { FacilitiesController } from "./facilities/facilities.controller.js";
import { FacilitiesService } from "./facilities/facilities.service.js";
import { FacilityPhotosService } from "./facilities/facility-photos.service.js";
import { UnitBlocksController } from "./unit-blocks/unit-blocks.controller.js";
import { UnitBlocksService } from "./unit-blocks/unit-blocks.service.js";

@Module({
    imports: [LocationsModule, SettingsModule, AuthModule, StorageModule],
    controllers: [FacilitiesController, BookingsController, MyBookingsController, ClosuresController, UnitBlocksController],
    providers: [FacilitiesService, FacilityPhotosService, BookingsService, ClosuresService, UnitBlocksService],
})
export class FacilitiesModule { }
