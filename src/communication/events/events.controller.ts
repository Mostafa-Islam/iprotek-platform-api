/**
 * File: src/communication/events/events.controller.ts
 * Purpose: Event routes for the office (Step 42, module "communication"). Residents: /my-community/events.
 *          GET    /events                        → list + answers                             (events.view)
 *          GET    /events/:id                    → detail + attendees                         (events.view)
 *          GET    /events/:id/image              → the cover image                            (events.view)
 *          GET    /events/:id/attendees/export   → .xlsx; logs an EXPORT audit row            (events.export)
 *          POST   /events                        → draft                                      (events.create)
 *          PATCH  /events/:id                    → edit (published: + .approve)               (events.edit)
 *          POST   /events/:id/image              → multipart "file", 1 image of 5 MB          (events.edit)
 *          DELETE /events/:id/image              → remove it                                  (events.edit)
 *          POST   /events/:id/publish            → residents see it                           (events.approve)
 *          POST   /events/:id/cancel             → { reason }, tells residents who are going  (events.approve)
 *          DELETE /events/:id                    → delete a draft                             (events.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as StoredUpload } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { MAX_IMAGE_BYTES } from "../communication-context.js";
import { cancelEventSchema, eventSchema, type CancelEventDto, type EventDto } from "./event.schema.js";
import { EventsService } from "./events.service.js";

// .xlsx MIME type
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// Module "communication": 403 when the company's subscription doesn't include it
@RequireModule("communication")
@Controller("events")
export class EventsController {
    constructor(private readonly events: EventsService) { }

    @RequirePermission("events.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.events.findAll(companyCode, user.sub);
    }

    @RequirePermission("events.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.events.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("events.view")
    @Get(":id/image")
    async image(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.events.image(companyCode, user.sub, id));
    }

    @RequirePermission("events.export")
    @Get(":id/attendees/export")
    async export(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        const { buffer, fileName } = await this.events.export(companyCode, user.sub, id);
        return new StreamableFile(buffer, { type: XLSX_MIME, disposition: `attachment; filename="${fileName}"` });
    }

    @RequirePermission("events.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(eventSchema)) dto: EventDto) {
        return this.events.create(companyCode, user.sub, dto);
    }

    @RequirePermission("events.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(eventSchema)) dto: EventDto) {
        return this.events.update(companyCode, user.sub, id, dto);
    }

    // The interceptor stops anything over 5 MB (413); the service checks the bytes
    @RequirePermission("events.edit")
    @HttpCode(200)
    @Post(":id/image")
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_IMAGE_BYTES } }))
    setImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @UploadedFile() file: StoredUpload | undefined) {
        return this.events.setImage(companyCode, user.sub, id, file);
    }

    @RequirePermission("events.edit")
    @Delete(":id/image")
    removeImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.events.removeImage(companyCode, user.sub, id);
    }

    @RequirePermission("events.approve")
    @HttpCode(200)
    @Post(":id/publish")
    publish(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.events.publish(companyCode, user.sub, id);
    }

    @RequirePermission("events.approve")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(cancelEventSchema)) dto: CancelEventDto) {
        return this.events.cancel(companyCode, user.sub, id, dto.reason);
    }

    @RequirePermission("events.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.events.remove(companyCode, user.sub, id);
    }
}
