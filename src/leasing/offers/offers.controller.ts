/**
 * File: src/leasing/offers/offers.controller.ts
 * Purpose: Lease offer routes (Step 38, module "leasing"). Scope: assigned = my buildings, own = mine / my enquiries'.
 *          GET    /lease-offers?view=to-approve|open|expired&status=&buildingId=&unitId=&enquiryId=&search= (leasing.view)
 *          GET    /lease-offers/:id                    → detail + timeline                          (leasing.view)
 *          POST   /lease-offers                        → draft an offer                             (leasing.create)
 *          PATCH  /lease-offers/:id                    → edit a draft                               (leasing.edit)
 *          POST   /lease-offers/:id/submit             → for approval / approved (settings)         (leasing.edit)
 *          POST   /lease-offers/:id/approve {note}     → approve (four-eyes)                        (leasing.approve)
 *          POST   /lease-offers/:id/reject {reason}    → reject (reason ≥ 10)                       (leasing.approve)
 *          POST   /lease-offers/:id/accept             → the prospect accepted (by "valid until")   (leasing.edit)
 *          POST   /lease-offers/:id/withdraw {reason}  → withdraw                                   (leasing.edit)
 *          POST   /lease-offers/:id/expire             → mark expired (after "valid until")         (leasing.approve)
 *          DELETE /lease-offers/:id                    → delete a draft / closed offer              (leasing.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { reasonSchema, type ReasonDto } from "../leasing.schema.js";
import { approveOfferSchema, offerFilterSchema, offerSchema, type ApproveOfferDto, type OfferDto, type OfferFilterDto } from "./offer.schema.js";
import { OffersService } from "./offers.service.js";

@RequireModule("leasing")
@Controller("lease-offers")
export class OffersController {
    constructor(private readonly offers: OffersService) { }

    @RequirePermission("leasing.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(offerFilterSchema)) filter: OfferFilterDto) {
        return this.offers.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("leasing.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.offers.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("leasing.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(offerSchema)) dto: OfferDto) {
        return this.offers.create(companyCode, user.sub, dto);
    }

    @RequirePermission("leasing.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(offerSchema)) dto: OfferDto) {
        return this.offers.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.edit")
    @HttpCode(200)
    @Post(":id/submit")
    submit(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.offers.submit(companyCode, user.sub, id);
    }

    @RequirePermission("leasing.approve")
    @HttpCode(200)
    @Post(":id/approve")
    approve(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(approveOfferSchema)) dto: ApproveOfferDto) {
        return this.offers.approve(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.approve")
    @HttpCode(200)
    @Post(":id/reject")
    reject(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.offers.reject(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.edit")
    @HttpCode(200)
    @Post(":id/accept")
    accept(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.offers.accept(companyCode, user.sub, id);
    }

    @RequirePermission("leasing.edit")
    @HttpCode(200)
    @Post(":id/withdraw")
    withdraw(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.offers.withdraw(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.approve")
    @HttpCode(200)
    @Post(":id/expire")
    expire(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.offers.expire(companyCode, user.sub, id);
    }

    @RequirePermission("leasing.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.offers.remove(companyCode, user.sub, id);
    }
}
