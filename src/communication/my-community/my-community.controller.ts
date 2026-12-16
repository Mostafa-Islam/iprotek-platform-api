/**
 * File: src/communication/my-community/my-community.controller.ts
 * Purpose: The residents' side of the Communication module (Step 42). Everything is limited to the resident behind the login;
 *          what isn't for them → 404 (also images and attachments).
 *          GET  /my-community                          → Welcome home (not a resident: resident null)   (community.view)
 *          GET  /my-community/logo                     → the company logo                              (community.view)
 *          GET  /my-community/announcements/:id/image  → cover image (live audience)                   (community.view)
 *          POST /my-community/announcements/:id/read   → mark as read                                  (community.view)
 *          GET  /my-community/messages                 → inbox                                         (community.view)
 *          GET  /my-community/messages/:id             → one message                                   (community.view)
 *          POST /my-community/messages/:id/read        → mark as read                                  (community.view)
 *          GET  /my-community/messages/:id/files/:fileId → attachment (stored recipient list)          (community.view)
 *          GET  /my-community/events                   → events, cancelled ones included               (community.view)
 *          GET  /my-community/events/:id/image         → cover image (live audience)                   (community.view)
 *          POST /my-community/events/:id/answer        → { answer, guests } (full / closed → 409)      (community.edit)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { CompanyLogoService } from "../../settings/company-logo.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { rsvpSchema, type RsvpDto } from "../events/event.schema.js";
import { MyCommunityService } from "./my-community.service.js";

// Module "communication": 403 when the company's subscription doesn't include it
@RequireModule("communication")
@Controller("my-community")
export class MyCommunityController {
    constructor(
        private readonly community: MyCommunityService,
        private readonly logos: CompanyLogoService, // core (its own route needs settings.view)
    ) { }

    @RequirePermission("community.view")
    @Get()
    home(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.community.home(companyCode, user.sub);
    }

    @RequirePermission("community.view")
    @Get("logo")
    async logo(@CurrentCompany() companyCode: string) {
        return streamStoredFile(await this.logos.read(companyCode));
    }

    // ---------- Announcements ----------

    @RequirePermission("community.view")
    @Get("announcements/:id/image")
    async announcementImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.community.announcementImage(companyCode, user.sub, id));
    }

    @RequirePermission("community.view")
    @HttpCode(200)
    @Post("announcements/:id/read")
    readAnnouncement(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.community.readAnnouncement(companyCode, user.sub, id);
    }

    // ---------- Messages ----------

    @RequirePermission("community.view")
    @Get("messages")
    messages(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.community.messages(companyCode, user.sub);
    }

    @RequirePermission("community.view")
    @Get("messages/:id")
    message(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.community.message(companyCode, user.sub, id);
    }

    @RequirePermission("community.view")
    @HttpCode(200)
    @Post("messages/:id/read")
    readMessage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.community.readMessage(companyCode, user.sub, id);
    }

    @RequirePermission("community.view")
    @Get("messages/:id/files/:fileId")
    async messageFile(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("fileId", ParseUUIDPipe) fileId: string) {
        return streamStoredFile(await this.community.messageFile(companyCode, user.sub, id, fileId));
    }

    // ---------- Events ----------

    @RequirePermission("community.view")
    @Get("events")
    events(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.community.eventList(companyCode, user.sub);
    }

    @RequirePermission("community.view")
    @Get("events/:id/image")
    async eventImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.community.eventImage(companyCode, user.sub, id));
    }

    @RequirePermission("community.edit")
    @HttpCode(200)
    @Post("events/:id/answer")
    answer(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(rsvpSchema)) dto: RsvpDto) {
        return this.community.answer(companyCode, user.sub, id, dto);
    }
}
