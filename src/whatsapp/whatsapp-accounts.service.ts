/**
 * File: src/whatsapp/whatsapp-accounts.service.ts
 * Purpose: The WhatsApp set-up of one company (Step 44): settings + encrypted keys → the provider and its account; and the people behind a
 *          phone number — always read again from the database, so somebody who moved out is a stranger from the next message on.
 */
import { Injectable } from "@nestjs/common";
import { MetaCloudProvider, FakeWhatsAppProvider } from "../integrations/whatsapp/meta-cloud.provider.js";
import { demoSafe } from "../common/demo-mode.js";
import type { WhatsAppAccount, WhatsAppProvider } from "../integrations/whatsapp/whatsapp-provider.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { homesOfResidents, type ResidentHome } from "../residents/resident-home.js";
import { SecretsService } from "../secrets/secrets.service.js";
import type { SettingValue } from "../settings/settings.registry.js";
import { SettingsService } from "../settings/settings.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";

export type Company = { id: string; code: string; name: string };
export type Account = { company: Company; settings: SettingValue<"whatsapp">; provider: WhatsAppProvider; account: WhatsAppAccount };
export type Person =
    | { kind: "resident"; homes: ResidentHome[]; userId: string | null; permissions: string[] | null; name: string; locale: "en" | "ar" | null }
    | { kind: "staff"; id: string; userId: string | null; name: string; buildingIds: string[] }
    | { kind: "unknown" };

@Injectable()
export class WhatsAppAccountsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService,
        private readonly secrets: SecretsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly meta: MetaCloudProvider,
        private readonly fake: FakeWhatsAppProvider,
    ) { }

    // null = the module is off, switched off in the settings, or not set up
    async open(companyCode: string): Promise<Account | null> {
        const company = await this.prisma.company.findFirst({ where: { code: companyCode, status: "ACTIVE" }, select: { id: true, code: true, name: true } });
        if (!company || !(await this.subscriptions.hasModule(companyCode, "whatsapp"))) return null;
        // Demo environment: always the fake provider, nothing reaches Meta (Step 45)
        const settings = demoSafe(await this.settings.getSetting(companyCode, "whatsapp"));
        if (!settings.enabled) return null;
        const { companyDisplayName } = await this.settings.getSetting(companyCode, "general");
        const named = { ...company, name: companyDisplayName || company.name };
        if (settings.provider === "fake") return { company: named, settings, provider: this.fake, account: { phoneNumberId: settings.phoneNumberId || "fake", accessToken: "fake" } };
        const accessToken = await this.secrets.read(company.id, "whatsapp.accessToken");
        return accessToken && settings.phoneNumberId ? { company: named, settings, provider: this.meta, account: { phoneNumberId: settings.phoneNumberId, accessToken } } : null;
    }

    // Residents first (they may also work here). The same number can belong to several records: a family, or a resident with two units
    async personOf(companyId: string, phone: string): Promise<Person> {
        const residents = await this.prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "Resident" WHERE "companyId" = ${companyId} AND "status" = 'ACTIVE' AND regexp_replace("phone", '[^0-9+]', '', 'g') = ${phone}`;
        const homes = await homesOfResidents(this.prisma, companyId, residents.map((r) => r.id));
        if (homes.length) {
            // The login of one of these records (first one that works)
            const users = await this.prisma.user.findMany({ where: { companyId, id: { in: homes.flatMap((h) => h.userId ?? []) }, status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, locale: true, role: { select: { enabled: true, permissions: true } } } });
            const user = users.at(0);
            return { kind: "resident", homes, userId: user?.id ?? null, permissions: user ? (user.role?.enabled ? user.role.permissions : []) : null, name: homes[0].name, locale: user?.locale === "ar" || user?.locale === "en" ? user.locale : null };
        }
        const staff = await this.prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "Staff" WHERE "companyId" = ${companyId} AND "status" = 'ACTIVE' AND regexp_replace("phone", '[^0-9+]', '', 'g') = ${phone} ORDER BY "createdAt" LIMIT 1`;
        if (!staff.length) return { kind: "unknown" };
        const s = await this.prisma.staff.findUniqueOrThrow({ where: { id: staff[0].id }, select: { id: true, name: true, userId: true, buildings: { select: { id: true } } } });
        return { kind: "staff", id: s.id, userId: s.userId, name: s.name, buildingIds: s.buildings.map((b) => b.id) };
    }
}
