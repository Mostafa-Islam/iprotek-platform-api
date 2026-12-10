/**
 * File: src/common/storage/uploads.ts
 * Purpose: The upload rules in ONE place (core), used by work-request photos, work-order photos and
 *          asset files:
 *          - checkUploads(): at least one file, count limit (with the files already there → 400),
 *            real type by magic bytes (400), size limit per kind (413). Every file is checked BEFORE
 *            anything is saved, so one wrong file saves nothing.
 *          - withSavedUploads(): saves the files, runs the database work, and removes the files again
 *            when that work fails (no orphan files for a refused request).
 *          - streamStoredFile(): the HTTP answer for a stored file (inline, original name).
 *          Files are kept in memory by multer (FilesInterceptor); the interceptor's own fileSize limit is
 *          the biggest allowed size (→ 413 before the service runs).
 */
import { BadRequestException, PayloadTooLargeException, StreamableFile } from "@nestjs/common";
import { detectFileType, type FileKind, type FileType } from "./file-type.js";
import type { StorageService } from "./storage.service.js";

// An uploaded file as multer gives it (memory storage; @types/multer isn't installed)
export type UploadedFile = { originalname: string; mimetype: string; size: number; buffer: Buffer };

// A file that passed the checks: its real type + a safe display name
export type CheckedUpload = { file: UploadedFile; type: FileType; fileName: string };

export type UploadRules = {
    accepted: readonly FileKind[]; // e.g. ["image"] or ["image", "pdf"]
    maxBytes: Partial<Record<FileKind, number>>; // per kind, e.g. { image: 5 MB, pdf: 10 MB }
    maxCount: number; // files allowed on the record in total
    existing: number; // files the record already has
    noun: "photo" | "file"; // "Choose at least one photo"
    countLabel: string; // e.g. "photos per work order" → "At most 10 photos per work order (it has 8)"
};

export const MB = 1024 * 1024;

// "image" + "pdf" → "a JPG, PNG or WebP image or a PDF"
const KIND_TEXT: Record<FileKind, string> = { image: "a JPG, PNG or WebP image", pdf: "a PDF" };
const acceptedText = (accepted: readonly FileKind[]) => accepted.map((k) => KIND_TEXT[k]).join(" or ");

// Checks every file (count, type by bytes, size per kind) → the checked list, or 400 / 413
export function checkUploads(files: UploadedFile[] | undefined, rules: UploadRules): CheckedUpload[] {
    if (!files?.length) throw new BadRequestException(`Choose at least one ${rules.noun}`);
    if (rules.existing + files.length > rules.maxCount) {
        throw new BadRequestException(`At most ${rules.maxCount} ${rules.countLabel} (it has ${rules.existing})`);
    }

    return files.map((file) => {
        const type = detectFileType(file.buffer, rules.accepted);
        if (!type) throw new BadRequestException(`"${file.originalname}" is not ${acceptedText(rules.accepted)}`);
        const max = rules.maxBytes[type.kind];
        if (max !== undefined && file.size > max) {
            throw new PayloadTooLargeException(`"${file.originalname}" is larger than ${Math.round(max / MB)} MB`);
        }
        return { file, type, fileName: file.originalname.slice(0, 200) };
    });
}

// Saves the checked files under "folder", then runs "work" with their stored names (same order).
// If saving or the work fails, the files saved so far are removed and the error goes on.
export async function withSavedUploads<T>(
    storage: StorageService,
    folder: string,
    checked: CheckedUpload[],
    work: (storedNames: string[]) => Promise<T>,
): Promise<T> {
    const saved: string[] = [];
    try {
        for (const { file, type } of checked) saved.push(await storage.save(folder, file.buffer, type.ext));
        return await work(saved);
    } catch (e) {
        await storage.removeQuietly(saved);
        throw e;
    }
}

// A stored file as the routes send it: the bytes, the MIME type found at upload (magic bytes) and the
// original name. The front end's file proxy adds nosniff / sandbox headers and its own caching.
export const streamStoredFile = (file: { bytes: Buffer; mimeType: string; fileName: string }) =>
    new StreamableFile(file.bytes, { type: file.mimeType, disposition: `inline; filename="${encodeURIComponent(file.fileName)}"` });
