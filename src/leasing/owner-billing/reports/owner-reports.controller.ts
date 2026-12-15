/**
 * File: src/leasing/owner-billing/reports/owner-reports.controller.ts
 * Purpose: Owner billing report routes (Step 40, module "leasing"). The service also needs owner-billing.view / .export (403).
 *          GET /owner-reports/form-options                   → buildings in scope, commission statuses (reports.view)
 *          GET /owner-reports/:key?from&to&buildingId&status → ReportResult                           (reports.view)
 *          GET /owner-reports/:key/export?…                  → .xlsx + EXPORT audit row                (reports.export)
 *          key = owner-statement-summary | management-fee-income | commissions (400 otherwise)
 */
import { Controller, Get, Param, Query, StreamableFile } from "@nestjs/common";
import type { JwtPayload } from "../../../auth/auth.types.js";
import { CurrentUser } from "../../../auth/current-user.decorator.js";
import { RequirePermission } from "../../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../../common/zod-validation.pipe.js";
import { RequireModule } from "../../../subscriptions/require-module.decorator.js";
import { ownerReportFilterSchema, ownerReportKeySchema, type OwnerReportFilterDto, type OwnerReportKey } from "./owner-reports.schema.js";
import { OwnerReportsService } from "./owner-reports.service.js";

// .xlsx MIME type
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@RequireModule("leasing")
@Controller("owner-reports")
export class OwnerReportsController {
    constructor(private readonly reports: OwnerReportsService) { }

    // Before ":key" so "form-options" isn't read as a key
    @RequirePermission("reports.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.reports.formOptions(companyCode, user.sub);
    }

    @RequirePermission("reports.export")
    @Get(":key/export")
    async export(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("key", new ZodValidationPipe(ownerReportKeySchema)) key: OwnerReportKey,
        @Query(new ZodValidationPipe(ownerReportFilterSchema)) filter: OwnerReportFilterDto,
    ) {
        const file = await this.reports.export(companyCode, user.sub, key, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("reports.view")
    @Get(":key")
    run(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("key", new ZodValidationPipe(ownerReportKeySchema)) key: OwnerReportKey,
        @Query(new ZodValidationPipe(ownerReportFilterSchema)) filter: OwnerReportFilterDto,
    ) {
        return this.reports.run(companyCode, user.sub, key, filter);
    }
}
