/**
 * File: src/email/email.controller.ts
 * Purpose: Email log routes (CORE, company portal, Step 41). Personal data (addresses) → own permissions, never the Auditor.
 *          The data scope applies (email.service.ts emailScope); outside → 404.
 *          GET  /email-log?status=&type=&from=&to=&q=&page=&pageSize=  → filtered, paged list      (email-log.view)
 *          POST /email-log/:id/resend                                  → send it again              (email-log.edit)
 */
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { emailFilterSchema, type EmailFilterDto } from "./email.schema.js";
import { EmailService } from "./email.service.js";

@Controller("email-log")
export class EmailController {
    constructor(private readonly emails: EmailService) { }

    @RequirePermission("email-log.view")
    @Get()
    list(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(emailFilterSchema)) filter: EmailFilterDto) {
        return this.emails.list(companyCode, user.sub, filter);
    }

    @RequirePermission("email-log.edit")
    @HttpCode(200)
    @Post(":id/resend")
    resend(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.emails.resend(companyCode, user.sub, id);
    }
}
