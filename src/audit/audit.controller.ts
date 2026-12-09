/**
 * File: src/audit/audit.controller.ts
 * Purpose: Audit log routes (CORE, company portal). Only the logged-in company's rows.
 *          GET /audit-logs                     → filtered, paged list
 *                                                (?from&to&actorType&actorId&entityType&action&q&page&pageSize) (audit-log.view)
 *          GET /audit-logs/filters             → actors + entity types for the filter bar                (audit-log.view)
 *          GET /audit-logs/entity/:type/:id    → history of one record (asset, work order…)              (audit-log.view)
 *          GET /audit-logs/export              → .xlsx of the filtered rows; logs an EXPORT row          (audit-log.export)
 */
import { Controller, Get, Param, ParseUUIDPipe, Query, StreamableFile } from "@nestjs/common";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { AuditLogsService } from "./audit-logs.service.js";
import { auditEntityTypeSchema, auditFilterSchema, type AuditFilterDto } from "./audit.schema.js";

// .xlsx MIME type
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@Controller("audit-logs")
export class AuditController {
    constructor(private readonly logs: AuditLogsService) { }

    @RequirePermission("audit-log.view")
    @Get()
    list(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(auditFilterSchema)) filter: AuditFilterDto) {
        return this.logs.list(companyCode, filter);
    }

    @RequirePermission("audit-log.view")
    @Get("filters")
    filters(@CurrentCompany() companyCode: string) {
        return this.logs.filterOptions(companyCode);
    }

    @RequirePermission("audit-log.export")
    @Get("export")
    async export(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(auditFilterSchema)) filter: AuditFilterDto) {
        const file = await this.logs.export(companyCode, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("audit-log.view")
    @Get("entity/:type/:id")
    entity(
        @CurrentCompany() companyCode: string,
        @Param("type", new ZodValidationPipe(auditEntityTypeSchema)) type: string,
        @Param("id", ParseUUIDPipe) id: string,
    ) {
        return this.logs.entityHistory(companyCode, type, id);
    }
}
