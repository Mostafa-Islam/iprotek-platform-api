/**
 * File: src/assistant/knowledge/knowledge.service.ts
 * Purpose: What the assistant may answer from (Step 44): FAQ entries and uploaded files (PDF or text) of the company.
 *          - a file is kept in StorageService; its text is taken out once and cut into pieces (KnowledgeChunk). A scan without text → 400
 *          - search(): PostgreSQL text search over the ACTIVE documents of ONE company, the 6 best pieces
 *          - the text is DATA for the model (assistant-prompt.ts), whatever is written in it
 */
import { BadRequestException, Injectable, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { extractText, getDocumentProxy } from "unpdf";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { isPdf } from "../../common/storage/file-type.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { MB, type UploadedFile } from "../../common/storage/uploads.js";
import type { AuditAction, Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { FaqDto, FileDetailsDto } from "../assistant.schema.js";
import { chunks, cleanText, MAX_TEXT, searchQuery } from "./knowledge-text.js";

type Tx = Prisma.TransactionClient;
export const MAX_KNOWLEDGE_BYTES = 10 * MB;
const MAX_DOCUMENTS = 300;
const BEST = 6;

const ROW = { id: true, kind: true, title: true, fileName: true, size: true, status: true, createdByName: true, createdAt: true, updatedAt: true } satisfies Prisma.KnowledgeDocumentSelect;

@Injectable()
export class KnowledgeService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly storage: StorageService,
    ) { }

    async findAll(companyCode: string) {
        const rows = await this.prisma.knowledgeDocument.findMany({ where: { company: { code: companyCode } }, orderBy: [{ kind: "asc" }, { title: "asc" }], select: { ...ROW, content: true, _count: { select: { chunks: true } } } });
        // Files: only the beginning of the text (to check that it was read well)
        return rows.map(({ content, _count, ...r }) => ({ ...r, answer: r.kind === "FAQ" ? content : null, preview: r.kind === "FILE" ? content.slice(0, 600) : null, pieces: _count.chunks }));
    }

    async createFaq(companyCode: string, userId: string, dto: FaqDto) {
        const { companyId, by } = await this.start(companyCode, userId);
        return this.prisma.$transaction(async (tx) => {
            const doc = await tx.knowledgeDocument.create({ data: { companyId, kind: "FAQ", title: dto.question, content: dto.answer, status: dto.status, createdById: userId, createdByName: by }, select: { id: true } });
            await this.saveChunks(tx, companyId, doc.id, faqText(dto.question, dto.answer));
            await this.log(tx, "CREATE", doc.id, `Added the question "${dto.question}"`);
            return doc;
        });
    }

    async updateFaq(companyCode: string, id: string, dto: FaqDto) {
        const doc = await this.find(companyCode, id, "FAQ");
        const data = { title: dto.question, content: dto.answer, status: dto.status };
        const changes = diffChanges(doc, data);
        if (Object.keys(changes).length === 0) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.knowledgeDocument.update({ where: { id }, data });
            await this.saveChunks(tx, doc.companyId, id, faqText(dto.question, dto.answer));
            await this.log(tx, "UPDATE", id, `Edited the question "${dto.question}"`, changes);
        });
        return { ok: true };
    }

    async addFile(companyCode: string, userId: string, file: UploadedFile | undefined, title: string) {
        if (!file?.size) throw new BadRequestException("Choose a file");
        if (file.size > MAX_KNOWLEDGE_BYTES) throw new PayloadTooLargeException(`"${file.originalname}" is larger than 10 MB`);
        const { companyId, by } = await this.start(companyCode, userId);
        const { text, mime, ext } = await this.read(file);
        const fileName = file.originalname.slice(0, 200);
        const stored = await this.storage.save(`assistant/${companyId}`, file.buffer, ext);
        try {
            return await this.prisma.$transaction(
                async (tx) => {
                    const doc = await tx.knowledgeDocument.create({ data: { companyId, kind: "FILE", title: title || fileName, content: text, fileName, storedName: stored, mimeType: mime, size: file.size, createdById: userId, createdByName: by }, select: { id: true } });
                    const pieces = await this.saveChunks(tx, companyId, doc.id, text);
                    await this.log(tx, "CREATE", doc.id, `Added the document "${title || fileName}" (${pieces} pieces)`);
                    return { ...doc, pieces };
                },
                { timeout: 30_000 },
            );
        } catch (e) {
            await this.storage.removeQuietly([stored]);
            throw e;
        }
    }

    async updateFile(companyCode: string, id: string, dto: FileDetailsDto) {
        const doc = await this.find(companyCode, id, "FILE");
        const changes = diffChanges(doc, dto);
        if (Object.keys(changes).length === 0) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.knowledgeDocument.update({ where: { id }, data: dto });
            await this.log(tx, "UPDATE", id, `Edited the document "${dto.title}"`, changes);
        });
        return { ok: true };
    }

    async remove(companyCode: string, id: string) {
        const doc = await this.find(companyCode, id);
        await this.prisma.$transaction(async (tx) => {
            await tx.knowledgeDocument.delete({ where: { id } });
            await this.log(tx, "DELETE", id, `Deleted "${doc.title}" from the assistant's knowledge`);
        });
        if (doc.storedName) await this.storage.removeQuietly([doc.storedName]);
        return { ok: true };
    }

    async file(companyCode: string, id: string) {
        const doc = await this.find(companyCode, id, "FILE");
        return { bytes: await this.storage.read(doc.storedName!), mimeType: doc.mimeType!, fileName: doc.fileName! };
    }

    // ---------- For the assistant ----------

    async search(companyId: string, question: string): Promise<{ title: string; text: string }[]> {
        const query = searchQuery(question);
        if (!query) return [];
        return this.prisma.$queryRaw<{ title: string; text: string }[]>`
            SELECT d."title" AS title, c."text" AS text
            FROM "KnowledgeChunk" c JOIN "KnowledgeDocument" d ON d.id = c."documentId"
            WHERE c."companyId" = ${companyId} AND d."status" = 'ACTIVE'
              AND to_tsvector('simple', d."title" || ' ' || c."text") @@ to_tsquery('simple', ${query})
            ORDER BY ts_rank(to_tsvector('simple', d."title" || ' ' || c."text"), to_tsquery('simple', ${query}), 1) DESC, c."position"
            LIMIT ${BEST}`;
    }

    // ---------- Private ----------

    // The real type by its bytes; the text is needed, so a scan or an empty file is refused
    private async read(file: UploadedFile): Promise<{ text: string; mime: string; ext: string }> {
        const pdf = isPdf(file.buffer);
        let raw: string;
        if (pdf) {
            try {
                const document = await getDocumentProxy(new Uint8Array(file.buffer));
                raw = (await extractText(document, { mergePages: false })).text.join("\n\n");
            } catch {
                throw new BadRequestException("This PDF can't be read — is it damaged or protected with a password?");
            }
        } else {
            if (file.buffer.includes(0)) throw new BadRequestException("Only PDF and plain text files");
            try {
                raw = new TextDecoder("utf-8", { fatal: true }).decode(file.buffer);
            } catch {
                throw new BadRequestException("Save the text file as UTF-8, or upload a PDF");
            }
        }
        const text = cleanText(raw);
        if (text.length < 20) throw new BadRequestException(pdf ? "No text found in this PDF — it looks like a scan. Upload the original document, or type the answers as questions" : "This file is empty");
        if (text.length > MAX_TEXT) throw new BadRequestException("This document is too long — split it into parts");
        return { text, mime: pdf ? "application/pdf" : "text/plain", ext: pdf ? "pdf" : "txt" };
    }

    private async saveChunks(tx: Tx, companyId: string, documentId: string, text: string): Promise<number> {
        await tx.knowledgeChunk.deleteMany({ where: { documentId } });
        const parts = chunks(text);
        await tx.knowledgeChunk.createMany({ data: parts.map((t, position) => ({ companyId, documentId, position, text: t })) });
        return parts.length;
    }

    private async start(companyCode: string, userId: string) {
        const { id: companyId } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        if ((await this.prisma.knowledgeDocument.count({ where: { companyId } })) >= MAX_DOCUMENTS) throw new BadRequestException(`At most ${MAX_DOCUMENTS} entries — delete old ones first`);
        return { companyId, by: (await this.scopes.actor(userId)).name };
    }

    private async find(companyCode: string, id: string, kind?: "FAQ" | "FILE") {
        const doc = await this.prisma.knowledgeDocument.findFirst({ where: { id, company: { code: companyCode }, ...(kind ? { kind } : {}) } });
        if (!doc) throw new NotFoundException("Entry not found");
        return doc;
    }

    private log(tx: Tx, action: AuditAction, id: string, summary: string, changes?: ReturnType<typeof diffChanges>) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.knowledge, entityId: id, summary, changes });
    }
}

const faqText = (question: string, answer: string) => `${question}\n${answer}`;
