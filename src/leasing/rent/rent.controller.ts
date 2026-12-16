/**
 * File: src/leasing/rent/rent.controller.ts
 * Purpose: Rent routes (Step 39, module "leasing"). Scope through the lease (outside → 404).
 *          GET  /rent?view=month|overdue|upcoming&aging=&buildingId=&contractId=&search= → installments + totals (rent.view)
 *          GET  /rent/contracts/:contractId              → schedule, payments, cheques, deposit of one lease     (rent.view)
 *          GET  /rent/contracts/:contractId/statement    → tenant statement (print)                              (rent.view)
 *          GET  /rent/contracts/:contractId/notices      → overdue notices sent to the tenant (Step 41)          (rent.view)
 *          POST /rent/contracts/:contractId/schedule {settledUpTo?} → generate once (ACTIVE, no schedule yet)     (rent.create)
 *          POST /rent/contracts/:contractId/payments     → record a payment (oldest first, or a split)           (rent.create)
 *          POST /rent/payments/:id/apply {allocations?}  → use the tenant credit of a payment                    (rent.edit)
 *          POST /rent/payments/:id/void {reason}         → reverse a wrong payment                               (rent.approve)
 *          POST /rent/installments/:id/waive {reason}    → give up the rest of one installment                   (rent.approve)
 *          GET  /rent/receipts/:id                       → one receipt (rent or deposit, print)                  (rent.view)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { reasonSchema, type ReasonDto } from "../leasing.schema.js";
import { RentNoticesService } from "./notices/rent-notices.service.js";
import { applyCreditSchema, generateScheduleSchema, paymentSchema, rentFilterSchema, type ApplyCreditDto, type GenerateScheduleDto, type PaymentDto, type RentFilterDto } from "./rent.schema.js";
import { RentService } from "./rent.service.js";

@RequireModule("leasing")
@Controller("rent")
export class RentController {
    constructor(
        private readonly rent: RentService,
        private readonly notices: RentNoticesService,
    ) { }

    @RequirePermission("rent.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(rentFilterSchema)) filter: RentFilterDto) {
        return this.rent.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("rent.view")
    @Get("contracts/:contractId")
    ofLease(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("contractId", ParseUUIDPipe) contractId: string) {
        return this.rent.ofLease(companyCode, user.sub, contractId);
    }

    @RequirePermission("rent.view")
    @Get("contracts/:contractId/statement")
    statement(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("contractId", ParseUUIDPipe) contractId: string) {
        return this.rent.statement(companyCode, user.sub, contractId);
    }

    @RequirePermission("rent.view")
    @Get("contracts/:contractId/notices")
    noticesOf(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("contractId", ParseUUIDPipe) contractId: string) {
        return this.notices.ofLease(companyCode, user.sub, contractId);
    }

    @RequirePermission("rent.create")
    @Post("contracts/:contractId/schedule")
    generate(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("contractId", ParseUUIDPipe) contractId: string, @Body(new ZodValidationPipe(generateScheduleSchema)) dto: GenerateScheduleDto) {
        return this.rent.generate(companyCode, user.sub, contractId, dto);
    }

    @RequirePermission("rent.create")
    @Post("contracts/:contractId/payments")
    receive(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("contractId", ParseUUIDPipe) contractId: string, @Body(new ZodValidationPipe(paymentSchema)) dto: PaymentDto) {
        return this.rent.receive(companyCode, user.sub, contractId, dto);
    }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post("payments/:id/apply")
    applyCredit(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(applyCreditSchema)) dto: ApplyCreditDto) {
        return this.rent.applyCredit(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.approve")
    @HttpCode(200)
    @Post("payments/:id/void")
    voidPayment(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.rent.voidPayment(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.approve")
    @HttpCode(200)
    @Post("installments/:id/waive")
    waive(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.rent.waive(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.view")
    @Get("receipts/:id")
    receipt(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.rent.receipt(companyCode, user.sub, id);
    }
}
