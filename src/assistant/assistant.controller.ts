/**
 * File: src/assistant/assistant.controller.ts
 * Purpose: Routes of the Assistant module (Step 44).
 *          Residents (my-assistant.*, only their own conversations → else 404):
 *            GET  /my-assistant                         → switched on?, my conversations                              (view)
 *            GET  /my-assistant/conversations/:id       → its messages + the card that waits                          (view)
 *            POST /my-assistant/messages {conversationId?, text} → server-sent events: text · done · error             (create)
 *            POST /my-assistant/conversations/:id/actions/:actionId/confirm | decline                                  (create)
 *            POST /my-assistant/office {text} · POST /my-assistant/conversations/:id/office {text}                      (create)
 *          Office: GET /assistant/knowledge · POST …/faq · PATCH …/faq/:id · POST …/files (multipart "file", title) · PATCH …/files/:id ·
 *            GET …/files/:id/download · DELETE /assistant/knowledge/:id   (assistant.view / .edit) · GET /assistant/usage?from=&to= (view)
 *            GET /assistant/transcripts · GET /assistant/transcripts/:id  (assistant-transcripts.view; opening one is audited)
 */
import { Body, Controller, Delete, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as Upload } from "../common/storage/uploads.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { RequireModule } from "../subscriptions/require-module.decorator.js";
import { faqSchema, fileDetailsSchema, fileTitleSchema, messageSchema, officeSchema, transcriptFilterSchema, usageSchema, type FaqDto, type FileDetailsDto, type MessageDto, type TranscriptFilterDto, type UsageDto } from "./assistant.schema.js";
import { AssistantChatService } from "./chat/assistant-chat.service.js";
import { KnowledgeService, MAX_KNOWLEDGE_BYTES } from "./knowledge/knowledge.service.js";
import { AssistantOfficeService } from "./office/assistant-office.service.js";

@RequireModule("assistant")
@Controller("my-assistant")
export class MyAssistantController {
    constructor(private readonly chat: AssistantChatService) { }

    @RequirePermission("my-assistant.view")
    @Get()
    state(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.chat.state(companyCode, user.sub);
    }

    @RequirePermission("my-assistant.view")
    @Get("conversations/:id")
    conversation(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.chat.conversation(companyCode, user.sub, id);
    }

    // The answer as it is written. Problems found before it starts (limit, switched off) are an "error" event too
    @RequirePermission("my-assistant.create")
    @HttpCode(200)
    @Post("messages")
    async send(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(messageSchema)) dto: MessageDto, @Res() res: Response) {
        const stop = new AbortController();
        res.on("close", () => stop.abort()); // the resident left: no more tokens
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
        const event = (type: string, data: unknown) => !res.writableEnded && res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
        try {
            event("done", await this.chat.send(companyCode, user.sub, dto, { onText: (delta) => event("text", delta), signal: stop.signal }));
        } catch (e) {
            event("error", { message: e instanceof HttpException ? e.message : "Something went wrong — please try again" });
        }
        res.end();
    }

    @RequirePermission("my-assistant.create")
    @HttpCode(200)
    @Post("conversations/:id/actions/:actionId/confirm")
    confirm(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("actionId", ParseUUIDPipe) actionId: string) {
        return this.chat.confirmOwn(companyCode, user.sub, id, actionId);
    }

    @RequirePermission("my-assistant.create")
    @HttpCode(200)
    @Post("conversations/:id/actions/:actionId/decline")
    decline(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("actionId", ParseUUIDPipe) actionId: string) {
        return this.chat.declineOwn(companyCode, user.sub, id, actionId);
    }

    @RequirePermission("my-assistant.create")
    @Post("office")
    office(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(officeSchema)) dto: { text: string }) {
        return this.chat.askOffice(companyCode, user.sub, null, dto.text);
    }

    @RequirePermission("my-assistant.create")
    @Post("conversations/:id/office")
    officeFrom(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(officeSchema)) dto: { text: string }) {
        return this.chat.askOffice(companyCode, user.sub, id, dto.text);
    }
}

@RequireModule("assistant")
@Controller("assistant")
export class AssistantController {
    constructor(
        private readonly knowledge: KnowledgeService,
        private readonly office: AssistantOfficeService,
    ) { }

    @RequirePermission("assistant.view")
    @Get("knowledge")
    findAll(@CurrentCompany() companyCode: string) {
        return this.knowledge.findAll(companyCode);
    }

    @RequirePermission("assistant.edit")
    @Post("knowledge/faq")
    addFaq(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(faqSchema)) dto: FaqDto) {
        return this.knowledge.createFaq(companyCode, user.sub, dto);
    }

    @RequirePermission("assistant.edit")
    @Patch("knowledge/faq/:id")
    editFaq(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(faqSchema)) dto: FaqDto) {
        return this.knowledge.updateFaq(companyCode, id, dto);
    }

    @RequirePermission("assistant.edit")
    @Post("knowledge/files")
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_KNOWLEDGE_BYTES } }))
    addFile(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @UploadedFile() file: Upload, @Body(new ZodValidationPipe(fileTitleSchema)) dto: { title: string }) {
        return this.knowledge.addFile(companyCode, user.sub, file, dto.title);
    }

    @RequirePermission("assistant.edit")
    @Patch("knowledge/files/:id")
    editFile(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(fileDetailsSchema)) dto: FileDetailsDto) {
        return this.knowledge.updateFile(companyCode, id, dto);
    }

    @RequirePermission("assistant.view")
    @Get("knowledge/files/:id/download")
    async download(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.knowledge.file(companyCode, id));
    }

    @RequirePermission("assistant.edit")
    @Delete("knowledge/:id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.knowledge.remove(companyCode, id);
    }

    @RequirePermission("assistant.view")
    @Get("usage")
    usage(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(usageSchema)) dto: UsageDto) {
        return this.office.usage(companyCode, dto);
    }

    @RequirePermission("assistant-transcripts.view")
    @Get("transcripts")
    transcripts(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(transcriptFilterSchema)) filter: TranscriptFilterDto) {
        return this.office.transcripts(companyCode, user.sub, filter);
    }

    @RequirePermission("assistant-transcripts.view")
    @Get("transcripts/:id")
    transcript(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.office.transcript(companyCode, user.sub, id);
    }
}
