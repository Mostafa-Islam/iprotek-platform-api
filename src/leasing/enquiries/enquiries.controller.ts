/**
 * File: src/leasing/enquiries/enquiries.controller.ts
 * Purpose: Leasing enquiry routes (Step 38, module "leasing"). Scope: assigned = my buildings, own = assigned to / created by me.
 *          GET    /lease-enquiries?status=A,B&buildingId=&source=&assignedToId=&search= → list (pipeline)  (leasing.view)
 *          GET    /lease-enquiries/:id                         → detail + viewings, offers, timeline    (leasing.view)
 *          POST   /lease-enquiries                             → create                                 (leasing.create)
 *          PATCH  /lease-enquiries/:id                         → edit (open only)                       (leasing.edit)
 *          POST   /lease-enquiries/:id/status {status, reason} → VIEWING / LOST (reason)                (leasing.edit)
 *          POST   /lease-enquiries/:id/viewings                → add a viewing                          (leasing.edit)
 *          PATCH  /lease-enquiries/:id/viewings/:viewingId     → outcome / notes / time                 (leasing.edit)
 *          DELETE /lease-enquiries/:id                         → delete (no offers)                     (leasing.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { EnquiriesService } from "./enquiries.service.js";
import {
    enquiryFilterSchema,
    enquirySchema,
    enquiryStatusSchema,
    viewingSchema,
    type EnquiryDto,
    type EnquiryFilterDto,
    type EnquiryStatusDto,
    type ViewingDto,
} from "./enquiry.schema.js";

@RequireModule("leasing")
@Controller("lease-enquiries")
export class EnquiriesController {
    constructor(private readonly enquiries: EnquiriesService) { }

    @RequirePermission("leasing.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(enquiryFilterSchema)) filter: EnquiryFilterDto) {
        return this.enquiries.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("leasing.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.enquiries.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("leasing.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(enquirySchema)) dto: EnquiryDto) {
        return this.enquiries.create(companyCode, user.sub, dto);
    }

    @RequirePermission("leasing.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(enquirySchema)) dto: EnquiryDto) {
        return this.enquiries.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.edit")
    @HttpCode(200)
    @Post(":id/status")
    setStatus(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(enquiryStatusSchema)) dto: EnquiryStatusDto) {
        return this.enquiries.setStatus(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.edit")
    @Post(":id/viewings")
    addViewing(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(viewingSchema)) dto: ViewingDto) {
        return this.enquiries.addViewing(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.edit")
    @Patch(":id/viewings/:viewingId")
    updateViewing(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("viewingId", ParseUUIDPipe) viewingId: string,
        @Body(new ZodValidationPipe(viewingSchema)) dto: ViewingDto,
    ) {
        return this.enquiries.updateViewing(companyCode, user.sub, id, viewingId, dto);
    }

    @RequirePermission("leasing.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.enquiries.remove(companyCode, user.sub, id);
    }
}
