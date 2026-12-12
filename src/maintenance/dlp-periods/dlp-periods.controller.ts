/**
 * File: src/maintenance/dlp-periods/dlp-periods.controller.ts
 * Purpose: DLP period routes (Step 36, Maintenance module). Data scope: all / assigned buildings (own → none, 404).
 *          GET    /dlp-periods?buildingId=&vendorId=&status=&alert=ending|ended&search=
 *                                                  → list with state / alert / open defects    (dlp-periods.view)
 *          GET    /dlp-periods/form-options        → buildings, levels, units, contractors     (dlp-periods.view)
 *          GET    /dlp-periods/:id                 → one + its defects                          (dlp-periods.view)
 *          POST   /dlp-periods                     → create (DLP-0001)                         (dlp-periods.create)
 *          PATCH  /dlp-periods/:id                 → edit (ACTIVE only)                        (dlp-periods.edit)
 *          POST   /dlp-periods/:id/close {note}    → CLOSED (no open defects, 409)             (dlp-periods.edit)
 *          POST   /dlp-periods/:id/activate        → ACTIVE again                              (dlp-periods.edit)
 *          DELETE /dlp-periods/:id                 → delete (no defects, 409)                  (dlp-periods.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { closePeriodSchema, dlpPeriodFilterSchema, dlpPeriodSchema, type ClosePeriodDto, type DlpPeriodDto, type DlpPeriodFilterDto } from "./dlp-period.schema.js";
import { DlpPeriodsService } from "./dlp-periods.service.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("dlp-periods")
export class DlpPeriodsController {
    constructor(private readonly periods: DlpPeriodsService) { }

    @RequirePermission("dlp-periods.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(dlpPeriodFilterSchema)) filter: DlpPeriodFilterDto) {
        return this.periods.findAll(companyCode, user.sub, filter);
    }

    // Declared before ":id" so "form-options" isn't read as an id
    @RequirePermission("dlp-periods.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.periods.formOptions(companyCode, user.sub);
    }

    @RequirePermission("dlp-periods.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.periods.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("dlp-periods.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(dlpPeriodSchema)) dto: DlpPeriodDto) {
        return this.periods.create(companyCode, user.sub, dto);
    }

    @RequirePermission("dlp-periods.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(dlpPeriodSchema)) dto: DlpPeriodDto,
    ) {
        return this.periods.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("dlp-periods.edit")
    @HttpCode(200)
    @Post(":id/close")
    close(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(closePeriodSchema)) dto: ClosePeriodDto,
    ) {
        return this.periods.close(companyCode, user.sub, id, dto);
    }

    @RequirePermission("dlp-periods.edit")
    @HttpCode(200)
    @Post(":id/activate")
    activate(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.periods.activate(companyCode, user.sub, id);
    }

    @RequirePermission("dlp-periods.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.periods.remove(companyCode, user.sub, id);
    }
}
