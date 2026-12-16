/**
 * File: src/communication/communication-context.ts
 * Purpose: Small things every part of the Communication module needs (Step 42): the company (id, display name, phone for emails),
 *          its clock (time zone, today), and the cover image rule of announcements and events (1 image, 5 MB, real type by bytes).
 */
import { Injectable } from "@nestjs/common";
import { checkUploads, MB, type UploadedFile } from "../common/storage/uploads.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";

export type CompanyContext = { id: string; code: string; name: string; phone: string | null; hasLogo: boolean; tz: string; today: string };

@Injectable()
export class CommunicationContext {
    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService,
    ) { }

    async company(code: string, now = new Date()): Promise<CompanyContext> {
        const c = await this.prisma.company.findUniqueOrThrow({ where: { code }, select: { id: true, name: true, phone: true, logoFile: true } });
        const { timezone, companyDisplayName } = await this.settings.getSetting(code, "general");
        const today = plainDate(await this.settings.companyToday(code, now));
        return { id: c.id, code, name: companyDisplayName || c.name, phone: c.phone, hasLogo: !!c.logoFile, tz: timezone, today };
    }
}

// ---------- Dates ----------

// Date column ↔ "YYYY-MM-DD"
export const plainDate = (d: Date) => d.toISOString().slice(0, 10);
export const toDateCol = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

// "20 Dec 2026, 18:00" in the company time zone (emails, audit)
export const instantText = (at: Date, timeZone: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

// ---------- Cover image ----------

export const MAX_IMAGE_BYTES = 5 * MB;

export const checkCover = (file: UploadedFile | undefined) =>
    checkUploads(file ? [file] : undefined, { accepted: ["image"], maxBytes: { image: MAX_IMAGE_BYTES }, maxCount: 1, existing: 0, noun: "photo", countLabel: "cover image" })[0];
