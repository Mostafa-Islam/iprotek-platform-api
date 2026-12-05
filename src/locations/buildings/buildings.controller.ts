/**
 * File: src/locations/buildings/buildings.controller.ts
 * Purpose: HTTP routes for buildings.
 *          GET /buildings       → list
 *          GET /buildings/:id   → details with levels and units
 */
import { Controller, Get, Param, ParseUUIDPipe } from "@nestjs/common";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { BuildingsService } from "./buildings.service.js";

@Controller("buildings")
export class BuildingsController {
    constructor(private readonly buildings: BuildingsService) { }

    // List all buildings of the caller's company
    @Get()
    findAll(@CurrentCompany() companyCode: string) {
        return this.buildings.findAll(companyCode);
    }

    // ParseUUIDPipe returns 400 if the id isn't a valid UUID
    @Get(":id")
    findOne(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
    ) {
        return this.buildings.findOne(companyCode, id);
    }
}