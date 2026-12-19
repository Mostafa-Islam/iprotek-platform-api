/**
 * File: src/settings/png-size.spec.ts
 * Purpose: Reading the size of an app icon.
 */
import { pngSize } from "./png-size.js";

const png = (w: number, h: number) => {
    const b = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b);
    b.write("IHDR", 12, "latin1");
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
};

describe("pngSize", () => {
    it("reads width and height", () => expect(pngSize(png(512, 256))).toEqual({ width: 512, height: 256 }));
    it("refuses other files and cut ones", () => {
        expect(pngSize(Buffer.from("%PDF-1.7 and a lot more text here"))).toBeNull();
        expect(pngSize(png(1, 1).subarray(0, 20))).toBeNull();
        expect(pngSize(Buffer.alloc(0))).toBeNull();
    });
});
