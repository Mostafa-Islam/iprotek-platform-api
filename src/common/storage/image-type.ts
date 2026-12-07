/**
 * File: src/common/storage/image-type.ts
 * Purpose: Finds the real image type from the file's first bytes ("magic bytes"), never from the
 *          file name or the MIME type the browser sent (both can lie). Only JPG, PNG and WebP pass.
 *          JPG  = FF D8 FF
 *          PNG  = 89 50 4E 47 0D 0A 1A 0A
 *          WebP = "RIFF" (4 bytes) + size (4 bytes) + "WEBP"
 */

export type ImageType = { mime: "image/jpeg" | "image/png" | "image/webp"; ext: "jpg" | "png" | "webp" };

// Does "bytes" start with "signature" at "offset"?
const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
    bytes.length >= offset + signature.length && signature.every((b, i) => bytes[offset + i] === b);

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

// null = not one of the allowed images
export function detectImageType(bytes: Uint8Array): ImageType | null {
    if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { mime: "image/jpeg", ext: "jpg" };
    if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: "image/png", ext: "png" };
    if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return { mime: "image/webp", ext: "webp" };
    return null;
}
