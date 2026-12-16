/**
 * File: src/leasing/monthly-reports/monthly-reports.controller.ts
 * Purpose: Monthly owner report routes (Step 41, module "leasing"). Scope through the management agreement (outside → 404).
 *          GET  /owner-monthly-reports?month=YYYY-MM                          → agreements of the month + state, last email (owner-billing.view)
 *          GET  /owner-monthly-reports/:agreementId/:month/pdf?download=1     → the PDF + a DOWNLOAD audit row              (owner-billing.view)
 *          POST /owner-monthly-reports/:agreementId/:month/send               → make it and email it to the owner, once     (owner-billing.edit)
 *          POST /owner-monthly-reports/:agreementId/:month/resend             → the same PDF again                          (owner-billing.edit)
 */
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { monthlyReportFilterSchema, monthSchema, type MonthlyReportFilterDto } from "./monthly-reports.schema.js";
import { MonthlyReportsService } from "./monthly-reports.service.js";

@RequireModule("leasing")
@Controller("owner-monthly-reports")
export class MonthlyReportsController {
    constructor(private readonly reports: MonthlyReportsService) { }

    @RequirePermission("owner-billing.view")
    @Get()
    list(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(monthlyReportFilterSchema)) filter: MonthlyReportFilterDto) {
        return this.reports.list(companyCode, user.sub, filter.month);
    }

    @RequirePermission("owner-billing.view")
    @Get(":agreementId/:month/pdf")
    async pdf(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("agreementId", ParseUUIDPipe) agreementId: string,
        @Param("month", new ZodValidationPipe(monthSchema)) month: string,
        @Query("download") download?: string,
    ) {
        return streamStoredFile(await this.reports.pdf(companyCode, user.sub, agreementId, month, download === "1"));
    }

    @RequirePermission("owner-billing.edit")
    @HttpCode(200)
    @Post(":agreementId/:month/send")
    send(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("agreementId", ParseUUIDPipe) agreementId: string, @Param("month", new ZodValidationPipe(monthSchema)) month: string) {
        return this.reports.send(companyCode, user.sub, agreementId, month);
    }

    @RequirePermission("owner-billing.edit")
    @HttpCode(200)
    @Post(":agreementId/:month/resend")
    resend(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("agreementId", ParseUUIDPipe) agreementId: string, @Param("month", new ZodValidationPipe(monthSchema)) month: string) {
        return this.reports.resend(companyCode, user.sub, agreementId, month);
    }
}
