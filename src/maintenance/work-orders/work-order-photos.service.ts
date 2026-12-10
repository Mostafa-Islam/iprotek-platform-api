/**
 * File: src/maintenance/work-orders/work-order-photos.service.ts
 * Purpose: Before / after / other photos of a work order (Maintenance module). Every route goes through the
 *          work-order data scope (all / assigned buildings / own = assigned to my staff record → 404 outside).
 *          Rules:
 *          - add (work-orders.edit, checked by the route): only while OPEN / IN_PROGRESS / ON_HOLD (409),
 *            at most 10 per work order, 5 MB each, real JPG / PNG / WebP by magic bytes — the shared core
 *            rules (common/storage/uploads.ts); files go through StorageService (work-orders/<company id>/…)
 *          - delete: the person who uploaded it or someone with work-orders.edit (403), only while open (409);
 *            the stored file is removed AFTER the transaction commits
 *          - read: a photo of the work order, or a photo of the work request it was converted from
 *            ("From request", read-only) — so a technician sees them without work-request access
 *          - timeline row ("Added 2 after photo(s)") + ONE audit row (UPDATE on the work order, file names
 *            only — never file content) in the same transaction as the change
 *          The "after photo required to complete" setting is checked by WorkOrdersService.changeStatus.
 */
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, WorkOrderPhotoKind } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { MAX_WORK_ORDER_PHOTO_BYTES, MAX_WORK_ORDER_PHOTOS } from "./work-order.schema.js";
import { OPEN_STATUSES, STATUS_LABEL } from "./work-order-status.js";
import { workOrderScopeFilter } from "./work-orders.service.js";

// "after" in "Added 2 after photo(s)"; OTHER has no word ("Added 2 photo(s)")
const KIND_WORD: Record<WorkOrderPhotoKind, string> = { BEFORE: "before ", AFTER: "after ", OTHER: "" };

// What the rules need to know about the work order
const PHOTO_WO_SELECT = { id: true, companyId: true, woNumber: true, status: true } satisfies Prisma.WorkOrderSelect;
type PhotoWorkOrder = Prisma.WorkOrderGetPayload<{ select: typeof PHOTO_WO_SELECT }>;

@Injectable()
export class WorkOrderPhotosService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly storage: StorageService, // core: files
        private readonly audit: AuditService, // core audit log
    ) { }

    // Adds photos of one kind. All files are checked first (400 / 413); a failed insert removes the files again.
    async add(companyCode: string, userId: string, id: string, kind: WorkOrderPhotoKind, files: UploadedFile[]) {
        const actor = await this.scopes.actor(userId);
        const wo = await this.findVisible(companyCode, actor, id);
        this.assertOpen(wo, "added to");

        const existing = await this.prisma.workOrderPhoto.count({ where: { workOrderId: id } });
        const checked = checkUploads(files, {
            accepted: ["image"],
            maxBytes: { image: MAX_WORK_ORDER_PHOTO_BYTES },
            maxCount: MAX_WORK_ORDER_PHOTOS,
            existing,
            noun: "photo",
            countLabel: "photos per work order",
        });
        const what = `${checked.length} ${KIND_WORD[kind]}photo(s)`;

        await withSavedUploads(this.storage, `work-orders/${wo.companyId}`, checked, (storedNames) =>
            this.prisma.$transaction(async (tx) => {
                await tx.workOrderPhoto.createMany({
                    data: checked.map(({ file, type, fileName }, i) => ({
                        companyId: wo.companyId,
                        workOrderId: id,
                        kind,
                        fileName,
                        storedName: storedNames[i],
                        mimeType: type.mime, // from the bytes, not from the browser
                        size: file.size,
                        uploadedById: actor.userId,
                        uploadedByName: actor.name,
                    })),
                });
                await this.timeline(tx, id, actor, `Added ${what}`);
                await this.audit.log(tx, {
                    action: "UPDATE",
                    entityType: AUDIT_ENTITY.workOrder,
                    entityId: id,
                    entityCode: wo.woNumber,
                    summary: `${wo.woNumber}: added ${what}`,
                    changes: { photos: { from: null, to: checked.map((c) => c.fileName).join(", ") } },
                });
            }),
        );
        return { ok: true, count: checked.length };
    }

    // Removes one photo: the uploader or work-orders.edit (403), only while the work order is open (409)
    async remove(companyCode: string, userId: string, id: string, photoId: string) {
        const actor = await this.scopes.actor(userId);
        const wo = await this.findVisible(companyCode, actor, id);
        const photo = await this.prisma.workOrderPhoto.findFirst({ where: { id: photoId, workOrderId: id }, select: { id: true, kind: true, fileName: true, storedName: true, uploadedById: true } });
        if (!photo) throw new NotFoundException("Photo not found");
        if (photo.uploadedById !== actor.userId && !actorCan(actor, "work-orders.edit")) {
            throw new ForbiddenException("Only the person who added this photo or someone who can edit work orders can delete it");
        }
        this.assertOpen(wo, "removed from");

        await this.prisma.$transaction(async (tx) => {
            await tx.workOrderPhoto.delete({ where: { id: photo.id } });
            await this.timeline(tx, id, actor, `Removed a ${KIND_WORD[photo.kind]}photo (${photo.fileName})`);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.workOrder,
                entityId: id,
                entityCode: wo.woNumber,
                summary: `${wo.woNumber}: removed ${KIND_WORD[photo.kind]}photo ${photo.fileName}`,
                changes: { photos: { from: photo.fileName, to: null } },
            });
        });
        // Only after the commit: a rollback must never lose the file of a row that still exists
        await this.storage.removeQuietly([photo.storedName]);
        return { ok: true };
    }

    // The image of a work-order photo, or of a photo of the request it came from (anyone who sees the work order)
    async read(companyCode: string, userId: string, id: string, photoId: string) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        const photo =
            (await this.prisma.workOrderPhoto.findFirst({ where: { id: photoId, workOrderId: id }, select: { storedName: true, mimeType: true, fileName: true } })) ??
            (await this.prisma.workRequestPhoto.findFirst({ where: { id: photoId, workRequest: { workOrderId: id } }, select: { storedName: true, mimeType: true, fileName: true } }));
        if (!photo) throw new NotFoundException("Photo not found");
        return { bytes: await this.storage.read(photo.storedName), mimeType: photo.mimeType, fileName: photo.fileName };
    }

    // ---------- Private helpers ----------

    // Work order of this company inside the user's scope → 404 otherwise
    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<PhotoWorkOrder> {
        const row = await this.prisma.workOrder.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, workOrderScopeFilter(actor.scope)] },
            select: PHOTO_WO_SELECT,
        });
        if (!row) throw new NotFoundException("Work order not found");
        return row;
    }

    // Photos change only while the work is not finished → 409
    private assertOpen(wo: PhotoWorkOrder, verb: string) {
        if (!OPEN_STATUSES.includes(wo.status)) {
            throw new ConflictException(`Photos can't be ${verb} a ${STATUS_LABEL[wo.status].toLowerCase()} work order`);
        }
    }

    // One timeline row (type PHOTO → camera icon on the front end)
    private timeline(tx: Prisma.TransactionClient, workOrderId: string, actor: Actor, message: string) {
        return tx.workOrderActivity.create({ data: { workOrderId, type: "PHOTO", message, userId: actor.userId, actorName: actor.name } });
    }
}
