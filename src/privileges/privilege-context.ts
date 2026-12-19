/**
 * File: src/privileges/privilege-context.ts
 * Purpose: Small things shared by the Privileges module (Step 44): the company's clock, date columns, the data scope of cards and
 *          classes, and the image rules. Tiers, partners and offers are company-wide reference data (no scope).
 *          - cards: assigned = residents of my buildings · classes: assigned = classes of my buildings (+ company-wide ones, read only)
 */
import { BadRequestException } from "@nestjs/common";
import { scopeWhere, type DataScope } from "../auth/data-scope.js";
import { localDay } from "../common/slots/slot-rules.js";
import { checkUploads, MB, type UploadedFile } from "../common/storage/uploads.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { SettingsService } from "../settings/settings.service.js";

export type Tx = Prisma.TransactionClient;
export type Clock = { companyId: string; companyName: string; tz: string; now: Date; today: string };

export async function privilegeClock(prisma: PrismaService, settings: SettingsService, companyCode: string, now = new Date()): Promise<Clock> {
    const company = await prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true, name: true } });
    const general = await settings.getSetting(companyCode, "general");
    return { companyId: company.id, companyName: general.companyDisplayName || company.name, tz: general.timezone, now, today: localDay(now, general.timezone) };
}

export const toDay = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
export const day = (d: Date) => d.toISOString().slice(0, 10);
export const dayOrNull = (d: Date | null) => (d ? day(d) : null);
export const toNum = (d: { toString(): string } | null | undefined) => (d === null || d === undefined ? null : Number(d.toString()));

export const cardScope = (scope: DataScope): Prisma.PrivilegeCardWhereInput =>
    scopeWhere<Prisma.PrivilegeCardWhereInput>(scope, { byBuildings: (ids) => ({ buildingId: { in: ids } }), byOwn: () => ({ id: { in: [] } }) }) ?? {};

export const classScope = (scope: DataScope): Prisma.CommunityClassWhereInput =>
    scopeWhere<Prisma.CommunityClassWhereInput>(scope, { byBuildings: (ids) => ({ OR: [{ buildingId: null }, { buildingId: { in: ids } }] }), byOwn: () => ({ id: { in: [] } }) }) ?? {};

// "assigned": only classes of my own buildings may be changed
export const canEditClass = (scope: DataScope, buildingId: string | null) => scope.kind === "all" || (scope.kind === "assigned" && buildingId !== null && scope.buildingIds.includes(buildingId));

// One logo / offer picture
export const checkPicture = (file: UploadedFile | undefined) => checkUploads(file ? [file] : undefined, { accepted: ["image"], maxBytes: { image: 3 * MB }, maxCount: 1, existing: 0, noun: "photo", countLabel: "image" })[0];
export const MAX_PICTURE_BYTES = 3 * MB;

// Tier ids from a body → all of this company
export async function assertTiers(prisma: PrismaService, companyId: string, ids: string[]) {
    if (ids.length && (await prisma.privilegeTier.count({ where: { companyId, id: { in: ids } } })) !== new Set(ids).size) throw new BadRequestException("Choose card tiers of the list");
}
