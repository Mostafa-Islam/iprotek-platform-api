/**
 * File: src/maintenance/vendors/vendors.controller.ts
 * Purpose: Vendor routes (Maintenance module) — external contractors / suppliers.
 *          GET    /vendors?serviceId=&status=&search=  → list               (vendors.view)
 *          GET    /vendors/form-options                → services list (WORK_ORDER categories) (vendors.view)
 *          GET    /vendors/:id                         → one                (vendors.view)
 *          POST   /vendors                             → create             (vendors.create)
 *          PATCH  /vendors/:id                         → edit               (vendors.edit)
 *          PATCH  /vendors/:id/status                  → activate / deactivate (vendors.edit)
 *          DELETE /vendors/:id                         → delete (not while used) (vendors.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { vendorFilterSchema, vendorSchema, vendorStatusSchema, type VendorDto, type VendorFilterDto, type VendorStatusDto } from "./vendor.schema.js";
import { VendorsService } from "./vendors.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("vendors")
export class VendorsController {
    constructor(private readonly vendors: VendorsService) { }

    @RequirePermission("vendors.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(vendorFilterSchema)) filter: VendorFilterDto) {
        return this.vendors.findAll(companyCode, filter);
    }

    // Declared before ":id" so "form-options" isn't read as an id
    @RequirePermission("vendors.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string) {
        return this.vendors.formOptions(companyCode);
    }

    @RequirePermission("vendors.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.vendors.findOne(companyCode, id);
    }

    @RequirePermission("vendors.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(vendorSchema)) dto: VendorDto) {
        return this.vendors.create(companyCode, dto);
    }

    @RequirePermission("vendors.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(vendorSchema)) dto: VendorDto) {
        return this.vendors.update(companyCode, id, dto);
    }

    @RequirePermission("vendors.edit")
    @Patch(":id/status")
    setStatus(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(vendorStatusSchema)) dto: VendorStatusDto) {
        return this.vendors.setStatus(companyCode, id, dto.status);
    }

    @RequirePermission("vendors.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.vendors.remove(companyCode, id);
    }
}
