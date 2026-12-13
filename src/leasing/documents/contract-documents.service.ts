/**
 * File: src/leasing/documents/contract-documents.service.ts
 * Purpose: Files of a contract (Step 38): the signed contract, addenda, the registration certificate, ID copies…
 *          PERSONAL DATA, like resident documents (§3.1-27):
 *          - own permissions contract-documents.view / .edit (never the Auditor — PERSONAL_DATA_PERMISSIONS)
 *          - EVERY open / download writes ONE DOWNLOAD audit row (kind + file name, never the content); the front proxy
 *            sends them with "no-store" so each open reaches the API; the UI lists them without thumbnails
 *          - upload / delete = ONE UPDATE row on the contract (file names only)
 *          - the shared core upload rules (common/storage/uploads.ts): PDF or JPG / PNG / WebP by the BYTES, 10 MB (413),
 *            at most 20 per contract (400); a failed insert removes the new file; a deleted file goes after the commit
 *          - the contract must be in the user's scope (ContractsService.findVisible → 404)
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import type { ContractDocumentKind } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { ContractsService } from "../contracts/contracts.service.js";
import { addEvent } from "../leasing-scope.js";
import { MAX_CONTRACT_DOCUMENT_BYTES, MAX_CONTRACT_DOCUMENTS, type ContractDocumentDto } from "./contract-document.schema.js";

// Labels used in summaries ("Signed contract: lease.pdf")
export const CONTRACT_DOCUMENT_LABEL: Record<ContractDocumentKind, string> = {
    SIGNED_CONTRACT: "Signed contract",
    ADDENDUM: "Addendum",
    REGISTRATION: "Registration certificate",
    ID_COPY: "ID copy",
    OTHER: "Document",
};

const describe = (kind: ContractDocumentKind, fileName: string) => `${CONTRACT_DOCUMENT_LABEL[kind]}: ${fileName}`;

@Injectable()
export class ContractDocumentsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly storage: StorageService,
        private readonly contracts: ContractsService, // the contract in scope (404)
    ) { }

    async list(companyCode: string, userId: string, contractId: string) {
        await this.contract(companyCode, userId, contractId);
        return this.prisma.contractDocument.findMany({
            where: { contractId },
            select: { id: true, kind: true, title: true, fileName: true, mimeType: true, size: true, uploadedByName: true, createdAt: true },
            orderBy: { createdAt: "desc" },
        });
    }

    // Uploads ONE file (kind from the form, type from the bytes)
    async add(companyCode: string, userId: string, contractId: string, file: UploadedFile | undefined, dto: ContractDocumentDto) {
        const actor = await this.scopes.actor(userId);
        const contract = await this.contract(companyCode, userId, contractId);
        const existing = await this.prisma.contractDocument.count({ where: { contractId } });
        const checked = checkUploads(file ? [file] : [], {
            accepted: ["image", "pdf"],
            maxBytes: { image: MAX_CONTRACT_DOCUMENT_BYTES, pdf: MAX_CONTRACT_DOCUMENT_BYTES },
            maxCount: MAX_CONTRACT_DOCUMENTS,
            existing,
            noun: "file",
            countLabel: "documents per contract",
        });
        const [upload] = checked;

        await withSavedUploads(this.storage, `contracts/${contract.companyId}`, checked, ([storedName]) =>
            this.prisma.$transaction(async (tx) => {
                await tx.contractDocument.create({
                    data: {
                        companyId: contract.companyId,
                        contractId,
                        kind: dto.kind,
                        title: dto.title || null,
                        fileName: upload.fileName,
                        storedName,
                        mimeType: upload.type.mime, // from the bytes, not from the browser
                        size: upload.file.size,
                        uploadedById: actor.userId,
                        uploadedByName: actor.name,
                    },
                });
                await addEvent(tx, contract.companyId, { contractId }, "DOCUMENT", `Added ${describe(dto.kind, upload.fileName)}`, actor);
                await this.audit.log(tx, {
                    action: "UPDATE",
                    entityType: AUDIT_ENTITY.contract,
                    entityId: contractId,
                    entityCode: contract.code,
                    summary: `${contract.code}: added ${describe(dto.kind, upload.fileName)}`,
                    changes: { documents: { from: null, to: describe(dto.kind, upload.fileName) } },
                });
            }),
        );
        return { ok: true };
    }

    // Deletes one file; the stored file goes after the commit
    async remove(companyCode: string, userId: string, contractId: string, docId: string) {
        const actor = await this.scopes.actor(userId);
        const contract = await this.contract(companyCode, userId, contractId);
        const doc = await this.findDocument(contractId, docId);
        await this.prisma.$transaction(async (tx) => {
            await tx.contractDocument.delete({ where: { id: docId } });
            await addEvent(tx, contract.companyId, { contractId }, "DOCUMENT", `Removed ${describe(doc.kind, doc.fileName)}`, actor);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.contract,
                entityId: contractId,
                entityCode: contract.code,
                summary: `${contract.code}: removed ${describe(doc.kind, doc.fileName)}`,
                changes: { documents: { from: describe(doc.kind, doc.fileName), to: null } },
            });
        });
        await this.storage.removeQuietly([doc.storedName]);
        return { ok: true };
    }

    // The file itself + ONE DOWNLOAD audit row (who opened which document; never the content)
    async read(companyCode: string, userId: string, contractId: string, docId: string, download: boolean) {
        const contract = await this.contract(companyCode, userId, contractId);
        const doc = await this.findDocument(contractId, docId);
        const bytes = await this.storage.read(doc.storedName); // read first: a missing file logs nothing
        await this.audit.log(this.prisma, {
            action: "DOWNLOAD",
            entityType: AUDIT_ENTITY.contract,
            entityId: contractId,
            entityCode: contract.code,
            summary: `${download ? "Downloaded" : "Opened"} ${CONTRACT_DOCUMENT_LABEL[doc.kind]} (${doc.fileName}) of ${contract.code}`,
        });
        return { bytes, mimeType: doc.mimeType, fileName: doc.fileName };
    }

    // ---------- Private ----------

    private async contract(companyCode: string, userId: string, contractId: string) {
        const actor = await this.scopes.actor(userId);
        return this.contracts.findVisible(companyCode, actor, contractId);
    }

    private async findDocument(contractId: string, docId: string) {
        const doc = await this.prisma.contractDocument.findFirst({ where: { id: docId, contractId } });
        if (!doc) throw new NotFoundException("Document not found");
        return doc;
    }
}
