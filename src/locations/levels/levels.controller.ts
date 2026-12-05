/**
 * File: src/locations/levels/levels.controller.ts
 * Purpose: GET /levels                     → all levels of the company   (levels.view)
 *          GET /levels?buildingId=<uuid>   → levels of one building
 */
import { Controller, Get, ParseUUIDPipe, Query } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { LevelsService } from "./levels.service.js";

@Controller("levels")
export class LevelsController {
    constructor(private readonly levels: LevelsService) { }

    @RequirePermission("levels.view")
    @Get()
    findAll(
        @CurrentCompany() companyCode: string,
        // optional: missing is fine, but if sent it must be a valid UUID
        @Query("buildingId", new ParseUUIDPipe({ optional: true })) buildingId?: string,
    ) {
        return this.levels.findAll(companyCode, buildingId);
    }
}