/**
 * File: src/facilities/unit-blocks/unit-blocks.controller.ts
 * Purpose: "Bookings blocked" per unit (Step 37, defaulters hook #11). Data scope: assigned = my buildings.
 *          GET    /facility-unit-blocks        → blocked units          (facilities.view)
 *          POST   /facility-unit-blocks        → block a unit (reason)  (facilities.create)
 *          DELETE /facility-unit-blocks/:id    → allow bookings again   (facilities.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { unitBlockSchema, type UnitBlockDto } from "./unit-block.schema.js";
import { UnitBlocksService } from "./unit-blocks.service.js";

// Module "facilities": 403 when the company's subscription doesn't include it
@RequireModule("facilities")
@Controller("facility-unit-blocks")
export class UnitBlocksController {
    constructor(private readonly blocks: UnitBlocksService) { }

    @RequirePermission("facilities.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.blocks.findAll(companyCode, user.sub);
    }

    @RequirePermission("facilities.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(unitBlockSchema)) dto: UnitBlockDto) {
        return this.blocks.create(companyCode, user.sub, dto);
    }

    @RequirePermission("facilities.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.blocks.remove(companyCode, user.sub, id);
    }
}
