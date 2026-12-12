/**
 * File: src/residents/documents/resident-documents.controller.ts
 * Purpose: Resident document routes (core, Step 34) — company checked on every route; personal data, so their own
 *          permissions (never given to the Auditor role; READ_ONLY support visits can view, every open is logged).
 *          GET    /residents/:id/documents                 → list with expiry states          (resident-documents.view)
 *          POST   /residents/:id/documents                 → upload ONE (multipart "file" + kind, title, issueDate,
 *                                                            expiryDate, stayId, applyLease)   (resident-documents.edit)
 *          PATCH  /residents/:id/documents/:docId          → edit the details (+ applyLease)  (resident-documents.edit)
 *          DELETE /residents/:id/documents/:docId          → delete (file removed after)      (resident-documents.edit)
 *          GET    /residents/:id/documents/:docId?download=1 → the file + a DOWNLOAD audit row (resident-documents.view)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as StoredUpload } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import {
    MAX_RESIDENT_DOCUMENT_BYTES,
    residentDocumentUpdateSchema,
    residentDocumentUploadSchema,
    type ResidentDocumentDto,
} from "./resident-document.schema.js";
import { ResidentDocumentsService } from "./resident-documents.service.js";

@Controller("residents/:id/documents")
export class ResidentDocumentsController {
    constructor(private readonly documents: ResidentDocumentsService) { }

    @RequirePermission("resident-documents.view")
    @Get()
    list(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.documents.list(companyCode, id);
    }

    // Multipart "file" (kept in memory). The interceptor stops anything over 10 MB (413); the service checks the
    // real type by its bytes and the count
    @RequirePermission("resident-documents.edit")
    @Post()
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_RESIDENT_DOCUMENT_BYTES } }))
    add(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @UploadedFile() file: StoredUpload | undefined,
        @Body(new ZodValidationPipe(residentDocumentUploadSchema)) dto: ResidentDocumentDto,
    ) {
        return this.documents.add(companyCode, user.sub, id, file, dto);
    }

    @RequirePermission("resident-documents.edit")
    @Patch(":docId")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("docId", ParseUUIDPipe) docId: string,
        @Body(new ZodValidationPipe(residentDocumentUpdateSchema)) dto: ResidentDocumentDto,
    ) {
        return this.documents.update(companyCode, id, docId, dto);
    }

    @RequirePermission("resident-documents.edit")
    @Delete(":docId")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Param("docId", ParseUUIDPipe) docId: string) {
        return this.documents.remove(companyCode, id, docId);
    }

    // The file itself (the front end proxies it with no-store); ?download=1 only changes the audit summary
    @RequirePermission("resident-documents.view")
    @Get(":docId")
    async read(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("docId", ParseUUIDPipe) docId: string,
        @Query("download") download?: string,
    ) {
        return streamStoredFile(await this.documents.read(companyCode, id, docId, download === "1"));
    }
}
