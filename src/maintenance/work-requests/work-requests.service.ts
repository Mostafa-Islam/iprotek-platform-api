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
 *          - photos: at most 5, 5 MB each, real JPG / PNG / WebP by magic bytes (400) — the shared core rules in
 *            common/storage/uploads.ts; requester only, SUBMITTED
 *          - the requester follows the linked work order through a read-only summary (no work-order permission)
 *          - convert to a DLP defect (Step 36, work-requests.approve + defects.create → 403): instead of a work order, when
 *            the place is under a contractor's DLP — DefectsService.createFromRequest in the same transaction as the link
 *            (reporter = the requester, reported date = the day the request was sent, company time zone); a request is
 *            converted once, into a work order OR a defect (409). Reviewers get the DLP rule's answer on the detail
 *            ("dlp"); the requester follows the defect through a read-only summary (status, target date — no contractor)
 *          - audit log (AuditService, same transaction): sent, withdrawn, approved, REJECT (with the reason), CONVERT
 *            (to a work order or a defect)
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, WorkRequestStatus } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import type { AuditAction } from "../../generated/prisma/client.js";
import { actorCan, allowsBuilding, DataScopeService, scopeWhere, type Actor, type DataScope } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { UnitsService } from "../../locations/units/units.service.js";
import type { NewWorkRequest } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { WorkOrderDto } from "../work-orders/work-order.schema.js";
import { WorkOrdersService } from "../work-orders/work-orders.service.js";
import type { DefectFromRequestDto } from "../defects/defect.schema.js";
import { DefectsService } from "../defects/defects.service.js";
import { NotificationService } from "../../notifications/notification.service.js";
import { requestNotice, type RequestStep } from "./request-notice.js";
import { canMoveRequest, requestMoveError } from "./work-request-status.js";
import { MAX_PHOTO_BYTES, MAX_PHOTOS, type WorkRequestDto, type WorkRequestFilterDto } from "./work-request.schema.js";

// An uploaded file as multer gives it (the type lives in core: common/storage/uploads.ts)
export type UploadedPhoto = UploadedFile;

// Names read back for the list
const LIST_INCLUDE = {
    category: { select: { name: true, color: true } },
    building: { select: { name: true } },
    level: { select: { name: true } },
    unit: { select: { number: true } },
    workOrder: { select: { id: true, woNumber: true, status: true } },
    defect: { select: { id: true, defectNumber: true, status: true } }, // converted into a DLP defect (Step 36)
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
    // The defect summary the requester may follow (no contractor, notes or eligibility details)
    defect: { select: { id: true, defectNumber: true, status: true, targetDate: true, rectifiedAt: true, closedAt: true, updatedAt: true } },
} satisfies Prisma.WorkRequestInclude;

