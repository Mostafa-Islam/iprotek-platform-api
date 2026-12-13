/**
 * File: src/facilities/reports/facility-reports.controller.ts
 * Purpose: Facility Usage report routes (Step 37, module "facilities") — their own prefix: the Maintenance reports own
 *          "/reports/:key". Numbers computed in the API inside the booking scope; the service also needs facilities.view /
 *          facilities.export (403).
 *          GET /facility-reports/form-options     → buildings + facilities for the filter bar                (reports.view)
 *          GET /facility-reports/usage            → the report (?from&to&buildingId&facilityId&status)       (reports.view)
 *          GET /facility-reports/usage/export     → the same report as .xlsx; logs an EXPORT audit row        (reports.export)
 */
import { Controller, Get, Query, StreamableFile } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { usageFilterSchema, type UsageFilterDto } from "./facility-reports.schema.js";
import { FacilityReportsService } from "./facility-reports.service.js";

// .xlsx MIME type
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// Module "facilities": 403 when the company's subscription doesn't include it
@RequireModule("facilities")
@Controller("facility-reports")
export class FacilityReportsController {
    constructor(private readonly reports: FacilityReportsService) { }

    @RequirePermission("reports.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.reports.formOptions(companyCode, user.sub);
    }

    @RequirePermission("reports.export")
    @Get("usage/export")
    async export(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(usageFilterSchema)) filter: UsageFilterDto) {
        const file = await this.reports.export(companyCode, user.sub, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("reports.view")
    @Get("usage")
    run(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(usageFilterSchema)) filter: UsageFilterDto) {
        return this.reports.run(companyCode, user.sub, filter);
    }
}
