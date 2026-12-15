/**
 * File: src/locations/locations.module.ts
 * Purpose: Groups buildings, levels, units and unit restrictions (what a unit may not do, Step 40) into one feature module.
 */
import { Module } from "@nestjs/common";
import { BuildingsController } from "./buildings/buildings.controller.js";
import { BuildingsService } from "./buildings/buildings.service.js";
import { LevelsController } from "./levels/levels.controller.js";
import { LevelsService } from "./levels/levels.service.js";
import { UnitRestrictionsService } from "./restrictions/unit-restrictions.service.js";
import { UnitsController } from "./units/units.controller.js";
import { UnitsService } from "./units/units.service.js";

@Module({
    controllers: [BuildingsController, LevelsController, UnitsController],
    providers: [BuildingsService, LevelsService, UnitsService, UnitRestrictionsService],
    // ResidentsModule and MaintenanceModule use the unit rules (refreshOccupancy, assertPlace…);
    // ImportModule creates levels and units with the same services
    // Facilities and Leasing share the unit restrictions (one reads what the other sets)
    exports: [UnitsService, LevelsService, UnitRestrictionsService],
})
export class LocationsModule { }