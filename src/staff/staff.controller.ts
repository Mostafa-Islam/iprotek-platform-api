/**
 * File: src/staff/staff.controller.ts
 * Purpose: Staff routes (core).
 *          GET    /staff?buildingId=&skill=&status=  → list (filters optional)       (staff.view)
 *          GET    /staff/:id                         → one staff member             (staff.view)
 *          POST   /staff                             → add (EMP-0001 generated)     (staff.create)
 *          PATCH  /staff/:id                         → edit                         (staff.edit)
 *          PATCH  /staff/:id/status                  → activate / deactivate        (staff.edit)
 *          DELETE /staff/:id                         → delete                       (staff.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import {
    staffFilterSchema,
    staffSchema,
    staffStatusSchema,
    type StaffDto,
    type StaffFilterDto,
    type StaffStatusDto,
} from "./staff.schema.js";
import { StaffService } from "./staff.service.js";

@Controller("staff")
export class StaffController {
    constructor(private readonly staff: StaffService) { }

    // List; filters are checked (UUID, known skill, status) → 400 when wrong
    @RequirePermission("staff.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(staffFilterSchema)) filter: StaffFilterDto) {
        return this.staff.findAll(companyCode, filter);
    }

    @RequirePermission("staff.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.staff.findOne(companyCode, id);
    }

    @RequirePermission("staff.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(staffSchema)) dto: StaffDto) {
        return this.staff.create(companyCode, dto);
    }

    @RequirePermission("staff.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(staffSchema)) dto: StaffDto,
    ) {
        return this.staff.update(companyCode, id, dto);
    }

    @RequirePermission("staff.edit")
    @Patch(":id/status")
    setStatus(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(staffStatusSchema)) dto: StaffStatusDto,
    ) {
        return this.staff.setStatus(companyCode, id, dto.status);
    }

    @RequirePermission("staff.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.staff.remove(companyCode, id);
    }
}
