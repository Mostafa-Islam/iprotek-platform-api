/**
 * File: src/residents/residents.controller.ts
 * Purpose: Resident routes.
 *          GET    /residents?buildingId=&unitId=  → list (filters optional)        (residents.view)
 *          GET    /residents/:id                  → one resident                   (residents.view)
 *          POST   /residents                      → add                            (residents.create)
 *          PATCH  /residents/:id                  → edit (type can't change)       (residents.edit)
 *          PATCH  /residents/:id/status           → activate / deactivate          (residents.edit)
 *          DELETE /residents/:id                  → delete                         (residents.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { residentSchema, residentStatusSchema, type ResidentDto, type ResidentStatusDto } from "./resident.schema.js";
import { ResidentsService } from "./residents.service.js";

@Controller("residents")
export class ResidentsController {
    constructor(private readonly residents: ResidentsService) { }

    // List; both filters optional, but must be UUIDs when sent
    @RequirePermission("residents.view")
    @Get()
    findAll(
        @CurrentCompany() companyCode: string,
        @Query("buildingId", new ParseUUIDPipe({ optional: true })) buildingId?: string,
        @Query("unitId", new ParseUUIDPipe({ optional: true })) unitId?: string,
    ) {
        return this.residents.findAll(companyCode, { buildingId, unitId });
    }

    @RequirePermission("residents.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.residents.findOne(companyCode, id);
    }

    // Add a resident to a unit (unit becomes occupied)
    @RequirePermission("residents.create")
    @Post()
    create(
        @CurrentCompany() companyCode: string,
        @Body(new ZodValidationPipe(residentSchema)) dto: ResidentDto,
    ) {
        return this.residents.create(companyCode, dto);
    }

    // Edit details or move to another unit (type can't change)
    @RequirePermission("residents.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(residentSchema)) dto: ResidentDto,
    ) {
        return this.residents.update(companyCode, id, dto);
    }

    // Activate / deactivate (moved out)
    @RequirePermission("residents.edit")
    @Patch(":id/status")
    setStatus(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(residentStatusSchema)) dto: ResidentStatusDto,
    ) {
        return this.residents.setStatus(companyCode, id, dto.status);
    }

    // Delete (409 for an Owner / Master Tenant who still has members)
    @RequirePermission("residents.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.residents.remove(companyCode, id);
    }
}
