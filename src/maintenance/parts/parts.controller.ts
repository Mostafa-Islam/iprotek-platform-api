/**
 * File: src/maintenance/parts/parts.controller.ts
 * Purpose: Spare-part routes (Maintenance module). Parts belong to the whole company (no data scope);
 *          work orders listed with a part follow the role's scope.
 *          GET    /parts?categoryId=&storeId=&stock=IN_STOCK|LOW|OUT&status=&assetId=&search=
 *                                               → stats + list                       (spare-parts.view)
 *          GET    /parts/form-options          → lists for the form / stock dialogs  (spare-parts.view)
 *          GET    /parts/usage?assetId=        → parts used on an asset's work orders (spare-parts.view)
 *          GET    /parts/:id                   → one + stock per store, movements, work orders (spare-parts.view)
 *          POST   /parts                       → create                              (spare-parts.create)
 *          PATCH  /parts/:id                   → edit                                (spare-parts.edit)
 *          PATCH  /parts/:id/status            → activate / deactivate               (spare-parts.edit)
 *          POST   /parts/:id/receive           → stock in from a vendor              (spare-parts.edit)
 *          POST   /parts/:id/adjust            → count correction (reason)           (spare-parts.edit)
 *          POST   /parts/:id/transfer          → store to store                      (spare-parts.edit)
 *          DELETE /parts/:id                   → delete (only without movements)     (spare-parts.delete)
 *          Issuing / returning parts on a work order: WorkOrdersController (work-orders.edit, scope).
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import {
    adjustSchema,
    partFilterSchema,
    partSchema,
    partStatusSchema,
    partUsageFilterSchema,
    receiveSchema,
    transferSchema,
    type AdjustDto,
    type PartDto,
    type PartFilterDto,
    type PartStatusDto,
    type PartUsageFilterDto,
    type ReceiveDto,
    type TransferDto,
} from "./part.schema.js";
import { PartsService } from "./parts.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("parts")
export class PartsController {
    constructor(private readonly parts: PartsService) { }

    @RequirePermission("spare-parts.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(partFilterSchema)) filter: PartFilterDto) {
        return this.parts.findAll(companyCode, filter);
    }

    // Declared before ":id" so these names aren't read as an id
    @RequirePermission("spare-parts.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string) {
        return this.parts.formOptions(companyCode);
    }

    @RequirePermission("spare-parts.view")
    @Get("usage")
    usage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(partUsageFilterSchema)) filter: PartUsageFilterDto) {
        return this.parts.usage(companyCode, user.sub, filter.assetId);
    }

    @RequirePermission("spare-parts.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.parts.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("spare-parts.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(partSchema)) dto: PartDto) {
        return this.parts.create(companyCode, dto);
    }

    @RequirePermission("spare-parts.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(partSchema)) dto: PartDto) {
        return this.parts.update(companyCode, id, dto);
    }

    @RequirePermission("spare-parts.edit")
    @Patch(":id/status")
    setStatus(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(partStatusSchema)) dto: PartStatusDto) {
        return this.parts.setStatus(companyCode, id, dto.status);
    }

    @RequirePermission("spare-parts.edit")
    @HttpCode(200)
    @Post(":id/receive")
    receive(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(receiveSchema)) dto: ReceiveDto,
    ) {
        return this.parts.receive(companyCode, user.sub, id, dto);
    }

    @RequirePermission("spare-parts.edit")
    @HttpCode(200)
    @Post(":id/adjust")
    adjust(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(adjustSchema)) dto: AdjustDto,
    ) {
        return this.parts.adjust(companyCode, user.sub, id, dto);
    }

    @RequirePermission("spare-parts.edit")
    @HttpCode(200)
    @Post(":id/transfer")
    transfer(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(transferSchema)) dto: TransferDto,
    ) {
        return this.parts.transfer(companyCode, user.sub, id, dto);
    }

    @RequirePermission("spare-parts.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.parts.remove(companyCode, id);
    }
}
