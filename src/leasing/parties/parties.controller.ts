/**
 * File: src/leasing/parties/parties.controller.ts
 * Purpose: Contract party routes (Step 38, module "leasing"): tenants and owners. ID numbers masked in lists.
 *          GET    /lease-parties?search=&role=owner|tenant&status=  → list (scope: linked to my records)   (leasing.view)
 *          GET    /lease-parties/:id                               → party + its contracts              (leasing.view)
 *          POST   /lease-parties                                   → create                             (leasing.create)
 *          PATCH  /lease-parties/:id                               → edit                               (leasing.edit)
 *          DELETE /lease-parties/:id                               → delete (unused only)               (leasing.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { PartiesService } from "./parties.service.js";
import { partyFilterSchema, partySchema, type PartyDto, type PartyFilterDto } from "./party.schema.js";

@RequireModule("leasing")
@Controller("lease-parties")
export class PartiesController {
    constructor(private readonly parties: PartiesService) { }

    @RequirePermission("leasing.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(partyFilterSchema)) filter: PartyFilterDto) {
        return this.parties.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("leasing.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.parties.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("leasing.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(partySchema)) dto: PartyDto) {
        return this.parties.create(companyCode, user.sub, dto);
    }

    @RequirePermission("leasing.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(partySchema)) dto: PartyDto) {
        return this.parties.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.parties.remove(companyCode, user.sub, id);
    }
}
