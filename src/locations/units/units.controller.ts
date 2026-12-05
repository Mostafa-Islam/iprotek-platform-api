/**
 * File: src/locations/units/units.controller.ts
 * Purpose: GET /units                    → all units of the company   (units.view)
 *          GET /units?buildingId=<uuid>  → units of one building
 *          GET /units/:id                → one unit
 */
import { Controller, Get, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { UnitsService } from "./units.service.js";

@Controller("units")
export class UnitsController {
    constructor(private readonly units: UnitsService) { }

    @RequirePermission("units.view")
    @Get()
    findAll(
        @CurrentCompany() companyCode: string,
        @Query("buildingId", new ParseUUIDPipe({ optional: true })) buildingId?: string,
    ) {
        return this.units.findAll(companyCode, buildingId);
    }

    @RequirePermission("units.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.units.findOne(companyCode, id);
    }
}