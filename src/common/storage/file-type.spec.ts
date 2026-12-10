/**
 * File: src/common/storage/file-type.spec.ts
 * Purpose: Checks the PDF magic bytes and the accepted kinds of detectFileType: a PDF passes only where
 *          PDFs are accepted, and a renamed file never passes because of its name.
 *          Run: npm test
 */
import { detectFileType, isPdf } from "./file-type.js";

const bytes = (...values: (number | string)[]) =>
    new Uint8Array(values.flatMap((v) => (typeof v === "string" ? [...v].map((c) => c.charCodeAt(0)) : [v])));

const PNG = bytes(0x89, "PNG", 0x0d, 0x0a, 0x1a, 0x0a, 0);
const PDF = bytes("%PDF-1.7\n%âãÏÓ");

describe("isPdf (magic bytes)", () => {
    it("knows a PDF", () => {
        expect(isPdf(PDF)).toBe(true);
        expect(isPdf(bytes("%PDF-"))).toBe(true);
    });

    it("refuses look-alikes and short files", () => {
        expect(isPdf(bytes("%PDF"))).toBe(false); // too short (no "-")
        expect(isPdf(bytes(" %PDF-1.4"))).toBe(false); // must be at the very start
        expect(isPdf(bytes("%PS-Adobe"))).toBe(false); // PostScript
        expect(isPdf(PNG)).toBe(false); // a PNG renamed to .pdf
        expect(isPdf(new Uint8Array())).toBe(false);
    });
});

describe("detectFileType (accepted kinds)", () => {
    it("photos only: images pass, a PDF doesn't", () => {
        expect(detectFileType(PNG, ["image"])).toEqual({ kind: "image", mime: "image/png", ext: "png" });
        expect(detectFileType(PDF, ["image"])).toBeNull();
    });

    it("photos + documents: both pass with their real kind", () => {
        expect(detectFileType(PDF, ["image", "pdf"])).toEqual({ kind: "pdf", mime: "application/pdf", ext: "pdf" });
        expect(detectFileType(PNG, ["image", "pdf"])?.kind).toBe("image");
    });

    it("refuses anything else", () => {
        expect(detectFileType(bytes("GIF89a"), ["image", "pdf"])).toBeNull();
        expect(detectFileType(bytes("PK", 3, 4), ["image", "pdf"])).toBeNull(); // .docx / .xlsx (zip)
        expect(detectFileType(bytes("plain text"), ["pdf"])).toBeNull();
    });
});
