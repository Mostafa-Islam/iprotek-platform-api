/**
 * File: src/common/storage/image-type.spec.ts
 * Purpose: Checks the magic-byte detection: real JPG / PNG / WebP pass; renamed or fake files don't.
 *          Run: npm test
 */
import { detectImageType } from "./image-type.js";

const bytes = (...values: (number | string)[]) =>
    new Uint8Array(values.flatMap((v) => (typeof v === "string" ? [...v].map((c) => c.charCodeAt(0)) : [v])));

describe("detectImageType (magic bytes)", () => {
    it("knows JPG, PNG and WebP", () => {
        expect(detectImageType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0))?.mime).toBe("image/jpeg");
        expect(detectImageType(bytes(0x89, "PNG", 0x0d, 0x0a, 0x1a, 0x0a, 0))?.mime).toBe("image/png");
        expect(detectImageType(bytes("RIFF", 0, 0, 0, 0, "WEBP", "VP8 "))?.mime).toBe("image/webp");
    });

    it("refuses other files, whatever their name says", () => {
        expect(detectImageType(bytes("%PDF-1.7"))).toBeNull(); // a PDF renamed to .jpg
        expect(detectImageType(bytes("GIF89a"))).toBeNull(); // GIF is not allowed
        expect(detectImageType(bytes("RIFF", 0, 0, 0, 0, "WAVE"))).toBeNull(); // RIFF but not WebP (audio)
        expect(detectImageType(bytes(0xff, 0xd8))).toBeNull(); // too short
        expect(detectImageType(new Uint8Array())).toBeNull();
    });
});
