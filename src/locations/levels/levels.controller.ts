/**
 * File: src/locations/levels/levels.controller.ts
 * Purpose: GET /levels                     → all levels of the company
 *          GET /levels?buildingId=<uuid>   → levels of one building
 */
import { Controller, Get, ParseUUIDPipe, Query } from "@nestjs/common";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { LevelsService } from "./levels.service.js";

@Controller("levels")
export class LevelsController {
    constructor(private readonly levels: LevelsService) { }

    @Get()
    findAll(
        @CurrentCompany() companyCode: string,
        // optional: missing is fine, but if sent it must be a valid UUID
        @Query("buildingId", new ParseUUIDPipe({ optional: true })) buildingId?: string,
    ) {
        return this.levels.findAll(companyCode, buildingId);
    }
}