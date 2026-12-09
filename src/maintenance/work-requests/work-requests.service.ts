/**
 * File: src/maintenance/work-requests/work-requests.service.ts
 * Purpose: Work requests (Maintenance module): a requester (resident or staff with a login, or an admin)
 *          reports a problem; a reviewer approves / rejects it or converts it into ONE work order.
 *          Every read and write goes through the data scope (DataScopeService):
 *          all → every request · assigned → requests in my buildings · own → requests I sent. Outside → 404.
 *          Rules:
 *          - number WR-000001 (withCodeRetry); category of type WORK_ORDER (400)
 *          - where a requester may ask: a resident → their building only (their unit or a common area);
 *            staff → their staff buildings; others → their data scope (400 otherwise)
 *          - only the requester edits / withdraws their own request, and only while SUBMITTED (403 / 409)
 *          - review (work-requests.approve): approve, reject (reason required), convert (also needs
 *            work-orders.create → 403); a request that is no longer open → 409; convert happens once —
 *            the work order is created by WorkOrdersService in the same transaction as the link
 *          - photos: at most 5, 5 MB each, real JPG / PNG / WebP by magic bytes (400); requester only, SUBMITTED
 *          - the requester follows the linked work order through a read-only summary (no work-order permission)
 *          - audit log (AuditService, same transaction): sent, withdrawn, approved, REJECT (with the reason), CONVERT
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, WorkRequestStatus } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import type { AuditAction } from "../../generated/prisma/client.js";
import { actorCan, allowsBuilding, DataScopeService, scopeWhere, type Actor, type DataScope } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { detectImageType } from "../../common/storage/image-type.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { WorkOrderDto } from "../work-orders/work-order.schema.js";
import { WorkOrdersService } from "../work-orders/work-orders.service.js";
import { canMoveRequest, requestMoveError } from "./work-request-status.js";
import { MAX_PHOTOS, type WorkRequestDto, type WorkRequestFilterDto } from "./work-request.schema.js";

// An uploaded file as multer gives it (memory storage; @types/multer isn't installed)
export type UploadedPhoto = { originalname: string; mimetype: string; size: number; buffer: Buffer };

// Names read back for the list
const LIST_INCLUDE = {
    category: { select: { name: true, color: true } },
    building: { select: { name: true } },
    level: { select: { name: true } },
    unit: { select: { number: true } },
    workOrder: { select: { id: true, woNumber: true, status: true } },
    _count: { select: { photos: true } },
} satisfies Prisma.WorkRequestInclude;

// Detail: + photos, reviewer, and the linked work order summary the requester may follow
const DETAIL_INCLUDE = {
    ...LIST_INCLUDE,
    reviewedBy: { select: { name: true } },
    photos: { orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } },
    workOrder: {
        select: { id: true, woNumber: true, status: true, startedAt: true, completedAt: true, closedAt: true, completionNotes: true, updatedAt: true },
    },
} satisfies Prisma.WorkRequestInclude;

// Who the requester is (from their login)
type Requester = {
    resident: { id: string; buildingId: string; unitId: string } | null;
    staff: { id: string; buildingIds: string[] } | null;
};

// Data scope → Prisma filter for work requests ("own" = sent by me).
// Exported for the reports (src/maintenance/reports/), which must use the same scope.
export const workRequestScopeFilter = (scope: DataScope): Prisma.WorkRequestWhereInput =>
    scopeWhere<Prisma.WorkRequestWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ userId }) => ({ requestedById: userId }),
    }) ?? {};
const scopeFilter = workRequestScopeFilter;

@Injectable()
export class WorkRequestsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core: place rules
        private readonly scopes: DataScopeService, // core: data scope
        private readonly storage: StorageService, // core: photo files
        private readonly workOrders: WorkOrdersService, // same module: convert
        private readonly audit: AuditService, // core audit log
    ) { }

    // ---------- Read ----------

    async findAll(companyCode: string, userId: string, filter: WorkRequestFilterDto) {
        const actor = await this.scopes.actor(userId);
        const search = filter.search;
        const rows = await this.prisma.workRequest.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    scopeFilter(actor.scope),
                    filter.status ? { status: { in: filter.status } } : {},
                    filter.buildingId ? { buildingId: filter.buildingId } : {},
                    filter.categoryId ? { categoryId: filter.categoryId } : {},
                    filter.priority ? { priority: filter.priority } : {},
                    search
                        ? {
                              OR: [
                                  { title: { contains: search, mode: "insensitive" } },
                                  { requestNumber: { contains: search, mode: "insensitive" } },
                                  { requesterName: { contains: search, mode: "insensitive" } },
                              ],
                          }
                        : {},
                ],
            },
            orderBy: { requestNumber: "desc" },
            include: LIST_INCLUDE,
        });
        return rows.map(flatten);
    }

    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const row = await this.prisma.workRequest.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, scopeFilter(actor.scope)] },
            include: DETAIL_INCLUDE,
        });
        if (!row) throw new NotFoundException("Work request not found");
        const { reviewedBy, photos, ...rest } = row;
        return { ...flatten(rest), reviewedByName: reviewedBy?.name ?? null, photos };
    }

    // Places this user may request work for + work-order categories (a requester has no buildings.view)
    // TODO: replace big lists in form-options with search endpoints (async pickers)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const who = await this.requesterOf(actor);
        const allowed = this.allowedBuildingIds(actor, who);
        const company = { company: { code: companyCode } };
        const inBuildings = allowed ? { buildingId: { in: allowed } } : {};

        const [buildings, levels, units, categories] = await Promise.all([
            this.prisma.building.findMany({ where: { ...company, ...(allowed ? { id: { in: allowed } } : {}) }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
            this.prisma.level.findMany({ where: { ...company, ...inBuildings }, orderBy: { sortOrder: "desc" }, select: { id: true, buildingId: true, code: true, name: true, sortOrder: true } }),
            this.prisma.unit.findMany({
                // A resident sees their own unit and the common areas only
                where: { ...company, ...inBuildings, ...(who.resident ? { OR: [{ id: who.resident.unitId }, { category: "AREA" }] } : {}) },
                orderBy: { number: "asc" },
                select: { id: true, buildingId: true, levelId: true, number: true, category: true, type: true },
            }),
            this.prisma.category.findMany({ where: { ...company, type: "WORK_ORDER" }, orderBy: { name: "asc" }, select: { id: true, name: true, color: true } }),
        ]);

        // A resident's request starts on their own unit
        const home = who.resident ? units.find((u) => u.id === who.resident!.unitId) : undefined;
        return {
            buildings,
            levels,
            units,
            categories,
            defaults: home ? { buildingId: home.buildingId, levelId: home.levelId, unitId: home.id } : null,
            requesterKind: who.resident ? "resident" : who.staff ? "staff" : "admin",
        };
    }

    // ---------- Requester ----------

    // New request (SUBMITTED) with the next WR number; the requester = the logged-in user
    async create(companyCode: string, userId: string, dto: WorkRequestDto) {
        const actor = await this.scopes.actor(userId);
        const who = await this.requesterOf(actor);
        const place = await this.assertRequestPlace(companyCode, actor, who, dto);
        await this.assertCategory(companyCode, dto.categoryId);

        return withCodeRetry(async () => {
            const used = await this.prisma.workRequest.findMany({ where: { companyId: place.companyId }, select: { requestNumber: true } });
            return this.prisma.$transaction(async (tx) => {
                const request = await tx.workRequest.create({
                    data: {
                        ...toData(dto),
                        companyId: place.companyId,
                        requestNumber: nextCode("WR-", 6, used.map((r) => r.requestNumber)),
                        buildingId: place.buildingId,
                        levelId: place.levelId,
                        unitId: place.unitId,
                        requestedById: actor.userId,
                        requesterName: actor.name,
                        requesterResidentId: who.resident?.id ?? null,
                        requesterStaffId: who.staff?.id ?? null,
                    },
                    select: { id: true, requestNumber: true },
                });
                await this.audit.log(tx, {
                    companyId: place.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.workRequest,
                    entityId: request.id,
                    entityCode: request.requestNumber,
                    summary: `Sent work request ${request.requestNumber}: ${dto.title}`,
                });
                return request;
            });
        });
    }

    // The requester edits their own request while it is SUBMITTED
    async update(companyCode: string, userId: string, id: string, dto: WorkRequestDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findOwnSubmitted(companyCode, actor, id, "edit");
        const who = await this.requesterOf(actor);
        const place = await this.assertRequestPlace(companyCode, actor, who, dto);
        await this.assertCategory(companyCode, dto.categoryId);
        await this.prisma.workRequest.update({
            where: { id: current.id },
            data: { ...toData(dto), buildingId: place.buildingId, levelId: place.levelId, unitId: place.unitId },
        });
        return { ok: true };
    }

    // The requester withdraws their own SUBMITTED request (CANCELLED, locked afterwards)
    async cancel(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findOwnSubmitted(companyCode, actor, id, "withdraw");
        await this.moveStatus(current, "CANCELLED", {}, "STATUS_CHANGE", `Withdrew work request ${current.requestNumber}`);
        return { ok: true };
    }

    // ---------- Reviewer (work-requests.approve) ----------

    async approve(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        await this.moveStatus(current, "APPROVED", { reviewedById: actor.userId, reviewedAt: new Date() }, "STATUS_CHANGE", `Approved work request ${current.requestNumber}`);
        return { ok: true };
    }

    async reject(companyCode: string, userId: string, id: string, reason: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        await this.moveStatus(current, "REJECTED", { reviewedById: actor.userId, reviewedAt: new Date(), rejectionReason: reason }, "REJECT", `Rejected work request ${current.requestNumber} — ${reason}`);
        return { ok: true };
    }

    // Creates the work order (all work-order rules + settings apply) and links both, in ONE transaction.
    // The conditional update makes a second convert (double click, two reviewers) fail with 409.
    async convert(companyCode: string, userId: string, id: string, dto: WorkOrderDto) {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, "work-orders.create")) throw new ForbiddenException("Converting a request needs the work-orders.create permission");
        const current = await this.findVisible(companyCode, actor, id);
        if (!canMoveRequest(current.status, "CONVERTED")) throw new ConflictException(requestMoveError(current.requestNumber, current.status, "CONVERTED"));

        const created = await this.workOrders.create(companyCode, userId, dto, async (tx, wo, log) => {
            const linked = await tx.workRequest.updateMany({
                where: { id, status: { in: ["SUBMITTED", "APPROVED"] }, workOrderId: null },
                data: { status: "CONVERTED", workOrderId: wo.id, reviewedById: actor.userId, reviewedAt: new Date() },
            });
            if (linked.count !== 1) throw new ConflictException(`${current.requestNumber} is already converted to a work order`);
            await log(`Created from request ${current.requestNumber} (by ${current.requesterName})`);
            await this.audit.log(tx, {
                action: "CONVERT",
                entityType: AUDIT_ENTITY.workRequest,
                entityId: id,
                entityCode: current.requestNumber,
                summary: `Converted work request ${current.requestNumber} to work order ${wo.woNumber}`,
                changes: { status: { from: current.status, to: "CONVERTED" }, workOrder: { from: null, to: wo.woNumber } },
            });
        });
        return { workOrderId: created.id, woNumber: created.woNumber };
    }

    // ---------- Photos ----------

    // Adds photos (requester, SUBMITTED). Every file must REALLY be a JPG / PNG / WebP (magic bytes) → 400.
    async addPhotos(companyCode: string, userId: string, id: string, files: UploadedPhoto[]) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findOwnSubmitted(companyCode, actor, id, "add photos to");
        if (!files?.length) throw new BadRequestException("Choose at least one photo");

        const existing = await this.prisma.workRequestPhoto.count({ where: { workRequestId: id } });
        if (existing + files.length > MAX_PHOTOS) throw new BadRequestException(`At most ${MAX_PHOTOS} photos per request (it has ${existing})`);

        // Check every file first: nothing is saved if one is wrong
        const typed = files.map((file) => {
            const type = detectImageType(file.buffer);
            if (!type) throw new BadRequestException(`"${file.originalname}" is not a JPG, PNG or WebP image`);
            return { file, type };
        });

        // Save the files, then the rows; if the database fails, remove the files again
        const saved: string[] = [];
        try {
            for (const { file, type } of typed) {
                const storedName = await this.storage.save(`work-requests/${current.companyId}`, file.buffer, type.ext);
                saved.push(storedName);
            }
            await this.prisma.workRequestPhoto.createMany({
                data: typed.map(({ file, type }, i) => ({
                    workRequestId: id,
                    fileName: file.originalname.slice(0, 200),
                    storedName: saved[i],
                    mimeType: type.mime, // from the bytes, not from the browser
                    size: file.size,
                })),
            });
        } catch (e) {
            await Promise.all(saved.map((name) => this.storage.remove(name)));
            throw e;
        }
        return { ok: true, count: typed.length };
    }

    // Removes one photo (requester, SUBMITTED)
    async removePhoto(companyCode: string, userId: string, id: string, photoId: string) {
        const actor = await this.scopes.actor(userId);
        await this.findOwnSubmitted(companyCode, actor, id, "remove photos from");
        const photo = await this.prisma.workRequestPhoto.findFirst({ where: { id: photoId, workRequestId: id }, select: { id: true, storedName: true } });
        if (!photo) throw new NotFoundException("Photo not found");
        await this.prisma.workRequestPhoto.delete({ where: { id: photo.id } });
        await this.storage.remove(photo.storedName);
        return { ok: true };
    }

    // The file of one photo (anyone who can see the request)
    async readPhoto(companyCode: string, userId: string, id: string, photoId: string) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        const photo = await this.prisma.workRequestPhoto.findFirst({ where: { id: photoId, workRequestId: id } });
        if (!photo) throw new NotFoundException("Photo not found");
        return { bytes: await this.storage.read(photo.storedName), mimeType: photo.mimeType, fileName: photo.fileName };
    }

    // ---------- Private helpers ----------

    // Request of this company inside the user's scope → 404 otherwise
    private async findVisible(companyCode: string, actor: Actor, id: string) {
        const row = await this.prisma.workRequest.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, scopeFilter(actor.scope)] },
            select: { id: true, companyId: true, requestNumber: true, status: true, requestedById: true, requesterName: true },
        });
        if (!row) throw new NotFoundException("Work request not found");
        return row;
    }

    // Only the requester (403), only while SUBMITTED (409)
    private async findOwnSubmitted(companyCode: string, actor: Actor, id: string, action: string) {
        const current = await this.findVisible(companyCode, actor, id);
        if (current.requestedById !== actor.userId) throw new ForbiddenException(`Only the person who sent ${current.requestNumber} can ${action} it`);
        if (current.status !== "SUBMITTED") {
            throw new ConflictException(
                action === "withdraw"
                    ? requestMoveError(current.requestNumber, current.status, "CANCELLED")
                    : `Only submitted requests can be changed — ${current.requestNumber} is ${current.status.toLowerCase()}`,
            );
        }
        return current;
    }

    // Status change along the flow; the WHERE on the old status stops two people changing it at once (409)
    // The audit row (action + summary) is written in the same transaction
    private async moveStatus(
        current: { id: string; requestNumber: string; status: WorkRequestStatus },
        to: WorkRequestStatus,
        data: Prisma.WorkRequestUncheckedUpdateManyInput,
        action: AuditAction,
        summary: string,
    ) {
        if (!canMoveRequest(current.status, to)) throw new ConflictException(requestMoveError(current.requestNumber, current.status, to));
        await this.prisma.$transaction(async (tx) => {
            const changed = await tx.workRequest.updateMany({ where: { id: current.id, status: current.status }, data: { ...data, status: to } });
            if (changed.count !== 1) throw new ConflictException(`${current.requestNumber} was just changed by someone else — reload and try again`);
            await this.audit.log(tx, {
                action,
                entityType: AUDIT_ENTITY.workRequest,
                entityId: current.id,
                entityCode: current.requestNumber,
                summary,
                changes: { status: { from: current.status, to } },
            });
        });
        // TODO (notifications): tell the requester (approved / rejected with the reason / converted)
    }

    // Is the login a resident or a staff member? (ACTIVE records only)
    private async requesterOf(actor: Actor): Promise<Requester> {
        const [resident, staff] = await Promise.all([
            this.prisma.resident.findFirst({ where: { userId: actor.userId, status: "ACTIVE" }, select: { id: true, buildingId: true, unitId: true } }),
            this.prisma.staff.findFirst({ where: { userId: actor.userId, status: "ACTIVE" }, select: { id: true, buildings: { select: { id: true } } } }),
        ]);
        return { resident, staff: staff && { id: staff.id, buildingIds: staff.buildings.map((b) => b.id) } };
    }

    // Buildings this user may request work for (null = any building of the company)
    private allowedBuildingIds(actor: Actor, who: Requester): string[] | null {
        if (who.resident) return [who.resident.buildingId];
        if (who.staff?.buildingIds.length) return who.staff.buildingIds;
        if (actor.scope.kind === "assigned") return actor.scope.buildingIds;
        return null;
    }

    // Place from the BODY: a real place of the company (assertPlace) that this requester may use (400)
    private async assertRequestPlace(companyCode: string, actor: Actor, who: Requester, dto: WorkRequestDto) {
        const place = await this.units.assertPlace(companyCode, dto);
        const allowed = this.allowedBuildingIds(actor, who);
        if ((allowed && !allowed.includes(place.buildingId)) || !allowsBuilding(actor.scope, place.buildingId)) {
            throw new BadRequestException(who.resident ? "You can only request work for your own building" : "You can only request work for your buildings");
        }
        // A resident: their own unit or a common area of the building
        if (who.resident && place.unitId && place.unitId !== who.resident.unitId) {
            const unit = await this.prisma.unit.findUnique({ where: { id: place.unitId }, select: { category: true } });
            if (unit?.category !== "AREA") throw new BadRequestException("Choose your own unit or a common area");
        }
        return place;
    }

    // Category from the BODY must be a WORK_ORDER category of the company → 400
    private async assertCategory(companyCode: string, categoryId?: string | null) {
        if (!categoryId) return;
        const category = await this.prisma.category.findFirst({ where: { id: categoryId, company: { code: companyCode } }, select: { type: true } });
        if (category?.type !== "WORK_ORDER") throw new BadRequestException("Select a work-order category");
    }
}

// Body → database fields (empty → null)
function toData(dto: WorkRequestDto) {
    return { title: dto.title, description: dto.description, categoryId: dto.categoryId || null, priority: dto.priority ?? null };
}

// Flat shape for the front end
function flatten<T extends Prisma.WorkRequestGetPayload<{ include: typeof LIST_INCLUDE }>>(row: T) {
    const { category, building, level, unit, _count, ...r } = row;
    return {
        ...r,
        categoryName: category?.name ?? null,
        categoryColor: category?.color ?? null,
        buildingName: building.name,
        levelName: level?.name ?? null,
        unitNumber: unit?.number ?? null,
        photoCount: _count.photos,
    };
}
