/**
 * File: src/communication/audience/audience.controller.ts
 * Purpose: The audience picker shared by the three forms (Step 42, module "communication"). No single permission fits (like the bulk
 *          import): the user needs the create or edit permission of ANY of the three — checked here.
 *          GET  /communication/form-options     → buildings, levels, units, common areas in my scope
 *          POST /communication/audience-preview → { residents, withoutEmail }
 */
import { Body, Controller, ForbiddenException, Get, HttpCode, Post } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { actorCan, DataScopeService } from "../../auth/data-scope.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { audienceSchema, type AudienceDto } from "./audience.schema.js";
import { AudienceService } from "./audience.service.js";

const WRITERS = ["announcements", "newsletters", "events"].flatMap((f) => [`${f}.create`, `${f}.edit`]);

@RequireModule("communication")
@Controller("communication")
export class AudienceController {
    constructor(
        private readonly audiences: AudienceService,
        private readonly scopes: DataScopeService,
    ) { }

    @Get("form-options")
    async formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        await this.assertWriter(user.sub);
        return this.audiences.formOptions(companyCode, user.sub);
    }

    @HttpCode(200)
    @Post("audience-preview")
    async preview(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(audienceSchema)) dto: AudienceDto) {
        await this.assertWriter(user.sub);
        return this.audiences.preview(companyCode, user.sub, dto);
    }

    private async assertWriter(userId: string) {
        const actor = await this.scopes.actor(userId);
        if (!WRITERS.some((p) => actorCan(actor, p))) throw new ForbiddenException("You don't have permission to write to residents");
    }
}
