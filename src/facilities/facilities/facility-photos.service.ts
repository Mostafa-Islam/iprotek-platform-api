/**
 * File: src/facilities/facilities/facility-photos.service.ts
 * Purpose: Photos of a facility (Step 37) — the Step 29 upload rules (common/storage/uploads.ts):
 *          - JPG / PNG / WebP by the bytes (400), 5 MB each (413), at most 10 per facility (400)
 *          - ONE main photo per facility (partial unique index "FacilityPhoto_one_main_photo"): the first photo becomes
 *            main, "set main" clears the others in the same transaction, deleting the main photo passes it on
 *          - company + facility scope on every route; residents read photos of their own building's ACTIVE facilities
 *            through readForResident() (My bookings)
 *          - stored files removed AFTER the commit; ONE audit UPDATE row on the facility per change (file names only)
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { FacilitiesService } from "./facilities.service.js";
import { MAX_FACILITY_PHOTO_BYTES, MAX_FACILITY_PHOTOS } from "./facility.schema.js";

const MAIN_CLASH = "The main photo was changed at the same moment — please try again";

@Injectable()
export class FacilityPhotosService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly facilities: FacilitiesService, // same module: the facility in scope
        private readonly scopes: DataScopeService, // core: data scope
        private readonly storage: StorageService, // core: files
        private readonly audit: AuditService, // core audit log
    ) { }

    // Adds photos; the first photo of a facility becomes its main photo
    async add(companyCode: string, userId: string, facilityId: string, files: UploadedFile[]) {
        const actor = await this.scopes.actor(userId);
        const facility = await this.facilities.findVisible(companyCode, actor, facilityId);
        const [existing, hasMain] = await Promise.all([
            this.prisma.facilityPhoto.count({ where: { facilityId } }),
            this.prisma.facilityPhoto.count({ where: { facilityId, isMain: true } }),
        ]);
        const checked = checkUploads(files, {
            accepted: ["image"],
            maxBytes: { image: MAX_FACILITY_PHOTO_BYTES },
            maxCount: MAX_FACILITY_PHOTOS,
            existing,
            noun: "photo",
            countLabel: "photos per facility",
        });

        await withSavedUploads(this.storage, `facilities/${facility.companyId}`, checked, (storedNames) =>
            withUniqueCheck(
                () =>
                    this.prisma.$transaction(async (tx) => {
                        await tx.facilityPhoto.createMany({
                            data: checked.map(({ file, type, fileName }, i) => ({
                                companyId: facility.companyId,
                                facilityId,
                                fileName,
                                storedName: storedNames[i],
                                mimeType: type.mime, // from the bytes
                                size: file.size,
                                isMain: !hasMain && i === 0,
                                uploadedById: actor.userId,
                                uploadedByName: actor.name,
                            })),
                        });
                        await this.audit.log(tx, {
                            action: "UPDATE",
                            entityType: AUDIT_ENTITY.facility,
                            entityId: facilityId,
                            entityCode: facility.code,
                            summary: `${facility.code}: added ${checked.length} photo(s)`,
                            changes: { photos: { from: null, to: checked.map((c) => c.fileName).join(", ") } },
                        });
                    }),
                MAIN_CLASH,
            ),
        );
        return { ok: true, count: checked.length };
    }

    // Makes one photo the main photo
    async setMain(companyCode: string, userId: string, facilityId: string, photoId: string) {
        const facility = await this.facilities.findVisible(companyCode, await this.scopes.actor(userId), facilityId);
        const photo = await this.findPhoto(facilityId, photoId);
        if (photo.isMain) return { ok: true };
        await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    // Every photo of the facility: the rows are locked, a second "set main" waits instead of clashing
                    await tx.facilityPhoto.updateMany({ where: { facilityId }, data: { isMain: false } });
                    await tx.facilityPhoto.update({ where: { id: photoId }, data: { isMain: true } });
                    await this.audit.log(tx, {
                        action: "UPDATE",
                        entityType: AUDIT_ENTITY.facility,
                        entityId: facilityId,
                        entityCode: facility.code,
                        summary: `${facility.code}: main photo set to ${photo.fileName}`,
                        changes: { mainPhoto: { from: null, to: photo.fileName } },
                    });
                }),
            MAIN_CLASH,
        );
        return { ok: true };
    }

    // Deletes one photo; the main mark passes to the oldest photo left; the stored file goes after the commit
    async remove(companyCode: string, userId: string, facilityId: string, photoId: string) {
        const facility = await this.facilities.findVisible(companyCode, await this.scopes.actor(userId), facilityId);
        const photo = await this.findPhoto(facilityId, photoId);
        await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    await tx.facilityPhoto.delete({ where: { id: photoId } });
                    if (photo.isMain) {
                        const next = await tx.facilityPhoto.findFirst({ where: { facilityId }, orderBy: { createdAt: "asc" }, select: { id: true } });
                        if (next) await tx.facilityPhoto.update({ where: { id: next.id }, data: { isMain: true } });
                    }
                    await this.audit.log(tx, {
                        action: "UPDATE",
                        entityType: AUDIT_ENTITY.facility,
                        entityId: facilityId,
                        entityCode: facility.code,
                        summary: `${facility.code}: removed photo ${photo.fileName}`,
                        changes: { photos: { from: photo.fileName, to: null } },
                    });
                }),
            MAIN_CLASH,
        );
        await this.storage.removeQuietly([photo.storedName]);
        return { ok: true };
    }

    // The photo itself for the office (facility in scope)
    async read(companyCode: string, userId: string, facilityId: string, photoId: string) {
        await this.facilities.findVisible(companyCode, await this.scopes.actor(userId), facilityId);
        return this.bytes(facilityId, photoId);
    }

    // The photo for a resident: an ACTIVE facility of the building they live in now (else 404)
    async readForResident(facilityId: string, photoId: string, buildingId: string, companyId: string) {
        const facility = await this.prisma.facility.findFirst({ where: { id: facilityId, companyId, buildingId, status: "ACTIVE" }, select: { id: true } });
        if (!facility) throw new NotFoundException("Facility not found");
        return this.bytes(facilityId, photoId);
    }

    // ---------- Private helpers ----------

    private async bytes(facilityId: string, photoId: string) {
        const photo = await this.findPhoto(facilityId, photoId);
        return { bytes: await this.storage.read(photo.storedName), mimeType: photo.mimeType, fileName: photo.fileName };
    }

    // Photo of this facility → 404
    private async findPhoto(facilityId: string, photoId: string) {
        const photo = await this.prisma.facilityPhoto.findFirst({ where: { id: photoId, facilityId }, select: { id: true, fileName: true, storedName: true, mimeType: true, isMain: true } });
        if (!photo) throw new NotFoundException("Photo not found");
        return photo;
    }
}
