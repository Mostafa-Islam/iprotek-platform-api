/**
 * File: src/roles/roles.controller.ts
 * Purpose: Role routes.
 *          GET    /roles       → list                 (roles.view)
 *          POST   /roles       → create               (roles.create)
 *          PATCH  /roles/:id   → enable / disable     (roles.edit)
 *          DELETE /roles/:id   → delete               (roles.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { z } from "zod";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { createRoleSchema, type CreateRoleDto } from "./role.schema.js";
import { RolesService } from "./roles.service.js";

// Body of PATCH /roles/:id (more fields come with "Edit role")
const updateRoleSchema = z.object({ enabled: z.boolean() });
type UpdateRoleDto = z.infer<typeof updateRoleSchema>;

@Controller("roles")
export class RolesController {
    constructor(private readonly roles: RolesService) { }

    @RequirePermission("roles.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string) {
        return this.roles.findAll(companyCode);
    }

    @RequirePermission("roles.create")
    @Post()
    create(
        @CurrentCompany() companyCode: string,
        @Body(new ZodValidationPipe(createRoleSchema)) dto: CreateRoleDto,
    ) {
        return this.roles.create(companyCode, dto);
    }

    @RequirePermission("roles.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(updateRoleSchema)) dto: UpdateRoleDto,
    ) {
        return this.roles.setEnabled(companyCode, id, dto.enabled);
    }

    @RequirePermission("roles.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.roles.remove(companyCode, id);
    }
}