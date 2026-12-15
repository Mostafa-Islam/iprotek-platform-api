/**
 * File: src/leasing/owner-billing/owner-statements.controller.ts
 * Purpose: Owner statement and remittance routes (Step 40, module "leasing"). One statement = one agreement + period = its live
 *          invoice (":invoiceId"). Scope through the management agreement (outside → 404).
 *          GET  /owner-statements?partyId=&agreementId=&buildingId=&month=&status=&search= → rows with the net   (owner-billing.view)
 *          GET  /owner-statements/:invoiceId                              → the statement (page + print)         (owner-billing.view)
 *          POST /owner-statements/:invoiceId/remittance                   → the rent was paid to the owner       (owner-billing.create)
 *          POST /owner-statements/remittances/:id/void {reason}           → reversed, with its deduction         (owner-billing.approve)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { reasonSchema, type ReasonDto } from "../leasing.schema.js";
import { ownerInvoiceFilterSchema, remittanceSchema, type OwnerInvoiceFilterDto, type RemittanceDto } from "./owner-billing.schema.js";
import { OwnerStatementsService } from "./owner-statements.service.js";

@RequireModule("leasing")
@Controller("owner-statements")
export class OwnerStatementsController {
    constructor(private readonly statements: OwnerStatementsService) { }

    @RequirePermission("owner-billing.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(ownerInvoiceFilterSchema)) filter: OwnerInvoiceFilterDto) {
        return this.statements.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("owner-billing.view")
    @Get(":invoiceId")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("invoiceId", ParseUUIDPipe) invoiceId: string) {
        return this.statements.findOne(companyCode, user.sub, invoiceId);
    }

    @RequirePermission("owner-billing.create")
    @Post(":invoiceId/remittance")
    remit(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("invoiceId", ParseUUIDPipe) invoiceId: string, @Body(new ZodValidationPipe(remittanceSchema)) dto: RemittanceDto) {
        return this.statements.remit(companyCode, user.sub, invoiceId, dto);
    }

    @RequirePermission("owner-billing.approve")
    @HttpCode(200)
    @Post("remittances/:id/void")
    voidRemittance(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.statements.voidRemittance(companyCode, user.sub, id, dto);
    }
}
