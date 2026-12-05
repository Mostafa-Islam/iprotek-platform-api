/**
 * File: src/locations/buildings/buildings.controller.ts
 * Purpose: HTTP routes for buildings.
 *          GET    /buildings       → list                          (buildings.view)
 *          GET    /buildings/:id   → details                       (buildings.view)
 *          POST   /buildings       → create                        (buildings.create)
 *          DELETE /buildings/:id   → delete with levels and units  (buildings.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { createBuildingSchema, type CreateBuildingDto } from "./create-building.schema.js";
import { BuildingsService } from "./buildings.service.js";

@Controller("buildings")
export class BuildingsController {
    constructor(private readonly buildings: BuildingsService) { }

    // List all buildings of the caller's company
    @RequirePermission("buildings.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string) {
        return this.buildings.findAll(companyCode);
    }

    // One building with levels and units (400 if the id isn't a UUID)
    @RequirePermission("buildings.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.buildings.findOne(companyCode, id);
    }

    // Create building + levels + units (body validated by zod)
    @RequirePermission("buildings.create")
    @Post()
    create(
        @CurrentCompany() companyCode: string,
        @Body(new ZodValidationPipe(createBuildingSchema)) dto: CreateBuildingDto,
    ) {
        return this.buildings.create(companyCode, dto);
    }

    // Delete building + its levels and units (cascade in the database)
    @RequirePermission("buildings.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.buildings.remove(companyCode, id);
    }
}