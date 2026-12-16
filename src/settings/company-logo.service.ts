/**
 * File: src/settings/company-logo.service.ts
 * Purpose: The company's logo (CORE, Step 41), printed on documents (owner report PDF). PNG or JPG, at most 1 MB, one per company;
 *          the real type comes from the bytes. A replaced / removed file is deleted after the commit. One audit row per write.
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { StorageService } from "../common/storage/storage.service.js";
import { checkUploads, MB, withSavedUploads, type UploadedFile } from "../common/storage/uploads.js";
import { PrismaService } from "../prisma/prisma.service.js";

export const MAX_LOGO_BYTES = MB;

const mimeOf = (storedName: string) => (storedName.endsWith(".png") ? "image/png" : "image/jpeg");

@Injectable()
export class CompanyLogoService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly storage: StorageService,
        private readonly audit: AuditService,
    ) { }

    // The file for the browser; no logo → 404
    async read(companyCode: string) {
        const logoFile = await this.storedName(companyCode);
        if (!logoFile) throw new NotFoundException("No logo yet");
        return { bytes: await this.storage.read(logoFile), mimeType: mimeOf(logoFile), fileName: `logo${logoFile.slice(logoFile.lastIndexOf("."))}` };
    }

    // For documents: "data:image/png;base64,…", or null (no logo, or its file is gone → print without it)
    async dataUrl(companyCode: string): Promise<string | null> {
        const logoFile = await this.storedName(companyCode);
        if (!logoFile) return null;
        try {
            return `data:${mimeOf(logoFile)};base64,${(await this.storage.read(logoFile)).toString("base64")}`;
        } catch {
            return null;
        }
    }

    async save(companyCode: string, file: UploadedFile | undefined) {
        const [checked] = checkUploads(file ? [file] : undefined, { accepted: ["image"], maxBytes: { image: MAX_LOGO_BYTES }, maxCount: 1, existing: 0, noun: "file", countLabel: "logo per company" });
        if (checked.type.ext === "webp") throw new BadRequestException("Use a PNG or JPG image");
        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        return withSavedUploads(this.storage, `company-logos/${company.id}`, [checked], ([storedName]) => this.set(company.id, storedName));
    }

    async remove(companyCode: string) {
        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true, logoFile: true } });
        if (!company.logoFile) throw new NotFoundException("No logo yet");
        return this.set(company.id, null);
    }

    // ---------- Private ----------

    private async storedName(companyCode: string) {
        return (await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { logoFile: true } })).logoFile;
    }

    private async set(companyId: string, logoFile: string | null) {
        const old = await this.prisma.$transaction(async (tx) => {
            const before = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { logoFile: true } });
            await tx.company.update({ where: { id: companyId }, data: { logoFile } });
            await this.audit.log(tx, { companyId, action: "UPDATE", entityType: AUDIT_ENTITY.setting, entityId: companyId, entityCode: "logo", summary: logoFile ? "Changed the company logo" : "Removed the company logo" });
            return before.logoFile;
        });
        if (old) await this.storage.removeQuietly([old]);
        return { ok: true };
    }
}
