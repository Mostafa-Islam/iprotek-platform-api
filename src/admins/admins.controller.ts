/**
 * File: src/admins/admins.controller.ts
 * Purpose: Admin routes.
 *          GET    /admins                           → list                (admins.view)
 *          POST   /admins                           → create (pending)    (admins.create)
 *          PATCH  /admins/:id                       → edit                (admins.edit)
 *          PATCH  /admins/:id/status                → activate/deactivate (admins.edit)
 *          POST   /admins/:id/resend-activation     → new link            (admins.edit)
 *          DELETE /admins/:id                       → delete              (admins.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { z } from "zod";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { adminSchema, type AdminDto } from "./admin.schema.js";
import { AdminsService } from "./admins.service.js";

// Body of PATCH /admins/:id/status
const statusSchema = z.object({ status: z.enum(["ACTIVE", "INACTIVE"]) });
type StatusDto = z.infer<typeof statusSchema>;

@Controller("admins")
export class AdminsController {
    constructor(private readonly admins: AdminsService) { }

    @RequirePermission("admins.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string) {
        return this.admins.findAll(companyCode);
    }

    @RequirePermission("admins.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(adminSchema)) dto: AdminDto) {
        return this.admins.create(companyCode, dto);
    }

    // Edit: same body as create
    @RequirePermission("admins.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(adminSchema)) dto: AdminDto,
    ) {
        return this.admins.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("admins.edit")
    @Patch(":id/status")
    setStatus(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(statusSchema)) dto: StatusDto,
    ) {
        return this.admins.setStatus(companyCode, user.sub, id, dto.status);
    }

    // 200 instead of 201: nothing new is created
    @RequirePermission("admins.edit")
    @Post(":id/resend-activation")
    @HttpCode(200)
    resendActivation(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.admins.resendActivation(companyCode, id);
    }

    @RequirePermission("admins.delete")
    @Delete(":id")
    remove(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
    ) {
        return this.admins.remove(companyCode, user.sub, id);
    }
}