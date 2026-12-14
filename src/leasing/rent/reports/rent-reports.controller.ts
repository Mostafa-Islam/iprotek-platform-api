/**
 * File: src/leasing/rent/reports/rent-reports.controller.ts
 * Purpose: Rent report routes (Step 39, module "leasing"). The service also needs rent.view / rent.export (403).
 *          GET /rent-reports/form-options                         → buildings in scope            (reports.view)
 *          GET /rent-reports/:key?from&to&buildingId&status       → ReportResult                  (reports.view)
 *          GET /rent-reports/:key/export?…                        → .xlsx + EXPORT audit row      (reports.export)
 *          key = rent-collection | arrears-aging | cheque-register | deposits-held (400 otherwise)
 */
import { Controller, Get, Param, Query, StreamableFile } from "@nestjs/common";
import type { JwtPayload } from "../../../auth/auth.types.js";
import { CurrentUser } from "../../../auth/current-user.decorator.js";
import { RequirePermission } from "../../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../../common/zod-validation.pipe.js";
import { RequireModule } from "../../../subscriptions/require-module.decorator.js";
import { rentReportFilterSchema, rentReportKeySchema, type RentReportFilterDto, type RentReportKey } from "./rent-reports.schema.js";
import { RentReportsService } from "./rent-reports.service.js";

// .xlsx MIME type
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@RequireModule("leasing")
@Controller("rent-reports")
export class RentReportsController {
    constructor(private readonly reports: RentReportsService) { }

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
        @Param("key", new ZodValidationPipe(rentReportKeySchema)) key: RentReportKey,
        @Query(new ZodValidationPipe(rentReportFilterSchema)) filter: RentReportFilterDto,
    ) {
        const file = await this.reports.export(companyCode, user.sub, key, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("reports.view")
    @Get(":key")
    run(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("key", new ZodValidationPipe(rentReportKeySchema)) key: RentReportKey,
        @Query(new ZodValidationPipe(rentReportFilterSchema)) filter: RentReportFilterDto,
    ) {
        return this.reports.run(companyCode, user.sub, key, filter);
    }
}
