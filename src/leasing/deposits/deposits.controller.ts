/**
 * File: src/leasing/deposits/deposits.controller.ts
 * Purpose: Booking and security deposit routes (Step 39, module "leasing"). Scope through the lease / offer (outside → 404).
 *          GET  /lease-deposits?view=held|to-refund&kind=&buildingId=&search=                    (rent.view)
 *          GET  /lease-deposits/offers/:offerId             → the booking deposit of an offer     (rent.view)
 *          POST /lease-deposits/offers/:offerId             → receive a booking deposit (ACCEPTED) (rent.create)
 *          POST /lease-deposits/contracts/:contractId       → receive a security deposit / top-up (rent.create)
 *          POST /lease-deposits/:id/entries/:entryId/void {reason} → reverse a wrong receipt     (rent.approve)
 *          POST /lease-deposits/:id/refund {refundedOn, method, reference, reason} → booking deposit back (rent.approve)
 *          POST /lease-deposits/:id/forfeit {reason}        → booking deposit kept                (rent.approve)
 *          POST /lease-deposits/:id/settlement {deductions[], notes} → ask for the refund         (rent.edit)
 *          POST /lease-deposits/settlements/:id/approve {note?} · /reject {reason}                (rent.approve)
 *          POST /lease-deposits/settlements/:id/pay-out {refundedOn, method?, reference} → done   (rent.edit)
 *          POST /lease-deposits/claims/:id/dismiss {reason} → a proposed deduction is not used     (rent.edit)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { reasonSchema, type ReasonDto } from "../leasing.schema.js";
import {
    approveSettlementSchema,
    depositFilterSchema,
    payOutSchema,
    receiveDepositSchema,
    refundBookingSchema,
    settlementSchema,
    type ApproveSettlementDto,
    type DepositFilterDto,
    type PayOutDto,
    type ReceiveDepositDto,
    type RefundBookingDto,
    type SettlementDto,
} from "./deposit.schema.js";
import { DepositClaimsService } from "./deposit-claims.service.js";
import { DepositsService } from "./deposits.service.js";

@RequireModule("leasing")
@Controller("lease-deposits")
export class DepositsController {
    constructor(
        private readonly deposits: DepositsService,
        private readonly claims: DepositClaimsService,
    ) { }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post("claims/:id/dismiss")
    dismissClaim(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.claims.dismiss(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(depositFilterSchema)) filter: DepositFilterDto) {
        return this.deposits.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("rent.view")
    @Get("offers/:offerId")
    ofOffer(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("offerId", ParseUUIDPipe) offerId: string) {
        return this.deposits.ofOffer(companyCode, user.sub, offerId);
    }

    @RequirePermission("rent.create")
    @Post("offers/:offerId")
    receiveForOffer(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("offerId", ParseUUIDPipe) offerId: string, @Body(new ZodValidationPipe(receiveDepositSchema)) dto: ReceiveDepositDto) {
        return this.deposits.receiveForOffer(companyCode, user.sub, offerId, dto);
    }

    @RequirePermission("rent.create")
    @Post("contracts/:contractId")
    receiveForLease(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("contractId", ParseUUIDPipe) contractId: string, @Body(new ZodValidationPipe(receiveDepositSchema)) dto: ReceiveDepositDto) {
        return this.deposits.receiveForLease(companyCode, user.sub, contractId, dto);
    }

    // ---------- Settlements (before ":id/…") ----------

    @RequirePermission("rent.approve")
    @HttpCode(200)
    @Post("settlements/:id/approve")
    approve(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(approveSettlementSchema)) dto: ApproveSettlementDto) {
        return this.deposits.approveSettlement(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.approve")
    @HttpCode(200)
    @Post("settlements/:id/reject")
    reject(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.deposits.rejectSettlement(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post("settlements/:id/pay-out")
    payOut(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(payOutSchema)) dto: PayOutDto) {
        return this.deposits.payOut(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.edit")
    @Post(":id/settlement")
    requestSettlement(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(settlementSchema)) dto: SettlementDto) {
        return this.deposits.requestSettlement(companyCode, user.sub, id, dto);
    }

    // ---------- Booking deposits, wrong receipts ----------

    @RequirePermission("rent.approve")
    @HttpCode(200)
    @Post(":id/refund")
    refundBooking(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(refundBookingSchema)) dto: RefundBookingDto) {
        return this.deposits.refundBooking(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.approve")
    @HttpCode(200)
    @Post(":id/forfeit")
    forfeitBooking(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.deposits.forfeitBooking(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.approve")
    @HttpCode(200)
    @Post(":id/entries/:entryId/void")
    voidEntry(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("entryId", ParseUUIDPipe) entryId: string,
        @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto,
    ) {
        return this.deposits.voidEntry(companyCode, user.sub, id, entryId, dto);
    }
}
