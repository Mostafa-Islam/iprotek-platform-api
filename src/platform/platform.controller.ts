/**
 * File: src/platform/platform.controller.ts
 * Purpose: iProtek Super Admin portal routes (platform token only — company and support tokens → 403).
 *          GET    /platform/overview                                        → stats + latest companies  (platform.companies.view)
 *          GET    /platform/companies?search=&status=&module=               → list                      (platform.companies.view)
 *          POST   /platform/companies                                       → create + first admin link (platform.companies.create)
 *          GET    /platform/companies/:id                                   → detail                    (platform.companies.view)
 *          PATCH  /platform/companies/:id                                   → edit profile              (platform.companies.edit)
 *          PATCH  /platform/companies/:id/status                            → suspend / activate        (platform.companies.suspend)
 *          PUT    /platform/companies/:id/modules/:module                   → subscription of a module  (platform.companies.modules)
 *          PUT    /platform/companies/:id/assistant-key {allowed}           → may use iProtek's AI key  (platform.companies.modules)
 *          POST   /platform/companies/:id/admins/:userId/activation-link    → new link (pending admin)  (platform.companies.edit)
 *          POST   /platform/companies/:id/support-sessions                  → "Enter company"           (platform.companies.enter)
 *          GET    /platform/companies/:id/support-log                       → support visits + requests (platform.companies.view)
 *          POST   /platform/companies/:id/test-email {to}                    → test email           (platform.email.test, Owner only)
 *          POST   /platform/support-sessions/:id/end                        → "Exit" (own visit)        (platform.companies.enter)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from "@nestjs/common";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { PlatformRoute, RequirePlatformPermission } from "../auth/portal.decorators.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { CompaniesService } from "./companies.service.js";
import {
    assistantKeySchema,
    companyFilterSchema,
    companyStatusSchema,
    createCompanySchema,
    enterCompanySchema,
    moduleSchema,
    testEmailSchema,
    updateCompanySchema,
    type CompanyFilterDto,
    type CompanyStatusDto,
    type CreateCompanyDto,
    type EnterCompanyDto,
    type ModuleDto,
    type TestEmailDto,
    type UpdateCompanyDto,
} from "./platform.schema.js";
import { PlatformEmailService } from "./platform-email.service.js";
import { SupportService } from "./support.service.js";

@PlatformRoute()
@Controller("platform")
export class PlatformController {
    constructor(
        private readonly companies: CompaniesService,
        private readonly support: SupportService,
        private readonly emails: PlatformEmailService,
    ) { }

    @RequirePlatformPermission("platform.companies.view")
    @Get("overview")
    overview() {
        return this.companies.overview();
    }

    @RequirePlatformPermission("platform.companies.view")
    @Get("companies")
    findAll(@Query(new ZodValidationPipe(companyFilterSchema)) filter: CompanyFilterDto) {
        return this.companies.findAll(filter);
    }

    @RequirePlatformPermission("platform.companies.create")
    @Post("companies")
    create(@CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(createCompanySchema)) dto: CreateCompanyDto) {
        return this.companies.create(user.sub, dto);
    }

    @RequirePlatformPermission("platform.companies.view")
    @Get("companies/:id")
    findOne(@Param("id", ParseUUIDPipe) id: string) {
        return this.companies.findOne(id);
    }

    @RequirePlatformPermission("platform.companies.edit")
    @Patch("companies/:id")
    update(@Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateCompanySchema)) dto: UpdateCompanyDto) {
        return this.companies.update(id, dto);
    }

    @RequirePlatformPermission("platform.companies.suspend")
    @Patch("companies/:id/status")
    setStatus(@Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(companyStatusSchema)) dto: CompanyStatusDto) {
        return this.companies.setStatus(id, dto);
    }

    @RequirePlatformPermission("platform.companies.modules")
    @Put("companies/:id/modules/:module")
    setModule(
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("module") module: string,
        @Body(new ZodValidationPipe(moduleSchema)) dto: ModuleDto,
    ) {
        return this.companies.setModule(user.sub, id, module, dto);
    }

    @RequirePlatformPermission("platform.companies.modules")
    @Put("companies/:id/assistant-key")
    setAssistantKey(@CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(assistantKeySchema)) dto: { allowed: boolean }) {
        return this.companies.setAssistantKey(user.sub, id, dto.allowed);
    }

    @RequirePlatformPermission("platform.companies.edit")
    @Post("companies/:id/admins/:userId/activation-link")
    @HttpCode(200)
    newAdminLink(@Param("id", ParseUUIDPipe) id: string, @Param("userId", ParseUUIDPipe) userId: string) {
        return this.companies.newAdminLink(id, userId);
    }

    @RequirePlatformPermission("platform.companies.enter")
    @Post("companies/:id/support-sessions")
    enter(@CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(enterCompanySchema)) dto: EnterCompanyDto) {
        return this.support.enter(user.sub, id, dto);
    }

    @RequirePlatformPermission("platform.companies.view")
    @Get("companies/:id/support-log")
    supportLog(@Param("id", ParseUUIDPipe) id: string) {
        return this.support.log(id);
    }

    @RequirePlatformPermission("platform.email.test")
    @Post("companies/:id/test-email")
    @HttpCode(200)
    testEmail(@CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(testEmailSchema)) dto: TestEmailDto) {
        return this.emails.sendTest(user.sub, id, dto);
    }

    @RequirePlatformPermission("platform.companies.enter")
    @Post("support-sessions/:id/end")
    @HttpCode(200)
    end(@CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.support.end(user.sub, id);
    }
}
