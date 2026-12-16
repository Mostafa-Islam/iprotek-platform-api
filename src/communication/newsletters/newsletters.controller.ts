/**
 * File: src/communication/newsletters/newsletters.controller.ts
 * Purpose: Newsletter / memo routes for the office (Step 42, module "communication"). Residents: /my-community/messages.
 *          GET    /newsletters                    → list + delivery summary                  (newsletters.view)
 *          GET    /newsletters/:id                → detail + recipients                      (newsletters.view)
 *          GET    /newsletters/:id/preview        → the email + who it reaches now           (newsletters.view)
 *          GET    /newsletters/:id/files/:fileId  → an attachment                            (newsletters.view)
 *          POST   /newsletters                    → draft                                    (newsletters.create)
 *          PATCH  /newsletters/:id                → edit a draft                             (newsletters.edit)
 *          POST   /newsletters/:id/files          → multipart "files", 3 of 5 MB, 10 in all  (newsletters.edit)
 *          DELETE /newsletters/:id/files/:fileId  → remove one                               (newsletters.edit)
 *          POST   /newsletters/:id/test           → one email to my own address              (newsletters.edit)
 *          POST   /newsletters/:id/send           → send now                                 (newsletters.approve)
 *          POST   /newsletters/:id/schedule       → { at } company time                      (newsletters.approve)
 *          POST   /newsletters/:id/unschedule     → back to draft                            (newsletters.approve)
 *          DELETE /newsletters/:id                → delete a draft                           (newsletters.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, UploadedFiles, UseInterceptors } from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { MAX_NEWSLETTER_FILE_BYTES, MAX_NEWSLETTER_FILES, newsletterSchema, scheduleSchema, type NewsletterDto, type ScheduleDto } from "./newsletter.schema.js";
import { NewslettersService } from "./newsletters.service.js";

// Module "communication": 403 when the company's subscription doesn't include it
@RequireModule("communication")
@Controller("newsletters")
export class NewslettersController {
    constructor(private readonly newsletters: NewslettersService) { }

    @RequirePermission("newsletters.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.newsletters.findAll(companyCode, user.sub);
    }

    @RequirePermission("newsletters.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.newsletters.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("newsletters.view")
    @Get(":id/preview")
    preview(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.newsletters.preview(companyCode, user.sub, id);
    }

    @RequirePermission("newsletters.view")
    @Get(":id/files/:fileId")
    async file(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("fileId", ParseUUIDPipe) fileId: string) {
        return streamStoredFile(await this.newsletters.file(companyCode, user.sub, id, fileId));
    }

    @RequirePermission("newsletters.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(newsletterSchema)) dto: NewsletterDto) {
        return this.newsletters.create(companyCode, user.sub, dto);
    }

    @RequirePermission("newsletters.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(newsletterSchema)) dto: NewsletterDto,
    ) {
        return this.newsletters.update(companyCode, user.sub, id, dto);
    }

    // The interceptor stops anything over 5 MB (413); the service checks the bytes
    @RequirePermission("newsletters.edit")
    @HttpCode(200)
    @Post(":id/files")
    @UseInterceptors(FilesInterceptor("files", MAX_NEWSLETTER_FILES, { limits: { fileSize: MAX_NEWSLETTER_FILE_BYTES } }))
    addFiles(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @UploadedFiles() files: UploadedFile[]) {
        return this.newsletters.addFiles(companyCode, user.sub, id, files);
    }

    @RequirePermission("newsletters.edit")
    @Delete(":id/files/:fileId")
    removeFile(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("fileId", ParseUUIDPipe) fileId: string) {
        return this.newsletters.removeFile(companyCode, user.sub, id, fileId);
    }

    @RequirePermission("newsletters.edit")
    @HttpCode(200)
    @Post(":id/test")
    sendTest(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.newsletters.sendTest(companyCode, user.sub, id);
    }

    @RequirePermission("newsletters.approve")
    @HttpCode(200)
    @Post(":id/send")
    send(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.newsletters.send(companyCode, user.sub, id);
    }

    @RequirePermission("newsletters.approve")
    @HttpCode(200)
    @Post(":id/schedule")
    schedule(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(scheduleSchema)) dto: ScheduleDto) {
        return this.newsletters.schedule(companyCode, user.sub, id, dto.at);
    }

    @RequirePermission("newsletters.approve")
    @HttpCode(200)
    @Post(":id/unschedule")
    unschedule(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.newsletters.unschedule(companyCode, user.sub, id);
    }

    @RequirePermission("newsletters.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.newsletters.remove(companyCode, user.sub, id);
    }
}
