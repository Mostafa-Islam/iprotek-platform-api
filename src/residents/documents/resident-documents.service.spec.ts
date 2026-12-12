/**
 * File: src/residents/documents/resident-documents.service.spec.ts
 * Purpose: Unit tests of ResidentDocumentsService with a fake Prisma / storage / audit:
 *          - the shared upload rules (uploads.ts): a text file named .pdf → 400 and nothing saved; the 31st file → 400;
 *            the MIME type comes from the bytes
 *          - the audit row names the kind + file only (never the content); a DOWNLOAD row per open, no content
 *          - applyLease: only with the flag, only a tenant's lease contract with both dates
 *          - another company's resident → 404
 *          Run: npm test
 */
import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { AuditService } from "../../audit/audit.service.js";
import type { DataScopeService } from "../../auth/data-scope.js";
import type { StorageService } from "../../common/storage/storage.service.js";
import type { UploadedFile } from "../../common/storage/uploads.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { ResidentDocumentsService } from "./resident-documents.service.js";
import type { ResidentDocumentDto } from "./resident-document.schema.js";

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
const TEXT = Buffer.from("this is not a pdf at all");
const upload = (buffer: Buffer, name = "lease.pdf"): UploadedFile => ({ originalname: name, mimetype: "application/pdf", size: buffer.length, buffer });

const TENANT = { id: "r1", companyId: "c1", name: "Sara Ali", type: "master_tenant", status: "ACTIVE", leaseStart: null, leaseEnd: null };

