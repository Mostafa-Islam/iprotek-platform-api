/**
 * File: src/leasing/documents/contract-documents.controller.ts
 * Purpose: Files of a contract (Step 38) — PERSONAL DATA (own permissions, never the Auditor; §3.1-27).
 *          The contract must be in the user's scope (404).
 *          GET    /contracts/:id/documents                   → list (no thumbnails in the UI)        (contract-documents.view)
 *          POST   /contracts/:id/documents                   → upload ONE file (multipart "file" + kind, title) (contract-documents.edit)
 *          DELETE /contracts/:id/documents/:docId            → delete                                 (contract-documents.edit)
 *          GET    /contracts/:id/documents/:docId?download=1 → the file + a DOWNLOAD audit row        (contract-documents.view)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as StoredUpload } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { contractDocumentSchema, MAX_CONTRACT_DOCUMENT_BYTES, type ContractDocumentDto } from "./contract-document.schema.js";
import { ContractDocumentsService } from "./contract-documents.service.js";

@RequireModule("leasing")
@Controller("contracts/:id/documents")
export class ContractDocumentsController {
    constructor(private readonly documents: ContractDocumentsService) { }

    @RequirePermission("contract-documents.view")
    @Get()
    list(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.documents.list(companyCode, user.sub, id);
    }

    // Multipart "file" (kept in memory). The interceptor stops anything over 10 MB (413); the service checks the bytes
    @RequirePermission("contract-documents.edit")
    @Post()
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_CONTRACT_DOCUMENT_BYTES } }))
    add(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @UploadedFile() file: StoredUpload | undefined,
        @Body(new ZodValidationPipe(contractDocumentSchema)) dto: ContractDocumentDto,
    ) {
        return this.documents.add(companyCode, user.sub, id, file, dto);
    }

    @RequirePermission("contract-documents.edit")
    @Delete(":docId")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("docId", ParseUUIDPipe) docId: string) {
        return this.documents.remove(companyCode, user.sub, id, docId);
    }

    // The file itself (the front end proxies it with no-store); ?download=1 only changes the audit summary
    @RequirePermission("contract-documents.view")
    @Get(":docId")
    async read(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("docId", ParseUUIDPipe) docId: string,
        @Query("download") download?: string,
    ) {
        return streamStoredFile(await this.documents.read(companyCode, user.sub, id, docId, download === "1"));
    }
}