// Audit text of a request that wasn't typed into the form by its requester
const SOURCE_VERB = { OFFICE: "Sent work request", ASSISTANT: "Sent through the assistant: work request", WHATSAPP: "Sent on WhatsApp: work request" } as const;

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
        private readonly defects: DefectsService, // same module: convert to a DLP defect (Step 36)
        private readonly audit: AuditService, // core audit log
        private readonly notifications: NotificationService, // core: tells the requester (Step 44)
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
        // Reviewers who may make defects: is the place under a contractor's DLP on the day it was sent? (Step 36)
        const open = row.status === "SUBMITTED" || row.status === "APPROVED";
        const dlp =
            open && actorCan(actor, "work-requests.approve") && actorCan(actor, "defects.create")
                ? await this.defects.ruleFor(row.companyId, row, await this.defects.companyDay(companyCode, row.createdAt)).then((r) => ({ eligible: r.eligible, reason: r.reason }))
                : null;
        return { ...flatten(rest), reviewedByName: reviewedBy?.name ?? null, photos, dlp };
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

    // The office reopens a job after a low rating (Step 43, through ModuleLinks): SUBMITTED, the resident is the requester and can
    // follow it. In the caller's transaction; the caller checked the permission and the place, and retries a code clash
    async createForResident(tx: Prisma.TransactionClient, input: NewWorkRequest) {
        const used = await tx.workRequest.findMany({ where: { companyId: input.companyId }, select: { requestNumber: true } });
        const request = await tx.workRequest.create({
            data: {
                companyId: input.companyId,
                requestNumber: nextCode("WR-", 6, used.map((r) => r.requestNumber)),
                title: input.title,
                description: input.description,
                buildingId: input.buildingId,
                levelId: input.levelId,
                unitId: input.unitId,
                requestedById: input.resident?.userId ?? input.staff?.userId ?? null,
                requesterName: input.resident?.name ?? input.requesterName,
                requesterResidentId: input.resident?.id ?? null,
                requesterStaffId: input.staff?.id ?? null,
                source: input.source ?? "OFFICE",
                kind: input.kind ?? "PROBLEM",
                ...(input.photo ? { photos: { create: input.photo } } : {}),
            },
            select: { id: true, requestNumber: true },
        });
        await this.audit.log(tx, {
            companyId: input.companyId,
            action: "CREATE",
            entityType: AUDIT_ENTITY.workRequest,
            entityId: request.id,
            entityCode: request.requestNumber,
            summary: `${SOURCE_VERB[input.source ?? "OFFICE"]} ${request.requestNumber} for ${input.requesterName}: ${input.title}`,
            places: [{ buildingId: input.buildingId, unitId: input.unitId }],
        });
        return { id: request.id, code: request.requestNumber };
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
        await this.moveStatus(current, "APPROVED", { reviewedById: actor.userId, reviewedAt: new Date() }, "STATUS_CHANGE", `Approved work request ${current.requestNumber}`, { step: "approved" });
        return { ok: true };
    }

    async reject(companyCode: string, userId: string, id: string, reason: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        await this.moveStatus(current, "REJECTED", { reviewedById: actor.userId, reviewedAt: new Date(), rejectionReason: reason }, "REJECT", `Rejected work request ${current.requestNumber} — ${reason}`, { step: "rejected", reason });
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
                where: { id, status: { in: ["SUBMITTED", "APPROVED"] }, workOrderId: null, defectId: null },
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
            await this.tellRequester(tx, id, "converted");
        });
        return { workOrderId: created.id, woNumber: created.woNumber };
    }

    // Converts into a DLP defect instead (Step 36): the defect rules apply (place, category, eligibility is computed);
    // reporter = the requester, reported date = the day the request was sent. ONE transaction with the link; once only (409).
    async convertToDefect(companyCode: string, userId: string, id: string, dto: DefectFromRequestDto) {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, "defects.create")) throw new ForbiddenException("Converting a request into a defect needs the defects.create permission");
        const current = await this.findVisible(companyCode, actor, id);
        if (!canMoveRequest(current.status, "CONVERTED")) throw new ConflictException(requestMoveError(current.requestNumber, current.status, "CONVERTED"));
        const request = await this.prisma.workRequest.findUniqueOrThrow({ where: { id }, select: { createdAt: true, requesterResidentId: true, requesterStaffId: true } });

        const from = {
            source: request.requesterResidentId ? ("RESIDENT" as const) : ("STAFF" as const),
            reporterResidentId: request.requesterResidentId,
            reporterStaffId: request.requesterStaffId,
            reporterName: current.requesterName,
            reportedOn: await this.defects.companyDay(companyCode, request.createdAt),
        };
        const created = await this.defects.createFromRequest(companyCode, userId, dto, from, async (tx, defect) => {
            const linked = await tx.workRequest.updateMany({
                where: { id, status: { in: ["SUBMITTED", "APPROVED"] }, workOrderId: null, defectId: null },
                data: { status: "CONVERTED", defectId: defect.id, reviewedById: actor.userId, reviewedAt: new Date() },
            });
            if (linked.count !== 1) throw new ConflictException(`${current.requestNumber} is already converted`);
            await tx.defectActivity.create({
                data: { companyId: current.companyId, defectId: defect.id, type: "UPDATED", message: `Created from request ${current.requestNumber} (by ${current.requesterName})`, userId: actor.userId, actorName: actor.name },
            });
            await this.audit.log(tx, {
                action: "CONVERT",
                entityType: AUDIT_ENTITY.workRequest,
                entityId: id,
                entityCode: current.requestNumber,
                summary: `Converted work request ${current.requestNumber} to defect ${defect.defectNumber}`,
                changes: { status: { from: current.status, to: "CONVERTED" }, defect: { from: null, to: defect.defectNumber } },
            });
            await this.tellRequester(tx, id, "converted");
        });
        return { defectId: created.id, defectNumber: created.defectNumber };
    }

    // ---------- Photos ----------

    // Adds photos (requester, SUBMITTED). The shared core rules check them (count, real JPG / PNG / WebP by
    // magic bytes → 400, 5 MB → 413) before anything is saved; a failed insert removes the saved files again.
    async addPhotos(companyCode: string, userId: string, id: string, files: UploadedPhoto[]) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findOwnSubmitted(companyCode, actor, id, "add photos to");

        const existing = await this.prisma.workRequestPhoto.count({ where: { workRequestId: id } });
        const checked = checkUploads(files, { accepted: ["image"], maxBytes: { image: MAX_PHOTO_BYTES }, maxCount: MAX_PHOTOS, existing, noun: "photo", countLabel: "photos per request" });

        await withSavedUploads(this.storage, `work-requests/${current.companyId}`, checked, (storedNames) =>
            this.prisma.workRequestPhoto.createMany({
                data: checked.map(({ file, type, fileName }, i) => ({
                    workRequestId: id,
                    fileName,
                    storedName: storedNames[i],
                    mimeType: type.mime, // from the bytes, not from the browser
                    size: file.size,
                })),
            }),
        );
        return { ok: true, count: checked.length };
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
        tell?: { step: RequestStep; reason?: string }, // the requester hears about it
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
            if (tell) await this.tellRequester(tx, current.id, tell.step, tell.reason);
        });
    }

    // Bell, push, WhatsApp or email — as the person chose (core NotificationService), in the same transaction
    private async tellRequester(tx: Prisma.TransactionClient, id: string, step: RequestStep, reason?: string) {
        const request = await tx.workRequest.findUniqueOrThrow({ where: { id }, select: { id: true, companyId: true, requestNumber: true, title: true, requesterResidentId: true, requestedById: true } });
        const notice = requestNotice(request, step, reason);
        if (notice) await this.notifications.notify(tx, notice);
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
