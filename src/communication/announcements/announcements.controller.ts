/**
 * File: src/communication/announcements/announcements.controller.ts
 * Purpose: Announcement routes for the office (Step 42, module "communication"). Residents: /my-community.
 *          GET    /announcements             → list + state, reach, read count       (announcements.view)
 *          GET    /announcements/:id         → detail                                (announcements.view)
 *          GET    /announcements/:id/image   → the cover image                       (announcements.view)
 *          POST   /announcements             → draft                                 (announcements.create)
 *          PATCH  /announcements/:id         → edit (published: + .approve)          (announcements.edit)
 *          POST   /announcements/:id/image   → multipart "file", 1 image of 5 MB     (announcements.edit)
 *          DELETE /announcements/:id/image   → remove it                             (announcements.edit)
 *          POST   /announcements/:id/publish → residents see it from its first day   (announcements.approve)
 *          POST   /announcements/:id/archive → take it down for good                 (announcements.approve)
 *          DELETE /announcements/:id         → delete a draft                        (announcements.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as StoredUpload } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { MAX_IMAGE_BYTES } from "../communication-context.js";
import { announcementSchema, type AnnouncementDto } from "./announcement.schema.js";
import { AnnouncementsService } from "./announcements.service.js";

// Module "communication": 403 when the company's subscription doesn't include it
@RequireModule("communication")
@Controller("announcements")
export class AnnouncementsController {
    constructor(private readonly announcements: AnnouncementsService) { }

    @RequirePermission("announcements.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.announcements.findAll(companyCode, user.sub);
    }

    @RequirePermission("announcements.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.announcements.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("announcements.view")
    @Get(":id/image")
    async image(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.announcements.image(companyCode, user.sub, id));
    }

    @RequirePermission("announcements.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(announcementSchema)) dto: AnnouncementDto) {
        return this.announcements.create(companyCode, user.sub, dto);
    }

    @RequirePermission("announcements.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(announcementSchema)) dto: AnnouncementDto,
    ) {
        return this.announcements.update(companyCode, user.sub, id, dto);
    }

    // The interceptor stops anything over 5 MB (413); the service checks the bytes
    @RequirePermission("announcements.edit")
    @HttpCode(200)
    @Post(":id/image")
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_IMAGE_BYTES } }))
    setImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @UploadedFile() file: StoredUpload | undefined) {
        return this.announcements.setImage(companyCode, user.sub, id, file);
    }

    @RequirePermission("announcements.edit")
    @Delete(":id/image")
    removeImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.announcements.removeImage(companyCode, user.sub, id);
    }

    @RequirePermission("announcements.approve")
    @HttpCode(200)
    @Post(":id/publish")
    publish(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.announcements.publish(companyCode, user.sub, id);
    }

    @RequirePermission("announcements.approve")
    @HttpCode(200)
    @Post(":id/archive")
    archive(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.announcements.archive(companyCode, user.sub, id);
    }

    @RequirePermission("announcements.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.announcements.remove(companyCode, user.sub, id);
    }
}
