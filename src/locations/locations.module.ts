/**
 * File: src/locations/locations.module.ts
 * Purpose: Groups buildings, levels and units into one feature module.
 */
import { Module } from "@nestjs/common";
import { BuildingsController } from "./buildings/buildings.controller.js";
import { BuildingsService } from "./buildings/buildings.service.js";
import { LevelsController } from "./levels/levels.controller.js";
import { LevelsService } from "./levels/levels.service.js";
import { UnitsController } from "./units/units.controller.js";
import { UnitsService } from "./units/units.service.js";

@Module({
    controllers: [BuildingsController, LevelsController, UnitsController],
    providers: [BuildingsService, LevelsService, UnitsService],
    // ResidentsModule and MaintenanceModule use the unit rules (refreshOccupancy, assertPlace…);
    // ImportModule creates levels and units with the same services
    exports: [UnitsService, LevelsService],
})
export class LocationsModule { }