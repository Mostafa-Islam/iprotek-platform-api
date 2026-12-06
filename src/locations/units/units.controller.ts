/**
 * File: src/locations/units/units.controller.ts
 * Purpose: Unit routes.
 *          GET    /units                    → all units of the company      (units.view)
 *          GET    /units?buildingId=<uuid>  → units of one building         (units.view)
 *          GET    /units/:id                → one unit                      (units.view)
 *          POST   /units                    → create many units (bulk)      (units.create)
 *          PATCH  /units/:id                → edit number, type, area       (units.edit)
 *          DELETE /units/:id                → delete (not if occupied)      (units.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { createUnitsSchema, updateUnitSchema, type CreateUnitsDto, type UpdateUnitDto } from "./unit.schema.js";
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

    // Bulk create: units on one or more levels of one building
    @RequirePermission("units.create")
    @Post()
    create(
        @CurrentCompany() companyCode: string,
        @Body(new ZodValidationPipe(createUnitsSchema)) dto: CreateUnitsDto,
    ) {
        return this.units.create(companyCode, dto);
    }

    // Edit one unit (it stays on its level)
    @RequirePermission("units.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(updateUnitSchema)) dto: UpdateUnitDto,
    ) {
        return this.units.update(companyCode, id, dto);
    }

    // Delete one unit (409 if occupied)
    @RequirePermission("units.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.units.remove(companyCode, id);
    }
}
