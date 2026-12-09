/**
 * File: src/audit/audit-redact.spec.ts
 * Purpose: Unit tests of the ONE redact list: secrets never stored (any depth), ID numbers masked,
 *          only changed fields kept, values normalised (dates, decimals), size cap.
 */
import { changedList, diffChanges, isMaskedKey, isSecretKey, MASK, MAX_CHANGES_BYTES, redactChanges, redactValue } from "./audit-redact.js";

describe("diffChanges", () => {
    it("keeps only the fields that changed", () => {
        const changes = diffChanges({ name: "Tower A", city: "Doha", zone: "61" }, { name: "Tower B", city: "Doha", zone: "61" });
        expect(changes).toEqual({ name: { from: "Tower A", to: "Tower B" } });
    });

    it("skips fields that were not sent (undefined)", () => {
        expect(diffChanges({ name: "A", notes: "x" }, { name: "A", notes: undefined })).toEqual({});
    });

    it("treats a missing old value as null", () => {
        expect(diffChanges(null, { name: "New" })).toEqual({ name: { from: null, to: "New" } });
    });

    it("compares text lists without order (tags, permissions)", () => {
        expect(diffChanges({ tags: ["b", "a"] }, { tags: ["a", "b"] })).toEqual({});
        expect(diffChanges({ tags: ["a"] }, { tags: ["a", "c"] })).toEqual({ tags: { from: ["a"], to: ["a", "c"] } });
    });

    it("prints plain dates and decimals in a readable way", () => {
        const decimal = { toFixed: () => "1500.00", toString: () => "1500" }; // like Prisma.Decimal
        const changes = diffChanges({ dueDate: new Date("2026-12-01T00:00:00.000Z"), cost: decimal }, { dueDate: new Date("2026-12-05T00:00:00.000Z"), cost: 1500 });
        expect(changes).toEqual({ dueDate: { from: "2026-12-01", to: "2026-12-05" } });
    });
});

describe("redact list", () => {
    it("recognises secret and ID keys in any case / spelling", () => {
        for (const key of ["password", "passwordHash", "activationTokenHash", "activation_expires_at", "accessToken", "jwtSecret"]) {
            expect(isSecretKey(key)).toBe(true);
        }
        for (const key of ["idNumber", "id_number", "qid", "passportNo", "nationalId"]) expect(isMaskedKey(key)).toBe(true);
        for (const key of ["name", "idType", "phone", "notes", "photo"]) {
            expect(isSecretKey(key)).toBe(false);
            expect(isMaskedKey(key)).toBe(false);
        }
    });

    it("never stores a password, hash, token or activation link — not even the field name", () => {
        const out = redactChanges({
            name: { from: "A", to: "B" },
            password: { from: null, to: "Secret@123" },
            passwordHash: { from: "$2a$10$abc", to: "$2a$10$def" },
            activationTokenHash: { from: null, to: "f00d" },
            accessToken: "changed",
        });
        expect(out).toEqual({ name: { from: "A", to: "B" } });
        expect(JSON.stringify(out)).not.toMatch(/Secret@123|\$2a\$|f00d/);
    });

    it("drops secrets nested inside values (settings, objects, lists)", () => {
        const out = redactChanges({
            integration: { from: null, to: { url: "https://x", apiToken: "tok-123", nested: [{ secret: "s", ok: 1 }] } },
        });
        expect(out).toEqual({ integration: { from: null, to: { url: "https://x", nested: [{ ok: 1 }] } } });
        expect(JSON.stringify(out)).not.toMatch(/tok-123/);
    });

    it("masks ID numbers (QID, passport) but keeps that they changed", () => {
        const out = redactChanges({ idNumber: { from: "28463400123", to: "28463400999" }, qid: { from: null, to: "28400000000" } });
        expect(out).toEqual({ idNumber: { from: MASK, to: MASK }, qid: { from: null, to: MASK } });
        expect(JSON.stringify(out)).not.toMatch(/2846|2840/);
    });

    it("masks nested ID numbers too", () => {
        expect(redactValue({ person: { passportNumber: "N1234567", name: "Ali" } })).toEqual({ person: { passportNumber: MASK, name: "Ali" } });
    });

    it("returns null when nothing is left", () => {
        expect(redactChanges({ password: { from: "a", to: "b" } })).toBeNull();
        expect(redactChanges(null)).toBeNull();
    });

    it("keeps only the field names when the result is too big", () => {
        const big = "x".repeat(400);
        const changes = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`field${i}`, { from: big, to: `${big}y` }]));
        const out = redactChanges(changes)!;
        expect(JSON.stringify(out).length).toBeLessThan(MAX_CHANGES_BYTES);
        expect(out.field0).toBe("changed");
    });

    it("cuts very long strings", () => {
        const out = redactChanges({ notes: { from: null, to: "a".repeat(2000) } })!;
        const to = (out.notes as { to: string }).to;
        expect(to.length).toBeLessThan(600);
    });
});

describe("changedList", () => {
    it("lists up to 3 fields, then a count", () => {
        expect(changedList({ a: "changed", b: "changed" })).toBe("a, b");
        expect(changedList({ a: "changed", b: "changed", c: "changed", d: "changed", e: "changed" })).toBe("a, b, c and 2 more");
    });
});
