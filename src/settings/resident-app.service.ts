/**
 * File: src/settings/resident-app.service.ts
 * Purpose: The look of the installable resident app (CORE, Step 44): name, colour and icon per company.
 *          - the icon: a square PNG, 192 to 1024 pixels, at most 1 MB (checked by its bytes: phones cut and scale it themselves)
 *          - brand() / icon() are public: a phone reads the app's manifest and icon without a login. The address has a random key
 *            (Company.brandKey), not the company code, so nobody can list our customers; they give only what is on the app's icon
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { StorageService } from "../common/storage/storage.service.js";
import { checkUploads, MB, withSavedUploads, type UploadedFile } from "../common/storage/uploads.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { isReadable } from "./app-color.js";
import { pngSize } from "./png-size.js";
import { SettingsService } from "./settings.service.js";

export const MAX_ICON_BYTES = MB;

@Injectable()
export class ResidentAppService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly storage: StorageService,
        private readonly audit: AuditService,
        private readonly settings: SettingsService,
    ) { }

    async read(companyCode: string) {
        const c = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { brandKey: true, appColor: true, appIconFile: true } });
        return { key: c.brandKey, color: c.appColor, hasIcon: !!c.appIconFile, version: c.appIconFile ? c.appIconFile.slice(-12, -4) : null };
    }

    async saveColor(companyCode: string, color: string | null) {
        const c = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true, appColor: true } });
        if (c.appColor === color) return { ok: true };
        if (color && !isReadable(color)) throw new BadRequestException("This colour is too light for white text — choose a darker one");
        await this.prisma.$transaction(async (tx) => {
            await tx.company.update({ where: { id: c.id }, data: { appColor: color } });
            await this.log(tx, c.id, `Changed the colour of the resident app`, { appColor: { from: c.appColor, to: color } });
        });
        return { ok: true };
    }

    async saveIcon(companyCode: string, file: UploadedFile | undefined) {
        const [checked] = checkUploads(file ? [file] : undefined, { accepted: ["image"], maxBytes: { image: MAX_ICON_BYTES }, maxCount: 1, existing: 0, noun: "file", countLabel: "icon" });
        const size = checked.type.ext === "png" ? pngSize(checked.file.buffer) : null;
        if (!size || size.width !== size.height || size.width < 192 || size.width > 1024) throw new BadRequestException("Use a square PNG image, from 192 × 192 to 1024 × 1024 pixels");
        const { id } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        return withSavedUploads(this.storage, `app-icons/${id}`, [checked], ([stored]) => this.setIcon(id, stored));
    }

    async removeIcon(companyCode: string) {
        const { id } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        return this.setIcon(id, null);
    }

    // ---------- Public (by the random key) ----------

    async brand(key: string) {
        const c = await this.byKey(key);
        const { companyDisplayName } = await this.settings.getSetting(c.code, "general");
        const size = c.appIconFile ? pngSize(await this.storage.read(c.appIconFile).catch(() => Buffer.alloc(0))) : null;
        return { name: companyDisplayName || c.name, color: c.appColor, iconSize: size?.width ?? null };
    }

    async icon(key: string) {
        const c = await this.byKey(key);
        if (!c.appIconFile) throw new NotFoundException("No icon");
        return { bytes: await this.storage.read(c.appIconFile), mimeType: "image/png", fileName: "icon.png" };
    }

    // ---------- Private ----------

    private async byKey(key: string) {
        const c = /^[0-9a-f-]{36}$/i.test(key) ? await this.prisma.company.findFirst({ where: { brandKey: key, status: "ACTIVE" }, select: { code: true, name: true, appColor: true, appIconFile: true } }) : null;
        if (!c) throw new NotFoundException("Not found");
        return c;
    }

    private async setIcon(companyId: string, stored: string | null) {
        const old = await this.prisma.$transaction(async (tx) => {
            const before = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { appIconFile: true } });
            await tx.company.update({ where: { id: companyId }, data: { appIconFile: stored } });
            await this.log(tx, companyId, stored ? "Changed the icon of the resident app" : "Removed the icon of the resident app");
            return before.appIconFile;
        });
        if (old) await this.storage.removeQuietly([old]);
        return { ok: true };
    }

    private log(tx: Parameters<AuditService["log"]>[0], companyId: string, summary: string, changes?: Record<string, { from: unknown; to: unknown }>) {
        return this.audit.log(tx, { companyId, action: "UPDATE", entityType: AUDIT_ENTITY.setting, entityId: companyId, entityCode: "resident-app", summary, changes });
    }
}
