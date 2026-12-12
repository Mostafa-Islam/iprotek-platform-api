/**
 * File: src/residents/residents.controller.ts
 * Purpose: Resident routes.
 *          GET    /residents?buildingId=&unitId=&status=&documents=expiring|expired
 *                                                 → list (filters optional; each row has a documents summary
 *                                                   only with resident-documents.view — the filter needs it too, 403)
 *                                                                                  (residents.view)
 *          GET    /residents/:id                  → one resident + all their stays (residents.view)
 *          Documents: see documents/resident-documents.controller.ts (/residents/:id/documents)
 *          POST   /residents                      → add                            (residents.create)
 *          PATCH  /residents/:id                  → edit (type can't change)       (residents.edit)
 *          PATCH  /residents/:id/status           → activate / deactivate (+ moveOutDate) (residents.edit)
 *          DELETE /residents/:id                  → delete                         (residents.delete)
 *          POST   /residents/:id/portal-access         → give a login {roleId}     (admins.create)
 *          POST   /residents/:id/portal-access/resend  → new activation link       (admins.edit)
 *          DELETE /residents/:id/portal-access         → login becomes inactive    (admins.edit)
 *          (A login is an admin account → the admins permissions apply.)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import {
    portalAccessSchema,
    residentSchema,
    residentStatusSchema,
    type PortalAccessDto,
    type ResidentDto,
    type ResidentStatusDto,
    residentStatusFilterSchema,
    type ResidentStatusFilter,
} from "./resident.schema.js";
import { documentAlertFilterSchema, type DocumentAlertFilter } from "./documents/resident-document.schema.js";
import { ResidentsService } from "./residents.service.js";

@Controller("residents")
export class ResidentsController {
    constructor(private readonly residents: ResidentsService) { }

    // List; filters optional (ids must be UUIDs; status ACTIVE / INACTIVE / PENDING, anything else → 400)
    @RequirePermission("residents.view")
    @Get()
    findAll(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Query("buildingId", new ParseUUIDPipe({ optional: true })) buildingId?: string,
        @Query("unitId", new ParseUUIDPipe({ optional: true })) unitId?: string,
        @Query("status", new ZodValidationPipe(residentStatusFilterSchema)) status?: ResidentStatusFilter,
        @Query("documents", new ZodValidationPipe(documentAlertFilterSchema)) documents?: DocumentAlertFilter,
    ) {
        return this.residents.findAll(companyCode, user.sub, { buildingId, unitId, status, documents });
    }

    @RequirePermission("residents.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.residents.findOne(companyCode, id);
    }

    // Add a resident to a unit (unit becomes occupied)
    @RequirePermission("residents.create")
    @Post()
    create(
        @CurrentCompany() companyCode: string,
        @Body(new ZodValidationPipe(residentSchema)) dto: ResidentDto,
    ) {
        return this.residents.create(companyCode, dto);
    }

    // Edit details or move to another unit (type can't change)
    @RequirePermission("residents.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(residentSchema)) dto: ResidentDto,
    ) {
        return this.residents.update(companyCode, id, dto);
    }

    // Activate / deactivate (moved out)
    @RequirePermission("residents.edit")
    @Patch(":id/status")
    setStatus(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(residentStatusSchema)) dto: ResidentStatusDto,
    ) {
        return this.residents.setStatus(companyCode, id, dto.status, dto.moveOutDate);
    }

    // Delete (409 for an Owner / Master Tenant who still has members)
    @RequirePermission("residents.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.residents.remove(companyCode, id);
    }

    // ---------- Portal access (a login = an admin account) ----------

    @RequirePermission("admins.create")
    @Post(":id/portal-access")
    grantPortalAccess(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(portalAccessSchema)) dto: PortalAccessDto,
    ) {
        return this.residents.grantPortalAccess(companyCode, id, dto.roleId);
    }

    @RequirePermission("admins.edit")
    @HttpCode(200)
    @Post(":id/portal-access/resend")
    resendPortalLink(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.residents.resendPortalLink(companyCode, id);
    }

    @RequirePermission("admins.edit")
    @Delete(":id/portal-access")
    removePortalAccess(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.residents.removePortalAccess(companyCode, user.sub, id);
    }
}
