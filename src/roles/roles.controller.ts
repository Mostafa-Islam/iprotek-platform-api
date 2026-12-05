/**
 * File: src/roles/roles.controller.ts
 * Purpose: Role routes.
 *          GET    /roles       → list                              (roles.view)
 *          POST   /roles       → create                            (roles.create)
 *          PATCH  /roles/:id   → edit, or enable / disable         (roles.edit)
 *          DELETE /roles/:id   → delete                            (roles.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { createRoleSchema, updateRoleSchema, type CreateRoleDto, type UpdateRoleDto } from "./role.schema.js";
import { RolesService } from "./roles.service.js";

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
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(createRoleSchema)) dto: CreateRoleDto) {
        return this.roles.create(companyCode, dto);
    }

    @RequirePermission("roles.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(updateRoleSchema)) dto: UpdateRoleDto,
    ) {
        return this.roles.update(companyCode, id, dto);
    }

    @RequirePermission("roles.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.roles.remove(companyCode, id);
    }
}