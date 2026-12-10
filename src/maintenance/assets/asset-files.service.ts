/**
 * File: src/maintenance/assets/asset-files.service.ts
 * Purpose: Photos and PDF documents of an asset (Maintenance module, Step 29).
 *          Rules:
 *          - company + data scope on EVERY route (downloads too): the asset's building must be allowed for
 *            the user (allowsBuilding: "assigned" = my buildings; outside → 404)
 *          - view = assets.view; upload / delete / set main = assets.edit (checked by the routes)
 *          - the kind comes from the bytes (shared core rules, common/storage/uploads.ts): JPG / PNG / WebP →
 *            PHOTO (5 MB), PDF → DOCUMENT (10 MB); anything else → 400, too big → 413; at most 20 per asset
 *          - ONE main photo per asset (database: partial unique index "AssetFile_one_main_photo"): the first
 *            photo becomes main; "set main" clears the others in the same transaction; deleting the main photo
 *            makes the oldest photo left the main one; a clash of two saves at the same moment → 409 "try again"
 *          - stored files are removed AFTER the transaction commits; a failed insert removes the new files
 *          - ONE audit row per upload / delete / main-photo change (UPDATE on the asset, file names only)
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { MAX_ASSET_DOCUMENT_BYTES, MAX_ASSET_FILES, MAX_ASSET_PHOTO_BYTES } from "./asset.schema.js";

// Shown when two people change the main photo at the same moment (unique index clash)
const MAIN_CLASH = "The main photo was changed at the same moment — please try again";

// What the files list shows (the file itself comes from GET /assets/:id/files/:fileId)
const FILE_SELECT = { id: true, kind: true, fileName: true, mimeType: true, size: true, isMain: true, uploadedById: true, uploadedByName: true, createdAt: true } satisfies Prisma.AssetFileSelect;

// "2 photo(s), 1 document(s)" for the audit summary
const describe = (photos: number, documents: number) =>
    [photos ? `${photos} photo(s)` : "", documents ? `${documents} document(s)` : ""].filter(Boolean).join(" and ");

type VisibleAsset = { id: string; companyId: string; assetCode: string; name: string };

@Injectable()
export class AssetFilesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope (asset building)
        private readonly storage: StorageService, // core: files
        private readonly audit: AuditService, // core audit log
    ) { }

    // Files of one asset: photos (main first) then documents, oldest first
    async list(companyCode: string, userId: string, assetId: string) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), assetId);
        return this.prisma.assetFile.findMany({
            where: { assetId },
            orderBy: [{ kind: "asc" }, { isMain: "desc" }, { createdAt: "asc" }],
            select: FILE_SELECT,
        });
    }

    // Adds photos and / or PDF documents (kind from the bytes). The first photo of an asset becomes its main photo.
    async add(companyCode: string, userId: string, assetId: string, files: UploadedFile[]) {
        const actor = await this.scopes.actor(userId);
        const asset = await this.findVisible(companyCode, actor, assetId);

        const [existing, hasMain] = await Promise.all([
            this.prisma.assetFile.count({ where: { assetId } }),
            this.prisma.assetFile.count({ where: { assetId, isMain: true } }),
        ]);
        const checked = checkUploads(files, {
            accepted: ["image", "pdf"],
            maxBytes: { image: MAX_ASSET_PHOTO_BYTES, pdf: MAX_ASSET_DOCUMENT_BYTES },
            maxCount: MAX_ASSET_FILES,
            existing,
            noun: "file",
            countLabel: "files per asset",
        });
        const firstPhoto = hasMain ? -1 : checked.findIndex((c) => c.type.kind === "image");
        const photos = checked.filter((c) => c.type.kind === "image").length;

        await withSavedUploads(this.storage, `assets/${asset.companyId}`, checked, (storedNames) =>
            withUniqueCheck(
                () =>
                    this.prisma.$transaction(async (tx) => {
                        await tx.assetFile.createMany({
                            data: checked.map(({ file, type, fileName }, i) => ({
                                companyId: asset.companyId,
                                assetId,
                                kind: type.kind === "image" ? ("PHOTO" as const) : ("DOCUMENT" as const),
                                fileName,
                                storedName: storedNames[i],
                                mimeType: type.mime, // from the bytes, not from the browser
                                size: file.size,
                                isMain: i === firstPhoto,
                                uploadedById: actor.userId,
                                uploadedByName: actor.name,
                            })),
                        });
                        await this.audit.log(tx, {
                            action: "UPDATE",
                            entityType: AUDIT_ENTITY.asset,
                            entityId: assetId,
                            entityCode: asset.assetCode,
                            summary: `${asset.assetCode}: added ${describe(photos, checked.length - photos)}`,
                            changes: { files: { from: null, to: checked.map((c) => c.fileName).join(", ") } },
                        });
                    }),
                MAIN_CLASH,
            ),
        );
        return { ok: true, count: checked.length };
    }

    // Makes one photo the main photo (the others lose the mark in the same transaction)
    async setMain(companyCode: string, userId: string, assetId: string, fileId: string) {
        const asset = await this.findVisible(companyCode, await this.scopes.actor(userId), assetId);
        const file = await this.findFile(assetId, fileId);
        if (file.kind !== "PHOTO") throw new BadRequestException("Only a photo can be the main photo");
        if (file.isMain) return { ok: true };

        await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    // Every file of the asset (not only the main one): the rows are locked, so a second
                    // "set main" at the same moment waits for this one instead of clashing
                    await tx.assetFile.updateMany({ where: { assetId }, data: { isMain: false } });
                    await tx.assetFile.update({ where: { id: fileId }, data: { isMain: true } });
                    await this.audit.log(tx, {
                        action: "UPDATE",
                        entityType: AUDIT_ENTITY.asset,
                        entityId: assetId,
                        entityCode: asset.assetCode,
                        summary: `${asset.assetCode}: main photo set to ${file.fileName}`,
                        changes: { mainPhoto: { from: null, to: file.fileName } },
                    });
                }),
            MAIN_CLASH,
        );
        return { ok: true };
    }

    // Deletes one file; the main photo passes to the oldest photo left. The stored file goes after the commit.
    async remove(companyCode: string, userId: string, assetId: string, fileId: string) {
        const asset = await this.findVisible(companyCode, await this.scopes.actor(userId), assetId);
        const file = await this.findFile(assetId, fileId);

        await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    await tx.assetFile.delete({ where: { id: fileId } });
                    if (file.isMain) {
                        const next = await tx.assetFile.findFirst({ where: { assetId, kind: "PHOTO" }, orderBy: { createdAt: "asc" }, select: { id: true } });
                        if (next) await tx.assetFile.update({ where: { id: next.id }, data: { isMain: true } });
                    }
                    await this.audit.log(tx, {
                        action: "UPDATE",
                        entityType: AUDIT_ENTITY.asset,
                        entityId: assetId,
                        entityCode: asset.assetCode,
                        summary: `${asset.assetCode}: removed ${file.kind === "PHOTO" ? "photo" : "document"} ${file.fileName}`,
                        changes: { files: { from: file.fileName, to: null } },
                    });
                }),
            MAIN_CLASH,
        );
        await this.storage.removeQuietly([file.storedName]);
        return { ok: true };
    }

    // The file itself (company + scope checked like every other route)
    async read(companyCode: string, userId: string, assetId: string, fileId: string) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), assetId);
        const file = await this.findFile(assetId, fileId);
        return { bytes: await this.storage.read(file.storedName), mimeType: file.mimeType, fileName: file.fileName };
    }

    // ---------- Private helpers ----------

    // Asset of this company whose building the user's scope allows → 404 otherwise
    private async findVisible(companyCode: string, actor: Actor, assetId: string): Promise<VisibleAsset> {
        const asset = await this.prisma.asset.findFirst({ where: { id: assetId, company: { code: companyCode } }, select: { id: true, companyId: true, assetCode: true, name: true, buildingId: true } });
        if (!asset || !allowsBuilding(actor.scope, asset.buildingId)) throw new NotFoundException("Asset not found");
        return asset;
    }

    // File of this asset → 404
    private async findFile(assetId: string, fileId: string) {
        const file = await this.prisma.assetFile.findFirst({ where: { id: fileId, assetId }, select: { id: true, kind: true, fileName: true, storedName: true, mimeType: true, isMain: true } });
        if (!file) throw new NotFoundException("File not found");
        return file;
    }
}
