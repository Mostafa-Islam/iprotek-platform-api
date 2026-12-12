/**
 * File: src/residents/documents/resident-documents.service.ts
 * Purpose: Personal documents of a resident (core, Step 34): QID / passport copies, lease contracts, ownership deeds,
 *          tenancy registrations, other files.
 *          Rules:
 *          - company on EVERY route (another company's resident → 404); view = resident-documents.view, upload / edit /
 *            delete = resident-documents.edit (checked by the routes). Residents have no data scope yet (like their list).
 *          - the upload rules are the shared core ones (common/storage/uploads.ts): PDF or JPG / PNG / WebP by the BYTES,
 *            10 MB each (413), at most 30 per resident (400)
 *          - ONE audit row per upload / edit / delete (UPDATE on the resident: kind + file name only, never the content,
 *            no places → personal documents never show in the unit / building history)
 *          - EVERY open / download writes a DOWNLOAD row (who opened which document) — the only logged read; the front
 *            proxy sends these files with "no-store", so each open reaches the API
 *          - applyLease: a tenant's LEASE_CONTRACT sets the resident's lease start / end from its issue / expiry dates in
 *            the SAME transaction (same lease rules as the resident form); nothing changes without it
 *          - a lease contract is linked to the resident's open stay unless another of their stays is chosen
 *          - stored files are removed AFTER the transaction commits; a failed insert removes the new file
 *          Expiry states come from document-rules.ts (the one rule).
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, RecordStatus, ResidentDocumentKind } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { TENANT_TYPES } from "../resident.schema.js";
import { fromPlainDate, toPlainDate } from "../stay-rules.js";
import { EXPIRY_KINDS, residentAlerts, withExpiry } from "./document-rules.js";
import { MAX_RESIDENT_DOCUMENT_BYTES, MAX_RESIDENT_DOCUMENTS, type ResidentDocumentDto } from "./resident-document.schema.js";

// Labels used in summaries ("Lease contract: lease.pdf")
export const DOCUMENT_KIND_LABEL: Record<ResidentDocumentKind, string> = {
    QID: "QID",
    PASSPORT: "Passport",
    LEASE_CONTRACT: "Lease contract",
    OWNERSHIP_DEED: "Ownership deed",
    TENANCY_REGISTRATION: "Tenancy registration",
    OTHER: "Other document",
};

// Residents that count as living there (alerts on the dashboard)
const CURRENT: RecordStatus[] = ["ACTIVE", "PENDING"];

// Rows of the dashboard list
export const DOCUMENT_TOP_ROWS = 5;

// What the documents list shows (the file itself comes from GET /residents/:id/documents/:docId)
const DOCUMENT_SELECT = {
    id: true, kind: true, title: true, fileName: true, mimeType: true, size: true, issueDate: true, expiryDate: true,
    stayId: true, uploadedByName: true, createdAt: true,
    stay: { select: { movedInOn: true, movedOutOn: true, unit: { select: { number: true } } } },
} satisfies Prisma.ResidentDocumentSelect;

// "YYYY-MM-DD" or null (plain dates)
const plain = (d: Date | null) => (d ? fromPlainDate(d) : null);
const toDate = (d?: string | null) => (d ? toPlainDate(d) : null);

// "Lease contract: lease.pdf"
const describe = (kind: ResidentDocumentKind, fileName: string) => `${DOCUMENT_KIND_LABEL[kind]}: ${fileName}`;

type DocResident = { id: string; companyId: string; name: string; type: string; status: RecordStatus; leaseStart: Date | null; leaseEnd: Date | null };
type FieldChange = { from: unknown; to: unknown };

@Injectable()
export class ResidentDocumentsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: who is acting (uploader name, support visits)
        private readonly storage: StorageService, // core: files
        private readonly audit: AuditService, // core audit log
        private readonly settings: SettingsService, // core: company "today" (expiry)
    ) { }

    // Documents of one resident (by kind, newest first) with their expiry state / alert
    async list(companyCode: string, residentId: string) {
        const resident = await this.findResident(companyCode, residentId);
        const [rows, today] = await Promise.all([
            this.prisma.residentDocument.findMany({ where: { residentId }, orderBy: [{ kind: "asc" }, { createdAt: "desc" }], select: DOCUMENT_SELECT }),
            this.settings.companyToday(companyCode),
        ]);
        return withExpiry(rows, today, resident.status).map(({ stay, ...d }) => ({
            ...d,
            issueDate: plain(d.issueDate),
            expiryDate: plain(d.expiryDate),
            stay: stay ? { movedInOn: plain(stay.movedInOn), movedOutOn: plain(stay.movedOutOn), unitNumber: stay.unit.number } : null,
        }));
    }

    // Uploads ONE document with its details (kind from the form, file type from the bytes)
    async add(companyCode: string, userId: string, residentId: string, file: UploadedFile | undefined, dto: ResidentDocumentDto) {
        const resident = await this.findResident(companyCode, residentId);
        const actor = await this.scopes.actor(userId);

        const existing = await this.prisma.residentDocument.count({ where: { residentId } });
        const checked = checkUploads(file ? [file] : [], {
            accepted: ["image", "pdf"],
            maxBytes: { image: MAX_RESIDENT_DOCUMENT_BYTES, pdf: MAX_RESIDENT_DOCUMENT_BYTES },
            maxCount: MAX_RESIDENT_DOCUMENTS,
            existing,
            noun: "file",
            countLabel: "documents per resident",
        });
        const [upload] = checked;

        // A lease contract belongs to the open stay unless the form chose another of the resident's stays
        const stayId = dto.stayId ? await this.assertStay(residentId, dto.stayId) : dto.kind === "LEASE_CONTRACT" ? await this.openStayId(residentId) : null;
        const lease = this.leaseChanges(resident, dto);

        await withSavedUploads(this.storage, `residents/${resident.companyId}`, checked, ([storedName]) =>
            this.prisma.$transaction(async (tx) => {
                await tx.residentDocument.create({
                    data: {
                        companyId: resident.companyId,
                        residentId,
                        kind: dto.kind,
                        title: dto.title || null,
                        fileName: upload.fileName,
                        storedName,
                        mimeType: upload.type.mime, // from the bytes, not from the browser
                        size: upload.file.size,
                        issueDate: toDate(dto.issueDate),
                        expiryDate: toDate(dto.expiryDate),
                        stayId,
                        uploadedById: actor.userId,
                        uploadedByName: actor.name,
                    },
                });
                if (lease) await tx.resident.update({ where: { id: residentId }, data: lease.data });
                await this.audit.log(tx, {
                    action: "UPDATE",
                    entityType: AUDIT_ENTITY.resident,
                    entityId: residentId,
                    entityCode: resident.name,
                    summary: `${resident.name}: added ${describe(dto.kind, upload.fileName)}${lease ? " — lease dates updated" : ""}`,
                    changes: { documents: { from: null, to: describe(dto.kind, upload.fileName) }, ...lease?.changes },
                });
            }),
        );
        return { ok: true };
    }

    // Changes the details of one document (the file never changes); applyLease like the upload
    async update(companyCode: string, residentId: string, docId: string, dto: ResidentDocumentDto) {
        const resident = await this.findResident(companyCode, residentId);
        const doc = await this.findDocument(residentId, docId);
        const stayId = dto.stayId === undefined ? doc.stayId : dto.stayId === null ? null : await this.assertStay(residentId, dto.stayId);
        const lease = this.leaseChanges(resident, dto);

        // Changed fields only, with readable values (dates "YYYY-MM-DD", kinds by label)
        const next = { kind: dto.kind, title: dto.title ?? null, issueDate: dto.issueDate ?? null, expiryDate: dto.expiryDate ?? null };
        const changes: Record<string, FieldChange> = {};
        if (next.kind !== doc.kind) changes.documentKind = { from: DOCUMENT_KIND_LABEL[doc.kind], to: DOCUMENT_KIND_LABEL[next.kind] };
        if (next.title !== doc.title) changes.documentTitle = { from: doc.title, to: next.title };
        if (next.issueDate !== plain(doc.issueDate)) changes.documentIssueDate = { from: plain(doc.issueDate), to: next.issueDate };
        if (next.expiryDate !== plain(doc.expiryDate)) changes.documentExpiryDate = { from: plain(doc.expiryDate), to: next.expiryDate };
        if (stayId !== doc.stayId) changes.documentStay = { from: doc.stayId ? "linked" : null, to: stayId ? "linked" : null };
        if (!Object.keys(changes).length && !lease) return { ok: true };

        await this.prisma.$transaction(async (tx) => {
            await tx.residentDocument.update({
                where: { id: docId },
                data: { kind: next.kind, title: next.title, issueDate: toDate(next.issueDate), expiryDate: toDate(next.expiryDate), stayId },
            });
            if (lease) await tx.resident.update({ where: { id: residentId }, data: lease.data });
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.resident,
                entityId: residentId,
                entityCode: resident.name,
                summary: `${resident.name}: edited ${describe(next.kind, doc.fileName)}${lease ? " — lease dates updated" : ""}`,
                changes: { documents: { from: describe(doc.kind, doc.fileName), to: describe(next.kind, doc.fileName) }, ...changes, ...lease?.changes },
            });
        });
        return { ok: true };
    }

    // Deletes one document; the stored file goes after the commit
    async remove(companyCode: string, residentId: string, docId: string) {
        const resident = await this.findResident(companyCode, residentId);
        const doc = await this.findDocument(residentId, docId);
        await this.prisma.$transaction(async (tx) => {
            await tx.residentDocument.delete({ where: { id: docId } });
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.resident,
                entityId: residentId,
                entityCode: resident.name,
                summary: `${resident.name}: removed ${describe(doc.kind, doc.fileName)}`,
                changes: { documents: { from: describe(doc.kind, doc.fileName), to: null } },
            });
        });
        await this.storage.removeQuietly([doc.storedName]);
        return { ok: true };
    }

    // The file itself + ONE DOWNLOAD audit row (who opened which document; never the content or ID numbers)
    async read(companyCode: string, residentId: string, docId: string, download: boolean) {
        const resident = await this.findResident(companyCode, residentId);
        const doc = await this.findDocument(residentId, docId);
        const bytes = await this.storage.read(doc.storedName); // read first: a missing file logs nothing
        await this.audit.log(this.prisma, {
            action: "DOWNLOAD",
            entityType: AUDIT_ENTITY.resident,
            entityId: residentId,
            entityCode: resident.name,
            summary: `${download ? "Downloaded" : "Opened"} ${DOCUMENT_KIND_LABEL[doc.kind]} (${doc.fileName}) of ${resident.name}`,
        });
        return { bytes, mimeType: doc.mimeType, fileName: doc.fileName };
    }

    // ---------- Used by other core services (residents list, resident delete, dashboard) ----------

    // Per resident: { total, expiring, expired } (the residents list and its ?documents= filter)
    async summaries(residents: { id: string; status: RecordStatus }[], today: Date) {
        const ids = residents.map((r) => r.id);
        const docs = ids.length
            ? await this.prisma.residentDocument.findMany({ where: { residentId: { in: ids } }, select: { id: true, residentId: true, kind: true, expiryDate: true } })
            : [];
        const byResident = groupBy(docs, (d) => d.residentId);
        return new Map(
            residents.map((r) => {
                const own = byResident.get(r.id) ?? [];
                return [r.id, { total: own.length, ...residentAlerts(own, today, r.status) }] as const;
            }),
        );
    }

    // Stored file names of a resident's documents (removed after the resident delete commits)
    async storedNamesOf(residentId: string) {
        const rows = await this.prisma.residentDocument.findMany({ where: { residentId }, select: { storedName: true } });
        return rows.map((r) => r.storedName);
    }

    // Dashboard "Documents expiring": residents with an expired / expiring document (the list's ?documents= counts)
    // and the 5 documents that expire first (expired first). Current residents only, newest expiry per kind.
    async overview(companyCode: string) {
        const today = await this.settings.companyToday(companyCode);
        const docs = await this.prisma.residentDocument.findMany({
            where: { company: { code: companyCode }, kind: { in: [...EXPIRY_KINDS] }, expiryDate: { not: null }, resident: { status: { in: CURRENT } } },
            select: { id: true, residentId: true, kind: true, expiryDate: true, resident: { select: { name: true, status: true, unit: { select: { number: true } } } } },
        });

        let expired = 0;
        let expiring = 0;
        const alerts = [];
        for (const own of groupBy(docs, (d) => d.residentId).values()) {
            const rows = withExpiry(own, today, own[0].resident.status);
            if (rows.some((d) => d.alert === "expired")) expired++;
            if (rows.some((d) => d.alert === "soon")) expiring++;
            alerts.push(...rows.filter((d) => d.alert));
        }
        alerts.sort((a, b) => a.expiryDate!.getTime() - b.expiryDate!.getTime() || a.id.localeCompare(b.id));
        return {
            expired,
            expiring,
            top: alerts.slice(0, DOCUMENT_TOP_ROWS).map((d) => ({
                documentId: d.id,
                residentId: d.residentId,
                residentName: d.resident.name,
                unitNumber: d.resident.unit.number,
                kind: d.kind,
                expiryDate: plain(d.expiryDate),
                expiryDays: d.expiryDays,
                alert: d.alert,
            })),
        };
    }

    // ---------- Private helpers ----------

    // Resident of this company → 404
    private async findResident(companyCode: string, residentId: string): Promise<DocResident> {
        const r = await this.prisma.resident.findFirst({
            where: { id: residentId, company: { code: companyCode } },
            select: { id: true, companyId: true, name: true, type: true, status: true, leaseStart: true, leaseEnd: true },
        });
        if (!r) throw new NotFoundException("Resident not found");
        return r;
    }

    // Document of this resident → 404
    private async findDocument(residentId: string, docId: string) {
        const doc = await this.prisma.residentDocument.findFirst({
            where: { id: docId, residentId },
            select: { id: true, kind: true, title: true, fileName: true, storedName: true, mimeType: true, issueDate: true, expiryDate: true, stayId: true },
        });
        if (!doc) throw new NotFoundException("Document not found");
        return doc;
    }

    // A stay from the body must be one of this resident's → 400
    private async assertStay(residentId: string, stayId: string) {
        const stay = await this.prisma.residentStay.findFirst({ where: { id: stayId, residentId }, select: { id: true } });
        if (!stay) throw new BadRequestException("That stay is not one of this resident's");
        return stay.id;
    }

    // The resident's open stay (the unit they live in now), or null
    private async openStayId(residentId: string) {
        const stay = await this.prisma.residentStay.findFirst({ where: { residentId, movedOutOn: null }, select: { id: true } });
        return stay?.id ?? null;
    }

    // applyLease → the resident's new lease dates + the audit changes; null when not asked or nothing changes.
    // Same rules as the resident form: tenants only, the end after the start.
    private leaseChanges(resident: DocResident, dto: ResidentDocumentDto) {
        if (!dto.applyLease) return null;
        if (dto.kind !== "LEASE_CONTRACT") throw new BadRequestException("Only a lease contract can fill the lease dates");
        if (!TENANT_TYPES.includes(resident.type)) throw new BadRequestException("Lease dates are only for tenants");
        if (!dto.issueDate || !dto.expiryDate) throw new BadRequestException("Enter the contract's issue and expiry dates to fill the lease dates");
        if (dto.expiryDate <= dto.issueDate) throw new BadRequestException("Lease end must be after lease start");

        const changes: Record<string, FieldChange> = {};
        if (plain(resident.leaseStart) !== dto.issueDate) changes.leaseStart = { from: plain(resident.leaseStart), to: dto.issueDate };
        if (plain(resident.leaseEnd) !== dto.expiryDate) changes.leaseEnd = { from: plain(resident.leaseEnd), to: dto.expiryDate };
        if (!Object.keys(changes).length) return null;
        return { data: { leaseStart: toPlainDate(dto.issueDate), leaseEnd: toPlainDate(dto.expiryDate) }, changes };
    }
}

// Groups rows by a key (keeps the order)
function groupBy<T>(rows: T[], key: (row: T) => string) {
    const map = new Map<string, T[]>();
    for (const row of rows) map.set(key(row), [...(map.get(key(row)) ?? []), row]);
    return map;
}
