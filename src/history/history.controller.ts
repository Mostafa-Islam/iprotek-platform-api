/**
 * File: src/history/history.controller.ts
 * Purpose: Unit / building history routes (CORE, Step 31) — same prefixes as the units / buildings routes.
 *          GET /units/:id/history?from&to&types&status             → events + summary   (units.view)
 *          GET /units/:id/history/export?…                         → .xlsx              (units.view + reports.export)
 *          GET /buildings/:id/history?from&to&types&status         → events + summary   (buildings.view)
 *          GET /buildings/:id/history/export?…                     → .xlsx              (buildings.view + reports.export)
 *          Each source inside checks its own permission and data scope (residents.view, audit-log.view,
 *          work-orders.view…); module sources run only when the company has the module.
 */
import { Controller, Get, Param, ParseUUIDPipe, Query, StreamableFile } from "@nestjs/common";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { historyFilterSchema, type HistoryFilterDto } from "./history.schema.js";
import { HistoryService } from "./history.service.js";

// .xlsx MIME type
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@Controller()
export class HistoryController {
    constructor(private readonly history: HistoryService) { }

    @RequirePermission("units.view")
    @Get("units/:id/history")
    unit(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Query(new ZodValidationPipe(historyFilterSchema)) filter: HistoryFilterDto,
    ) {
        return this.history.unit(companyCode, user.sub, id, filter);
    }

    @RequirePermission("units.view")
    @Get("units/:id/history/export")
    async unitExport(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Query(new ZodValidationPipe(historyFilterSchema)) filter: HistoryFilterDto,
    ) {
        const file = await this.history.export(companyCode, user.sub, "unit", id, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("buildings.view")
    @Get("buildings/:id/history")
    building(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Query(new ZodValidationPipe(historyFilterSchema)) filter: HistoryFilterDto,
    ) {
        return this.history.building(companyCode, user.sub, id, filter);
    }

    @RequirePermission("buildings.view")
    @Get("buildings/:id/history/export")
    async buildingExport(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Query(new ZodValidationPipe(historyFilterSchema)) filter: HistoryFilterDto,
    ) {
        const file = await this.history.export(companyCode, user.sub, "building", id, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }
}
