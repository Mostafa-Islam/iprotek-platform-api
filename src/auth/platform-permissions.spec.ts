/**
 * File: src/auth/platform-permissions.spec.ts
 * Purpose: Unit tests of the platform roles and support modes: Owner has every platform permission, Support only
 *          view + enter; platform permissions never mix with the company list; a read-only visit gets every
 *          "*.view" and nothing else, a full visit "*".
 */
import { ALL_PERMISSIONS } from "./permission-list.js";
import { PLATFORM_PERMISSIONS, PLATFORM_ROLE_PERMISSIONS, SUPPORT_MODE, supportPermissions } from "./platform-permissions.js";

describe("platform roles", () => {
    it("Owner has everything, Support only view + enter", () => {
        expect(PLATFORM_ROLE_PERMISSIONS.OWNER).toEqual(PLATFORM_PERMISSIONS);
        expect([...PLATFORM_ROLE_PERMISSIONS.SUPPORT].sort()).toEqual(["platform.companies.enter", "platform.companies.view"]);
    });

    it("platform permissions are not company permissions (a company role can never hold them)", () => {
        expect(PLATFORM_PERMISSIONS.some((p) => ALL_PERMISSIONS.includes(p))).toBe(false);
    });

    it("Owner enters with full access, Support read-only", () => {
        expect(SUPPORT_MODE).toEqual({ OWNER: "FULL", SUPPORT: "READ_ONLY" });
    });
});

describe("supportPermissions", () => {
    it("full = everything", () => {
        expect(supportPermissions("FULL")).toEqual(["*"]);
    });

    it("read-only = every *.view and nothing else", () => {
        const perms = supportPermissions("READ_ONLY");
        expect(perms.length).toBeGreaterThan(10);
        expect(perms.every((p) => p.endsWith(".view"))).toBe(true);
        expect(perms).toContain("work-orders.view");
        expect(perms).not.toContain("*");
    });

    it("read-only visits may view resident documents (to help), never edit them", () => {
        const perms = supportPermissions("READ_ONLY");
        expect(perms).toContain("resident-documents.view");
        expect(perms).not.toContain("resident-documents.edit");
    });
});
