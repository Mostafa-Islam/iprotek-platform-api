/**
 * File: src/maintenance/reports/reports.controller.ts
 * Purpose: Report routes (Maintenance module). Numbers are computed here in the API, inside the user's data scope.
 *          GET /reports/form-options          → buildings / categories / technicians / contractors for the filter bar (reports.view)
 *          GET /reports/:key                  → one report (?from&to&buildingId&categoryId&status&staffId&vendorId&period)
 *                                               key = work-orders | technicians | ppm | assets | parts | work-requests | defects
 *                                                                                                       (reports.view)
 *          GET /reports/:key/export           → the same report as .xlsx; logs an EXPORT audit row       (reports.export)
 */
import { Controller, Get, Param, Query, StreamableFile } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { reportFilterSchema, reportKeySchema, type ReportFilterDto, type ReportKey } from "./reports.schema.js";
import { ReportsService } from "./reports.service.js";

// .xlsx MIME type
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@RequireModule("maintenance")
@Controller("reports")
export class ReportsController {
    constructor(private readonly reports: ReportsService) { }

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
        @Param("key", new ZodValidationPipe(reportKeySchema)) key: ReportKey,
        @Query(new ZodValidationPipe(reportFilterSchema)) filter: ReportFilterDto,
    ) {
        const file = await this.reports.export(companyCode, user.sub, key, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("reports.view")
    @Get(":key")
    run(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("key", new ZodValidationPipe(reportKeySchema)) key: ReportKey,
        @Query(new ZodValidationPipe(reportFilterSchema)) filter: ReportFilterDto,
    ) {
        return this.reports.run(companyCode, user.sub, key, filter);
    }
}
