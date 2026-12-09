/**
 * File: src/maintenance/ppm/ppm.controller.ts
 * Purpose: PPM plan routes (Maintenance module). The data scope (all / assigned / own) applies to every
 *          route — outside it → 404.
 *          GET    /ppm?status=&buildingId=&categoryId=&frequencyUnit=&assetId=&search=
 *                                          → { today, allowAsOf, plans }          (ppm.view)
 *          GET    /ppm/form-options        → lists for the form                   (ppm.view)
 *          GET    /ppm/:id                 → one + work-order history + rates     (ppm.view)
 *          POST   /ppm                     → create                               (ppm.create)
 *          PATCH  /ppm/:id                 → edit                                 (ppm.edit)
 *          POST   /ppm/:id/pause           → pause                                (ppm.edit)
 *          POST   /ppm/:id/resume          → resume                               (ppm.edit)
 *          POST   /ppm/:id/generate        → next due date's work order(s) now    (ppm.edit)
 *          POST   /ppm/run {asOf?, planId?} → run the generator now               (ppm.edit; asOf needs PPM_ALLOW_ASOF=true)
 *          DELETE /ppm/:id                 → delete (no work orders yet)          (ppm.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { ppmFilterSchema, ppmPlanSchema, ppmRunSchema, type PpmFilterDto, type PpmPlanDto, type PpmRunDto } from "./ppm.schema.js";
import { PpmService } from "./ppm.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("ppm")
export class PpmController {
    constructor(private readonly ppm: PpmService) { }

    @RequirePermission("ppm.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(ppmFilterSchema)) filter: PpmFilterDto) {
        return this.ppm.findAll(companyCode, user.sub, filter);
    }

    // Declared before ":id" so "form-options" isn't read as an id
    @RequirePermission("ppm.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.ppm.formOptions(companyCode, user.sub);
    }

    @RequirePermission("ppm.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.ppm.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("ppm.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(ppmPlanSchema)) dto: PpmPlanDto) {
        return this.ppm.create(companyCode, user.sub, dto);
    }

    // Declared before ":id/…" routes; runs the generator for the plans in the user's scope
    @RequirePermission("ppm.edit")
    @HttpCode(200)
    @Post("run")
    run(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(ppmRunSchema)) dto: PpmRunDto) {
        return this.ppm.run(companyCode, user.sub, dto);
    }

    @RequirePermission("ppm.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(ppmPlanSchema)) dto: PpmPlanDto,
    ) {
        return this.ppm.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("ppm.edit")
    @HttpCode(200)
    @Post(":id/pause")
    pause(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.ppm.pause(companyCode, user.sub, id);
    }

    @RequirePermission("ppm.edit")
    @HttpCode(200)
    @Post(":id/resume")
    resume(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.ppm.resume(companyCode, user.sub, id);
    }

    @RequirePermission("ppm.edit")
    @HttpCode(200)
    @Post(":id/generate")
    generate(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.ppm.generateNow(companyCode, user.sub, id);
    }

    @RequirePermission("ppm.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.ppm.remove(companyCode, user.sub, id);
    }
}
