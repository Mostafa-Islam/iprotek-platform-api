/**
 * File: src/common/storage/uploads.spec.ts
 * Purpose: Checks the shared upload rules: empty list, count limit with the files already there,
 *          type by magic bytes, size limit per kind (413), and that a failed save / database step
 *          removes the files it saved.
 *          Run: npm test
 */
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";
import type { StorageService } from "./storage.service.js";
import { checkUploads, MB, withSavedUploads, type UploadedFile, type UploadRules } from "./uploads.js";

// A fake upload: content + a size (the size is what multer reports; the bytes stay small)
const upload = (name: string, content: string | number[], size = 1000): UploadedFile => ({
    originalname: name,
    mimetype: "application/octet-stream", // never trusted
    size,
    buffer: Buffer.from(typeof content === "string" ? content : Uint8Array.from(content)),
});
const jpg = (name = "a.jpg", size?: number) => upload(name, [0xff, 0xd8, 0xff, 0xe0], size);
const pdf = (name = "manual.pdf", size?: number) => upload(name, "%PDF-1.7", size);

const ASSET_RULES: UploadRules = { accepted: ["image", "pdf"], maxBytes: { image: 5 * MB, pdf: 10 * MB }, maxCount: 20, existing: 0, noun: "file", countLabel: "files per asset" };
const WO_RULES: UploadRules = { accepted: ["image"], maxBytes: { image: 5 * MB }, maxCount: 10, existing: 0, noun: "photo", countLabel: "photos per work order" };

describe("checkUploads", () => {
    it("needs at least one file", () => {
        expect(() => checkUploads([], WO_RULES)).toThrow("Choose at least one photo");
        expect(() => checkUploads(undefined, ASSET_RULES)).toThrow("Choose at least one file");
    });

    it("counts the files already there", () => {
        expect(checkUploads([jpg(), jpg()], { ...WO_RULES, existing: 8 })).toHaveLength(2); // exactly 10
        expect(() => checkUploads([jpg(), jpg(), jpg()], { ...WO_RULES, existing: 8 })).toThrow("At most 10 photos per work order (it has 8)");
        expect(() => checkUploads([pdf()], { ...ASSET_RULES, existing: 20 })).toThrow(BadRequestException);
    });

    it("decides the type by the bytes, never the name", () => {
        expect(() => checkUploads([upload("photo.jpg", "hello")], WO_RULES)).toThrow('"photo.jpg" is not a JPG, PNG or WebP image');
        expect(() => checkUploads([pdf("scan.jpg")], WO_RULES)).toThrow(BadRequestException); // a PDF renamed → no PDFs on work orders
        expect(() => checkUploads([upload("fake.pdf", [0x89, 0x50, 0x4e])], ASSET_RULES)).toThrow("is not a JPG, PNG or WebP image or a PDF");
        const [checked] = checkUploads([pdf("warranty.jpg")], ASSET_RULES);
        expect(checked.type.kind).toBe("pdf"); // stored as a document whatever the name says
    });

    it("applies the size limit of each kind (413)", () => {
        expect(checkUploads([jpg("big.jpg", 5 * MB)], ASSET_RULES)).toHaveLength(1); // exactly 5 MB is fine
        expect(() => checkUploads([jpg("big.jpg", 5 * MB + 1)], ASSET_RULES)).toThrow(PayloadTooLargeException);
        expect(checkUploads([pdf("big.pdf", 8 * MB)], ASSET_RULES)).toHaveLength(1); // a PDF may be up to 10 MB
        expect(() => checkUploads([pdf("huge.pdf", 10 * MB + 1)], ASSET_RULES)).toThrow('"huge.pdf" is larger than 10 MB');
    });

    it("refuses the whole batch when one file is wrong", () => {
        expect(() => checkUploads([jpg(), upload("notes.txt", "text"), jpg()], WO_RULES)).toThrow('"notes.txt"');
    });

    it("cuts very long names", () => {
        const [checked] = checkUploads([jpg(`${"x".repeat(300)}.jpg`)], WO_RULES);
        expect(checked.fileName).toHaveLength(200);
    });
});

describe("withSavedUploads", () => {
    // In-memory storage that records what was saved and removed
    const fakeStorage = (failOnSave = 0) => {
        const saved: string[] = [];
        const removed: string[] = [];
        let n = 0;
        const storage = {
            save: async (folder: string, _bytes: Uint8Array, ext: string) => {
                n += 1;
                if (n === failOnSave) throw new Error("disk full");
                const name = `${folder}/${n}.${ext}`;
                saved.push(name);
                return name;
            },
            removeQuietly: async (names: string[]) => {
                removed.push(...names);
            },
        } as unknown as StorageService;
        return { storage, saved, removed };
    };
    const checked = () => checkUploads([jpg(), jpg()], WO_RULES);

    it("passes the stored names to the database work", async () => {
        const { storage, removed } = fakeStorage();
        const result = await withSavedUploads(storage, "work-orders/c1", checked(), async (names) => names);
        expect(result).toEqual(["work-orders/c1/1.jpg", "work-orders/c1/2.jpg"]);
        expect(removed).toEqual([]);
    });

    it("removes the saved files when the database work fails", async () => {
        const { storage, removed } = fakeStorage();
        await expect(withSavedUploads(storage, "f", checked(), async () => Promise.reject(new Error("db down")))).rejects.toThrow("db down");
        expect(removed).toEqual(["f/1.jpg", "f/2.jpg"]);
    });

    it("removes the first file when the second can't be saved", async () => {
        const { storage, removed } = fakeStorage(2);
        await expect(withSavedUploads(storage, "f", checked(), async () => "never")).rejects.toThrow("disk full");
        expect(removed).toEqual(["f/1.jpg"]);
    });
});
