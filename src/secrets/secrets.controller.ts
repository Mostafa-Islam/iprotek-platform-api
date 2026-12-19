/**
 * File: src/secrets/secrets.controller.ts
 * Purpose: Keys of external services (CORE, Step 44). No route ever returns a value.
 *          GET    /secrets/:module        → [{ name, label, status: set | not-set | needs-reentry, updatedAt, updatedByName }]  (settings.view)
 *          PUT    /secrets/:name {value}  → save                                                                             (settings.edit)
 *          DELETE /secrets/:name          → remove                                                                           (settings.edit)
 *          A key of a module the company doesn't have → 403.
 */
import { Body, Controller, Delete, Get, Param, Put } from "@nestjs/common";
import { z } from "zod";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { RequireModule } from "../subscriptions/require-module.decorator.js";
import { secretModule } from "./secret-names.js";
import { SecretsService } from "./secrets.service.js";

const valueSchema = z.object({ value: z.string().trim().min(8, "At least 8 characters").max(2000, "Maximum 2000 characters") });

@Controller("secrets")
@RequireModule((request) => (request.method === "GET" ? String(request.params.module ?? "") : secretModule(String(request.params.name ?? ""))))
export class SecretsController {
    constructor(private readonly secrets: SecretsService) { }

    @RequirePermission("settings.view")
    @Get(":module")
    statuses(@CurrentCompany() companyCode: string, @Param("module") module: string) {
        return this.secrets.statuses(companyCode, module);
    }

    @RequirePermission("settings.edit")
    @Put(":name")
    save(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("name") name: string, @Body(new ZodValidationPipe(valueSchema)) dto: { value: string }) {
        return this.secrets.save(companyCode, user.sub, name, dto.value);
    }

    @RequirePermission("settings.edit")
    @Delete(":name")
    remove(@CurrentCompany() companyCode: string, @Param("name") name: string) {
        return this.secrets.remove(companyCode, name);
    }
}
