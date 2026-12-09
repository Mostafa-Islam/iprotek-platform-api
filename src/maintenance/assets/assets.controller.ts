/**
 * File: src/maintenance/assets/assets.controller.ts
 * Purpose: Asset routes (Maintenance module).
 *          GET    /assets?buildingId=&levelId=&unitId=&categoryId=&status=&criticality=
 *                                → list (filters optional)                (assets.view)
 *          GET    /assets/:id    → one asset                              (assets.view)
 *          POST   /assets        → add (AST-00001 generated)              (assets.create)
 *          PATCH  /assets/:id    → edit (also status, location)           (assets.edit)
 *          DELETE /assets/:id    → delete                                 (assets.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { assetFilterSchema, assetSchema, type AssetDto, type AssetFilterDto } from "./asset.schema.js";
import { AssetsService } from "./assets.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("assets")
export class AssetsController {
    constructor(private readonly assets: AssetsService) { }

    // List; filters are checked (UUIDs, known status / criticality) → 400 when wrong
    @RequirePermission("assets.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(assetFilterSchema)) filter: AssetFilterDto) {
        return this.assets.findAll(companyCode, filter);
    }

    @RequirePermission("assets.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.assets.findOne(companyCode, id);
    }

    @RequirePermission("assets.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(assetSchema)) dto: AssetDto) {
        return this.assets.create(companyCode, dto);
    }

    @RequirePermission("assets.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(assetSchema)) dto: AssetDto,
    ) {
        return this.assets.update(companyCode, id, dto);
    }

    @RequirePermission("assets.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.assets.remove(companyCode, id);
    }
}
