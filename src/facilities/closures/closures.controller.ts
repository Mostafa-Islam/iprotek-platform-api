/**
 * File: src/facilities/closures/closures.controller.ts
 * Purpose: Closure routes (Step 37, module "facilities"). Data scope: assigned = my buildings (404 / 400).
 *          GET    /facility-closures?facilityId=&buildingId=&past=1 → closures + flagged counts        (facilities.view)
 *          POST   /facility-closures                               → close a facility / a building     (facilities.create)
 *          POST   /facility-closures/:id/resolve                   → cancel or keep flagged bookings   (facilities.approve)
 *          DELETE /facility-closures/:id                           → remove (flags cleared)            (facilities.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { closureFilterSchema, closureSchema, resolveSchema, type ClosureDto, type ClosureFilterDto, type ResolveDto } from "./closure.schema.js";
import { ClosuresService } from "./closures.service.js";

// Module "facilities": 403 when the company's subscription doesn't include it
@RequireModule("facilities")
@Controller("facility-closures")
export class ClosuresController {
    constructor(private readonly closures: ClosuresService) { }

    @RequirePermission("facilities.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(closureFilterSchema)) filter: ClosureFilterDto) {
        return this.closures.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("facilities.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(closureSchema)) dto: ClosureDto) {
        return this.closures.create(companyCode, user.sub, dto);
    }

    @RequirePermission("facilities.approve")
    @HttpCode(200)
    @Post(":id/resolve")
    resolve(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(resolveSchema)) dto: ResolveDto,
    ) {
        return this.closures.resolve(companyCode, user.sub, id, dto);
    }

    @RequirePermission("facilities.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.closures.remove(companyCode, user.sub, id);
    }
}
