/**
 * File: src/secrets/secret-box.spec.ts
 * Purpose: Encrypted keys: round trip, another key / company / name → null (never an error), key formats.
 */
import { randomBytes } from "node:crypto";
import { open, parseKey, seal } from "./secret-box.js";

const key = randomBytes(32);

describe("secret box", () => {
    it("opens what it sealed, and never stores the plain text", () => {
        const sealed = seal(key, "c1", "assistant.apiKey", "sk-ant-123");
        expect(Buffer.from(sealed, "base64").toString("utf8")).not.toContain("sk-ant");
        expect(open(key, "c1", "assistant.apiKey", sealed)).toBe("sk-ant-123");
    });

    it("gives a new text every time", () => {
        expect(seal(key, "c1", "n", "same")).not.toBe(seal(key, "c1", "n", "same"));
    });

    it("answers null for a missing or changed key, another company or name, or a damaged row", () => {
        const sealed = seal(key, "c1", "n", "value");
        expect(open(null, "c1", "n", sealed)).toBeNull();
        expect(open(randomBytes(32), "c1", "n", sealed)).toBeNull();
        expect(open(key, "c2", "n", sealed)).toBeNull();
        expect(open(key, "c1", "other", sealed)).toBeNull();
        expect(open(key, "c1", "n", sealed.slice(0, 20))).toBeNull();
        expect(open(key, "c1", "n", "")).toBeNull();
    });

    it("reads base64 and hex keys of 32 bytes only", () => {
        expect(parseKey(key.toString("base64"))?.equals(key)).toBe(true);
        expect(parseKey(key.toString("hex"))?.equals(key)).toBe(true);
        for (const wrong of [undefined, "", "short", randomBytes(16).toString("base64"), "x".repeat(64)]) expect(parseKey(wrong)).toBeNull();
    });
});
