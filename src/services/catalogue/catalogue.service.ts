/**
 * File: src/services/catalogue/catalogue.service.ts
 * Purpose: The service catalogue (Step 43, #25): SVC-0001, name, category, image, price (QAR or free), length, hours, places per slot,
 *          notice / days ahead / cancel cut-off, who may order, approval, the buildings it is offered in (none = all).
 *          - name unique among the company's services (409); a service with requests can't be deleted (409 → deactivate it)
 *          - changes never touch requests already made (they keep their time and price)
 *          - one image (5 MB, real type by the bytes), served through the API only; the old file is removed after the commit
 *          - slots(): the free / full cells of 1–7 days, also used for residents (never who ordered)
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, MB, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { addDays, zonedMidnight } from "../../common/time-zone.js";
import type { Prisma, Service } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { serviceCells } from "../requests/service-rules.js";
import { USES_SLOT } from "../requests/service-request-status.js";
import { canEditService, serviceClock, serviceScope, toNum } from "../service-scope.js";
import type { ServiceDto, ServiceFilterDto, SlotsDto } from "./service.schema.js";

const IMAGE_BYTES = 5 * MB;

const INCLUDE = { buildings: { select: { id: true, name: true }, orderBy: { name: "asc" } } } satisfies Prisma.ServiceInclude;
type ServiceRow = Prisma.ServiceGetPayload<{ include: typeof INCLUDE }>;

// What the office sees (no stored file name)
export const toService = ({ imageStored, imageName: _n, imageMime: _m, companyId: _c, createdById: _b, price, ...s }: ServiceRow) => ({ ...s, price: toNum(price), hasImage: !!imageStored });

@Injectable()
export class CatalogueService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly audit: AuditService,
        private readonly settings: SettingsService,
        private readonly storage: StorageService,
    ) { }

    // ---------- Read ----------

    async findAll(companyCode: string, userId: string, f: ServiceFilterDto) {
        const actor = await this.scopes.actor(userId);
        const text = f.search ? { contains: f.search, mode: "insensitive" as const } : null;
        const rows = await this.prisma.service.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    serviceScope(actor.scope),
                    f.category ? { category: f.category } : {},
                    f.status ? { status: f.status } : {},
                    text ? { OR: [{ name: text }, { nameAr: text }, { code: text }] } : {},
                ],
            },
            orderBy: [{ status: "asc" }, { name: "asc" }],
            include: { ...INCLUDE, _count: { select: { requests: true } } },
        });
        return rows.map(({ _count, ...s }) => ({ ...toService(s), requestCount: _count.requests, canEdit: canEditService(actor.scope, s.buildings.map((b) => b.id)) }));
    }

    // Buildings for the form (a scoped user: their own)
    async formOptions(companyCode: string, userId: string) {
        const { scope } = await this.scopes.actor(userId);
        const buildings = await this.prisma.building.findMany({ where: { company: { code: companyCode }, ...(scope.kind === "assigned" ? { id: { in: scope.buildingIds } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } });
        return { buildings, allBuildings: scope.kind !== "assigned" };
    }

    async slots(companyCode: string, userId: string, id: string, dto: SlotsDto) {
        const actor = await this.scopes.actor(userId);
        return this.slotsOf(companyCode, await this.findVisible(companyCode, actor, id), dto);
    }

    // Free / full / past cells per day
    async slotsOf(companyCode: string, service: Service, dto: SlotsDto) {
        const clock = await serviceClock(this.settings, companyCode);
        const from = dto.from ?? clock.today;
        const taken = await this.prisma.serviceRequest.findMany({
            where: { serviceId: service.id, status: { in: USES_SLOT }, startsAt: { lt: zonedMidnight(addDays(from, dto.days), clock.tz) }, endsAt: { gt: zonedMidnight(from, clock.tz) } },
            select: { startsAt: true, endsAt: true },
        });
        return {
            today: clock.today,
            lastDay: addDays(clock.today, service.maxAdvanceDays),
            days: Array.from({ length: dto.days }, (_, i) => addDays(from, i)).map((date) => ({ date, cells: serviceCells(service, date, clock, taken) })),
        };
    }

    async image(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        return this.imageOf(await this.findVisible(companyCode, actor, id));
    }

    async imageOf(s: Service) {
        if (!s.imageStored) throw new NotFoundException("Image not found");
        return { bytes: await this.storage.read(s.imageStored), mimeType: s.imageMime!, fileName: s.imageName! };
    }

    // ---------- Write ----------

    async create(companyCode: string, userId: string, dto: ServiceDto) {
        const actor = await this.scopes.actor(userId);
        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        await this.assertBuildings(company.id, actor, dto.buildingIds);
        await this.assertNameFree(company.id, dto.name);
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const used = await tx.service.findMany({ where: { companyId: company.id }, select: { code: true } });
                const s = await tx.service.create({
                    data: { ...toData(dto), companyId: company.id, code: nextCode("SVC-", 4, used.map((x) => x.code)), createdById: actor.userId, buildings: { connect: dto.buildingIds.map((id) => ({ id })) } },
                    select: { id: true, code: true },
                });
                await this.log(tx, "CREATE", s, `Added service ${s.code}: ${dto.name}`);
                return s;
            }),
        );
    }

    async update(companyCode: string, userId: string, id: string, dto: ServiceDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findEditable(companyCode, actor, id);
        await this.assertBuildings(current.companyId, actor, dto.buildingIds);
        await this.assertNameFree(current.companyId, dto.name, id);
        const data = toData(dto);
        const changes = diffChanges({ ...current, price: toNum(current.price), openingHours: JSON.stringify(current.openingHours) }, { ...data, openingHours: JSON.stringify(dto.openingHours) });
        const before = current.buildings.map((b) => b.id).sort().join();
        if (before !== [...dto.buildingIds].sort().join()) changes.buildings = { from: `${current.buildings.length || "all"}`, to: `${dto.buildingIds.length || "all"}` };
        if (Object.keys(changes).length === 0) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.service.update({ where: { id }, data: { ...data, buildings: { set: dto.buildingIds.map((b) => ({ id: b })) } } });
            await this.log(tx, "UPDATE", current, `Edited service ${current.code}`, changes);
        });
        return { ok: true };
    }

    async remove(companyCode: string, userId: string, id: string) {
        const current = await this.findEditable(companyCode, await this.scopes.actor(userId), id);
        const requests = await this.prisma.serviceRequest.count({ where: { serviceId: id } });
        if (requests > 0) throw new ConflictException(`${current.name} has ${requests} request(s) — deactivate it instead of deleting`);
        await this.prisma.$transaction(async (tx) => {
            await tx.service.delete({ where: { id } });
            await this.log(tx, "DELETE", current, `Deleted service ${current.code}: ${current.name}`);
        });
        if (current.imageStored) await this.storage.removeQuietly([current.imageStored]);
        return { ok: true };
    }

    async setImage(companyCode: string, userId: string, id: string, file: UploadedFile | undefined) {
        const current = await this.findEditable(companyCode, await this.scopes.actor(userId), id);
        const checked = checkUploads(file ? [file] : undefined, { accepted: ["image"], maxBytes: { image: IMAGE_BYTES }, maxCount: 1, existing: 0, noun: "photo", countLabel: "image per service" });
        await withSavedUploads(this.storage, `services/${current.companyId}`, checked, ([stored]) => this.saveImage(current, { imageStored: stored, imageName: checked[0].fileName, imageMime: checked[0].type.mime }));
        if (current.imageStored) await this.storage.removeQuietly([current.imageStored]);
        return { ok: true };
    }

    async removeImage(companyCode: string, userId: string, id: string) {
        const current = await this.findEditable(companyCode, await this.scopes.actor(userId), id);
        if (!current.imageStored) return { ok: true };
        await this.saveImage(current, { imageStored: null, imageName: null, imageMime: null });
        await this.storage.removeQuietly([current.imageStored]);
        return { ok: true };
    }

    // ---------- Private ----------

    private saveImage(s: ServiceRow, data: { imageStored: string | null; imageName: string | null; imageMime: string | null }) {
        return this.prisma.$transaction(async (tx) => {
            await tx.service.update({ where: { id: s.id }, data });
            await this.log(tx, "UPDATE", s, data.imageStored ? `Changed the image of ${s.code}` : `Removed the image of ${s.code}`, { image: { from: s.imageName, to: data.imageName } });
        });
    }

    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<ServiceRow> {
        const s = await this.prisma.service.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, serviceScope(actor.scope)] }, include: INCLUDE });
        if (!s) throw new NotFoundException("Service not found");
        return s;
    }

    private async findEditable(companyCode: string, actor: Actor, id: string) {
        const s = await this.findVisible(companyCode, actor, id);
        if (!canEditService(actor.scope, s.buildings.map((b) => b.id))) throw new ForbiddenException("This service is also offered outside your buildings — ask an administrator to change it");
        return s;
    }

    private async assertBuildings(companyId: string, actor: Actor, ids: string[]) {
        if (!canEditService(actor.scope, ids)) throw new BadRequestException("Choose one or more of your own buildings");
        const found = await this.prisma.building.count({ where: { id: { in: ids }, companyId } });
        if (found !== new Set(ids).size) throw new BadRequestException("Choose buildings of your company");
    }

    private async assertNameFree(companyId: string, name: string, exceptId?: string) {
        const other = await this.prisma.service.findFirst({ where: { companyId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { code: true } });
        if (other) throw new ConflictException(`A service with this name exists already (${other.code})`);
    }

    private log(tx: Prisma.TransactionClient, action: "CREATE" | "UPDATE" | "DELETE", s: { id: string; code: string }, summary: string, changes?: ReturnType<typeof diffChanges>) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.service, entityId: s.id, entityCode: s.code, summary, changes });
    }
}

// Body → columns (empty → null; the buildings are a relation)
function toData({ buildingIds: _b, nameAr, description, price, openingHours, ...dto }: ServiceDto) {
    return { ...dto, nameAr: nameAr || null, description: description || null, price: price ?? null, openingHours: openingHours as Prisma.InputJsonValue };
}
