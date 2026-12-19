/**
 * File: src/whatsapp/whatsapp.controller.ts
 * Purpose: Routes of the WhatsApp module (Step 44).
 *          Public (Meta, through the Next route that passes the raw body on): GET /webhooks/whatsapp/:key → verify · POST → receive
 *            (X-Hub-Signature-256 over the raw body, 401 otherwise; answers at once, the job does the work)
 *          Office: GET /whatsapp/contacts?needsReply=&search= · GET /whatsapp/contacts/:id (audited) · GET …/:id/photos/:messageId ·
 *            GET /whatsapp/log · GET /whatsapp/webhook                                                         (whatsapp.view)
 *            POST /whatsapp/contacts/:id/reply {text} · POST …/:id/handled                                     (whatsapp.edit)
 *            POST /whatsapp/dev/incoming (multipart: phone, text, buttonId, photo) → development only          (whatsapp.edit)
 */
import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UploadedFile, UseInterceptors, type RawBodyRequest } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request } from "express";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { Public } from "../auth/public.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { MB, streamStoredFile, type UploadedFile as Upload } from "../common/storage/uploads.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { RequireModule } from "../subscriptions/require-module.decorator.js";
import { devMessageSchema, inboxFilterSchema, replySchema, type DevMessageDto, type InboxFilterDto } from "./whatsapp.schema.js";
import { WhatsAppInboundService } from "./whatsapp-inbound.service.js";
import { WhatsAppInboxService } from "./whatsapp-inbox.service.js";

@Public()
@Controller("webhooks/whatsapp")
export class WhatsAppWebhookController {
    constructor(private readonly inbound: WhatsAppInboundService) { }

    @Get(":key")
    verify(@Param("key") key: string, @Query() query: Record<string, unknown>) {
        return this.inbound.verify(key, query);
    }

    @HttpCode(200)
    @Post(":key")
    receive(@Param("key") key: string, @Req() req: RawBodyRequest<Request>, @Headers("x-hub-signature-256") signature: string | undefined) {
        return this.inbound.receive(key, req.rawBody, signature, req.body);
    }
}

@RequireModule("whatsapp")
@Controller("whatsapp")
export class WhatsAppController {
    constructor(private readonly inbox: WhatsAppInboxService) { }

    @RequirePermission("whatsapp.view")
    @Get("contacts")
    contacts(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(inboxFilterSchema)) filter: InboxFilterDto) {
        return this.inbox.contacts(companyCode, user.sub, filter);
    }

    @RequirePermission("whatsapp.view")
    @Get("contacts/:id")
    conversation(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.inbox.conversation(companyCode, user.sub, id);
    }

    @RequirePermission("whatsapp.view")
    @Get("contacts/:id/photos/:messageId")
    async photo(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("messageId", ParseUUIDPipe) messageId: string) {
        return streamStoredFile(await this.inbox.photo(companyCode, user.sub, id, messageId));
    }

    @RequirePermission("whatsapp.view")
    @Get("log")
    log(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.inbox.log(companyCode, user.sub);
    }

    @RequirePermission("whatsapp.view")
    @Get("webhook")
    webhook(@CurrentCompany() companyCode: string) {
        return this.inbox.webhook(companyCode);
    }

    @RequirePermission("whatsapp.edit")
    @HttpCode(200)
    @Post("contacts/:id/reply")
    reply(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(replySchema)) dto: { text: string }) {
        return this.inbox.reply(companyCode, user.sub, id, dto.text);
    }

    @RequirePermission("whatsapp.edit")
    @HttpCode(200)
    @Post("contacts/:id/handled")
    handled(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.inbox.handled(companyCode, user.sub, id);
    }

    @RequirePermission("whatsapp.edit")
    @HttpCode(200)
    @Post("dev/incoming")
    @UseInterceptors(FileInterceptor("photo", { limits: { fileSize: 5 * MB } }))
    simulate(@CurrentCompany() companyCode: string, @UploadedFile() photo: Upload | undefined, @Body(new ZodValidationPipe(devMessageSchema)) dto: DevMessageDto) {
        return this.inbox.simulate(companyCode, dto, photo);
    }
}
