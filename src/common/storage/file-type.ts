/**
 * File: src/common/storage/file-type.ts
 * Purpose: Finds what an uploaded file REALLY is from its first bytes ("magic bytes"), never from the
 *          name or the MIME type the browser sent. Two kinds are known:
 *          - image: JPG / PNG / WebP (detectImageType in image-type.ts)
 *          - pdf:   starts with "%PDF-" (25 50 44 46 2D)
 *          Callers say which kinds they accept (work-order photos: image; asset files: image + pdf).
 */
import { detectImageType, type ImageType } from "./image-type.js";

export type FileKind = "image" | "pdf";

export type FileType = ({ kind: "image" } & ImageType) | { kind: "pdf"; mime: "application/pdf"; ext: "pdf" };

// "%PDF-" as bytes
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d];

// Does the file start like a PDF?
export const isPdf = (bytes: Uint8Array) => bytes.length >= PDF_SIGNATURE.length && PDF_SIGNATURE.every((b, i) => bytes[i] === b);

// null = not one of the accepted kinds
export function detectFileType(bytes: Uint8Array, accepted: readonly FileKind[]): FileType | null {
    if (accepted.includes("image")) {
        const image = detectImageType(bytes);
        if (image) return { kind: "image", ...image };
    }
    if (accepted.includes("pdf") && isPdf(bytes)) return { kind: "pdf", mime: "application/pdf", ext: "pdf" };
    return null;
}
