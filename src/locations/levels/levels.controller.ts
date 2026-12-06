/**
 * File: src/locations/levels/levels.controller.ts
 * Purpose: Level routes.
 *          GET    /levels                     → all levels of the company      (levels.view)
 *          GET    /levels?buildingId=<uuid>   → levels of one building         (levels.view)
 *          POST   /levels                     → create level + its units       (levels.create)
 *          PATCH  /levels/:id                 → rename                         (levels.edit)
 *          DELETE /levels/:id                 → delete with its units          (levels.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { createLevelSchema, updateLevelSchema, type CreateLevelDto, type UpdateLevelDto } from "./level.schema.js";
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

    // Create a level with its units (codes and numbers come from the front end)
    @RequirePermission("levels.create")
    @Post()
    create(
        @CurrentCompany() companyCode: string,
        @Body(new ZodValidationPipe(createLevelSchema)) dto: CreateLevelDto,
    ) {
        return this.levels.create(companyCode, dto);
    }

    // Rename a level (code and order can't change)
    @RequirePermission("levels.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(updateLevelSchema)) dto: UpdateLevelDto,
    ) {
        return this.levels.update(companyCode, id, dto);
    }

    // Delete a level and its units (409 if any unit is occupied)
    @RequirePermission("levels.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.levels.remove(companyCode, id);
    }
}
