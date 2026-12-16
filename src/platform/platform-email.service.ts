/**
 * File: src/platform/platform-email.service.ts
 * Purpose: "Send test email" of the Super Admin portal (Step 41, Platform Owner only): goes through the company's outbox with its
 *          sender name and reply-to, so it checks the whole way. The job sends it within a minute; the company sees it in its
 *          Email log.
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import { EmailService } from "../email/email.service.js";
import { testEmail } from "../email/templates/test-email.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import type { TestEmailDto } from "./platform.schema.js";

@Injectable()
export class PlatformEmailService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService,
        private readonly emails: EmailService,
    ) { }

    async sendTest(userId: string, companyId: string, dto: TestEmailDto) {
        const company = await this.prisma.company.findUnique({ where: { id: companyId }, select: { id: true, code: true, name: true } });
        if (!company) throw new NotFoundException("Company not found");
        const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
        const { companyDisplayName } = await this.settings.getSetting(company.code, "general");
        const text = testEmail({ company: companyDisplayName || company.name, sentBy: user.name });
        const { id } = await this.prisma.$transaction((tx) =>
            this.emails.queue(tx, { companyId, buildingId: null, type: "test", to: dto.to, ...text, createdBy: { id: userId, name: `${user.name} (iProtek)` } }),
        );
        return { ok: true, id };
    }
}
