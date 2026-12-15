/**
 * File: src/leasing/owner-billing/owner-invoices.controller.ts
 * Purpose: Owner invoice routes (Step 40, module "leasing"). Scope through the management agreement (outside → 404).
 *          GET   /owner-invoices?view=to-issue|unpaid&status=&partyId=&agreementId=&buildingId=&month=&search= (owner-billing.view)
 *          GET   /owner-invoices/form-options           → owners, buildings, agreements, what is not invoiced yet (owner-billing.view)
 *          GET   /owner-invoices/receipts/:id           → receipt of an owner payment (print)                     (owner-billing.view)
 *          GET   /owner-invoices/:id                    → lines, payments, print data                             (owner-billing.view)
 *          POST  /owner-invoices/generate {month, agreementIds?} → drafts; { created, skipped }                   (owner-billing.create)
 *          PATCH /owner-invoices/:id {extraWorks, notes} → DRAFT only                                             (owner-billing.edit)
 *          POST  /owner-invoices/:id/recalculate        → DRAFT: reads the rent and commissions again             (owner-billing.edit)
 *          POST  /owner-invoices/:id/issue              → frozen (out of date → 409)                              (owner-billing.approve)
 *          POST  /owner-invoices/:id/cancel {reason}    → DRAFT only                                              (owner-billing.edit)
 *          POST  /owner-invoices/:id/void {reason}      → issued, without payments                                (owner-billing.approve)
 *          POST  /owner-invoices/:id/payments           → received from the owner, with a receipt                 (owner-billing.create)
 *          POST  /owner-invoices/payments/:id/void {reason} → reversed                                            (owner-billing.approve)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { reasonSchema, type ReasonDto } from "../leasing.schema.js";
import { generateInvoicesSchema, ownerInvoiceFilterSchema, ownerPaymentSchema, updateInvoiceSchema, type GenerateInvoicesDto, type OwnerInvoiceFilterDto, type OwnerPaymentDto, type UpdateInvoiceDto } from "./owner-billing.schema.js";
import { OwnerInvoicesService } from "./owner-invoices.service.js";

@RequireModule("leasing")
@Controller("owner-invoices")
export class OwnerInvoicesController {
    constructor(private readonly invoices: OwnerInvoicesService) { }

    @RequirePermission("owner-billing.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(ownerInvoiceFilterSchema)) filter: OwnerInvoiceFilterDto) {
        return this.invoices.findAll(companyCode, user.sub, filter);
    }

    // Before ":id" so these names aren't read as an id
    @RequirePermission("owner-billing.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.invoices.formOptions(companyCode, user.sub);
    }

    @RequirePermission("owner-billing.view")
    @Get("receipts/:id")
    receipt(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.invoices.receipt(companyCode, user.sub, id);
    }

    @RequirePermission("owner-billing.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.invoices.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("owner-billing.create")
    @HttpCode(200)
    @Post("generate")
    generate(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(generateInvoicesSchema)) dto: GenerateInvoicesDto) {
        return this.invoices.generate(companyCode, user.sub, dto);
    }

    @RequirePermission("owner-billing.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateInvoiceSchema)) dto: UpdateInvoiceDto) {
        return this.invoices.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("owner-billing.edit")
    @HttpCode(200)
    @Post(":id/recalculate")
    recalculate(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.invoices.recalculate(companyCode, user.sub, id);
    }

    @RequirePermission("owner-billing.approve")
    @HttpCode(200)
    @Post(":id/issue")
    issue(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.invoices.issue(companyCode, user.sub, id);
    }

    @RequirePermission("owner-billing.edit")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.invoices.cancel(companyCode, user.sub, id, dto);
    }

    @RequirePermission("owner-billing.approve")
    @HttpCode(200)
    @Post(":id/void")
    voidInvoice(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.invoices.voidInvoice(companyCode, user.sub, id, dto);
    }

    @RequirePermission("owner-billing.create")
    @Post(":id/payments")
    pay(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(ownerPaymentSchema)) dto: OwnerPaymentDto) {
        return this.invoices.pay(companyCode, user.sub, id, dto);
    }

    @RequirePermission("owner-billing.approve")
    @HttpCode(200)
    @Post("payments/:id/void")
    voidPayment(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.invoices.voidPayment(companyCode, user.sub, id, dto);
    }
}
