/**
 * File: src/audit/audit.schema.spec.ts
 * Purpose: Unit tests of the audit list filters: excludeActions (comma list, unknown action → error) next to action.
 */
import { auditFilterSchema } from "./audit.schema.js";

describe("auditFilterSchema.excludeActions", () => {
    it("reads a comma list of known actions", () => {
        expect(auditFilterSchema.parse({ excludeActions: "LOGIN" }).excludeActions).toEqual(["LOGIN"]);
        expect(auditFilterSchema.parse({ excludeActions: "LOGIN, EXPORT" }).excludeActions).toEqual(["LOGIN", "EXPORT"]);
    });

    it("is undefined when empty or missing", () => {
        expect(auditFilterSchema.parse({}).excludeActions).toBeUndefined();
        expect(auditFilterSchema.parse({ excludeActions: "" }).excludeActions).toBeUndefined();
    });

    it("refuses an unknown action", () => {
        expect(auditFilterSchema.safeParse({ excludeActions: "LOGIN,FOO" }).success).toBe(false);
    });
});
