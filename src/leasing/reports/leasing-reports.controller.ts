/**
 * File: src/leasing/reports/leasing-reports.controller.ts
 * Purpose: Leasing report routes (Step 38c, module "leasing"). The service also needs leasing.view / leasing.export (403).
 *          GET /leasing-reports/form-options                   → buildings, officers, sources         (reports.view)
 *          GET /leasing-reports/:key?from&to&buildingId&kind&source&officerId → ReportResult       (reports.view)
 *          GET /leasing-reports/:key/export?…                 → .xlsx + EXPORT audit row             (reports.export)
 *          key = occupancy | lease-expiry | pipeline (400 otherwise)
 */
import { Controller, Get, Param, Query, StreamableFile } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { leasingReportFilterSchema, reportKeySchema, type LeasingReportFilterDto, type LeasingReportKey } from "./leasing-reports.schema.js";
import { LeasingReportsService } from "./leasing-reports.service.js";

// .xlsx MIME type
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@RequireModule("leasing")
@Controller("leasing-reports")
export class LeasingReportsController {
    constructor(private readonly reports: LeasingReportsService) { }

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
        @Param("key", new ZodValidationPipe(reportKeySchema)) key: LeasingReportKey,
        @Query(new ZodValidationPipe(leasingReportFilterSchema)) filter: LeasingReportFilterDto,
    ) {
        const file = await this.reports.export(companyCode, user.sub, key, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("reports.view")
    @Get(":key")
    run(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("key", new ZodValidationPipe(reportKeySchema)) key: LeasingReportKey,
        @Query(new ZodValidationPipe(leasingReportFilterSchema)) filter: LeasingReportFilterDto,
    ) {
        return this.reports.run(companyCode, user.sub, key, filter);
    }
}