function setup(opts: { resident?: object | null; existing?: number } = {}) {
    const resident = opts.resident === undefined ? TENANT : opts.resident;
    const prisma = {
        resident: { findFirst: vi.fn(async () => resident), update: vi.fn(async () => ({})) },
        residentDocument: {
            count: vi.fn(async () => opts.existing ?? 0),
            create: vi.fn(async () => ({})),
            delete: vi.fn(async () => ({})),
            findFirst: vi.fn(async () => ({ id: "d1", kind: "QID", title: null, fileName: "qid.jpg", storedName: "residents/c1/x.jpg", mimeType: "image/jpeg", issueDate: null, expiryDate: null, stayId: null })),
        },
        residentStay: { findFirst: vi.fn(async () => ({ id: "s1" })) },
        $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    const storage = { save: vi.fn(async () => "residents/c1/new.pdf"), read: vi.fn(async () => Buffer.from("bytes")), removeQuietly: vi.fn(async () => undefined) };
    const audit = { log: vi.fn(async () => undefined) };
    const scopes = { actor: vi.fn(async () => ({ userId: "u1", name: "Admin", staffId: null, permissions: ["*"], scope: { kind: "all" } })) };
    const settings = { companyToday: vi.fn(async () => new Date("2026-12-12T00:00:00.000Z")) };
    const service = new ResidentDocumentsService(
        prisma as unknown as PrismaService,
        scopes as unknown as DataScopeService,
        storage as unknown as StorageService,
        audit as unknown as AuditService,
        settings as unknown as SettingsService,
    );
    return { service, prisma, storage, audit };
}

const lease = (extra: Partial<ResidentDocumentDto> = {}): ResidentDocumentDto => ({ kind: "LEASE_CONTRACT", issueDate: "2026-01-01", expiryDate: "2027-01-01", ...extra });

describe("ResidentDocumentsService.add", () => {
    it("saves a real PDF with the MIME type from the bytes and links a lease to the open stay", async () => {
        const { service, prisma, audit } = setup();
        await service.add("TNT-0001", "u1", "r1", upload(PDF), lease());
        expect(prisma.residentDocument.create).toHaveBeenCalledWith({ data: expect.objectContaining({ mimeType: "application/pdf", stayId: "s1", kind: "LEASE_CONTRACT", uploadedByName: "Admin" }) });
        expect(prisma.resident.update).not.toHaveBeenCalled(); // no applyLease → the lease dates stay
        const [, entry] = audit.log.mock.calls[0] as unknown as [unknown, { action: string; changes: object; places?: unknown }];
        expect(entry).toMatchObject({ action: "UPDATE", changes: { documents: { from: null, to: "Lease contract: lease.pdf" } } });
        expect(entry.places).toBeUndefined(); // personal documents never go into the unit history
        expect(JSON.stringify(entry)).not.toContain("%PDF"); // never the content
    });

    it("refuses a text file named .pdf (shared magic-byte check) and saves nothing", async () => {
        const { service, storage, prisma } = setup();
        await expect(service.add("TNT-0001", "u1", "r1", upload(TEXT), lease())).rejects.toBeInstanceOf(BadRequestException);
        expect(storage.save).not.toHaveBeenCalled();
        expect(prisma.residentDocument.create).not.toHaveBeenCalled();
    });

    it("refuses the 31st document and a missing file", async () => {
        await expect(setup({ existing: 30 }).service.add("TNT-0001", "u1", "r1", upload(PDF), lease())).rejects.toThrow(/At most 30 documents per resident/);
        await expect(setup().service.add("TNT-0001", "u1", "r1", undefined, lease())).rejects.toBeInstanceOf(BadRequestException);
    });

    it("sets the lease dates only with applyLease, in the same audit row", async () => {
        const { service, prisma, audit } = setup();
        await service.add("TNT-0001", "u1", "r1", upload(PDF), lease({ applyLease: true }));
        expect(prisma.resident.update).toHaveBeenCalledWith({ where: { id: "r1" }, data: { leaseStart: new Date("2026-01-01T00:00:00.000Z"), leaseEnd: new Date("2027-01-01T00:00:00.000Z") } });
        expect(audit.log).toHaveBeenCalledTimes(1);
        expect(audit.log.mock.calls[0]).toEqual([expect.anything(), expect.objectContaining({ changes: expect.objectContaining({ leaseStart: { from: null, to: "2026-01-01" }, leaseEnd: { from: null, to: "2027-01-01" } }) })]);
    });

    it("refuses applyLease for an owner, another kind or missing dates", async () => {
        const owner = setup({ resident: { ...TENANT, type: "owner" } });
        await expect(owner.service.add("TNT-0001", "u1", "r1", upload(PDF), lease({ applyLease: true }))).rejects.toThrow("Lease dates are only for tenants");
        const { service } = setup();
        await expect(service.add("TNT-0001", "u1", "r1", upload(PDF), lease({ kind: "QID", applyLease: true }))).rejects.toThrow("Only a lease contract");
        await expect(service.add("TNT-0001", "u1", "r1", upload(PDF), lease({ expiryDate: null, applyLease: true }))).rejects.toThrow(/issue and expiry dates/);
    });

    it("answers 404 for another company's resident", async () => {
        await expect(setup({ resident: null }).service.add("TNT-0002", "u1", "r1", upload(PDF), lease())).rejects.toBeInstanceOf(NotFoundException);
    });
});

describe("ResidentDocumentsService.read / remove", () => {
    it("writes ONE DOWNLOAD row per open, with the kind and file name only", async () => {
        const { service, audit } = setup();
        const file = await service.read("TNT-0001", "r1", "d1", true);
        expect(file).toMatchObject({ mimeType: "image/jpeg", fileName: "qid.jpg" });
        expect(audit.log).toHaveBeenCalledTimes(1);
        const [, entry] = audit.log.mock.calls[0] as unknown as [unknown, { action: string; summary: string; changes?: unknown }];
        expect(entry).toMatchObject({ action: "DOWNLOAD", summary: "Downloaded QID (qid.jpg) of Sara Ali" });
        expect(entry.changes).toBeUndefined();
    });

    it("removes the stored file after the transaction", async () => {
        const { service, storage, prisma } = setup();
        await service.remove("TNT-0001", "r1", "d1");
        expect(prisma.$transaction).toHaveBeenCalled();
        expect(storage.removeQuietly).toHaveBeenCalledWith(["residents/c1/x.jpg"]);
    });
});
