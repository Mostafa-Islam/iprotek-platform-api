/**
 * File: src/maintenance/stores/stores.controller.ts
 * Purpose: Store routes (Settings → Stores, Maintenance module) — spare-parts permissions, not settings.*.
 *          GET    /stores       → list with part count + stock value      (spare-parts.view)
 *          GET    /stores/form-options → buildings / levels / units for the place picker (spare-parts.view)
 *          POST   /stores       → create                                  (spare-parts.edit)
 *          PATCH  /stores/:id   → edit (name, place, notes, status)       (spare-parts.edit)
 *          DELETE /stores/:id   → delete (only without stock movements)   (spare-parts.edit)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { storeSchema, type StoreDto } from "./store.schema.js";
import { StoresService } from "./stores.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("stores")
export class StoresController {
    constructor(private readonly stores: StoresService) { }

    @RequirePermission("spare-parts.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string) {
        return this.stores.findAll(companyCode);
    }

    // The place picker can't use the core lists (a parts manager may not have buildings.view)
    @RequirePermission("spare-parts.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string) {
        return this.stores.formOptions(companyCode);
    }

    @RequirePermission("spare-parts.edit")
    @Post()
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(storeSchema)) dto: StoreDto) {
        return this.stores.create(companyCode, dto);
    }

    @RequirePermission("spare-parts.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(storeSchema)) dto: StoreDto) {
        return this.stores.update(companyCode, id, dto);
    }

    @RequirePermission("spare-parts.edit")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.stores.remove(companyCode, id);
    }
}
