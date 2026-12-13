/**
 * File: src/leasing/units/leasing.controller.ts
 * Purpose: Leasing module lists and unit data (Step 38, module "leasing"). Data scope: assigned = my buildings.
 *          GET  /leasing/form-options              → buildings, units, parties, officers, Master Tenants, defaults (leasing.view)
 *          GET  /leasing/units?buildingId=&state=&search= → units with leasing data + state (leased / under offer /
 *                                                   vacant / off market)                                        (leasing.view)
 *          PUT  /leasing/units/:unitId             → save the unit's leasing data (asking rent, furnishing…)     (leasing.edit)
 */
import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { leasableUnitFilterSchema, leasableUnitSchema, type LeasableUnitDto, type LeasableUnitFilterDto } from "./leasable-unit.schema.js";
import { LeasableUnitsService } from "./leasable-units.service.js";

// Module "leasing": 403 when the company's subscription doesn't include it
@RequireModule("leasing")
@Controller("leasing")
export class LeasingController {
    constructor(private readonly units: LeasableUnitsService) { }

    @RequirePermission("leasing.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.units.formOptions(companyCode, user.sub);
    }

    @RequirePermission("leasing.view")
    @Get("units")
    listUnits(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(leasableUnitFilterSchema)) filter: LeasableUnitFilterDto) {
        return this.units.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("leasing.edit")
    @Put("units/:unitId")
    save(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("unitId", ParseUUIDPipe) unitId: string,
        @Body(new ZodValidationPipe(leasableUnitSchema)) dto: LeasableUnitDto,
    ) {
        return this.units.save(companyCode, user.sub, unitId, dto);
    }
}
