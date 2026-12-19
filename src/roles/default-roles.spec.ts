/**
 * File: src/roles/default-roles.spec.ts
 * Purpose: Safety net for the permission list kept in two places (front config/modules.ts and
 *          src/auth/permission-list.ts): fails if a default role uses a permission name that
 *          doesn't exist, and checks the main rules of each default role.
 *          Run: npm test
 */
import { ALL_PERMISSIONS } from "../auth/permission-list.js";
import { DEFAULT_ROLES, unknownDefaultPermissions } from "./default-roles.js";

describe("default roles", () => {
    it("only use permissions from permission-list.ts", () => {
        expect(unknownDefaultPermissions()).toEqual([]);
    });

    it("have unique names", () => {
        const names = DEFAULT_ROLES.map((r) => r.name);
        expect(new Set(names).size).toBe(names.length);
    });

    it("let only Full Access edit settings", () => {
        const editors = DEFAULT_ROLES.filter((r) => r.permissions.includes("*") || r.permissions.includes("settings.edit"));
        expect(editors.map((r) => r.name)).toEqual(["Full Access Administrator"]);
    });

    it("give Partial Access Admin and Auditor settings.view", () => {
        for (const name of ["Partial Access Admin", "Auditor"]) {
            expect(DEFAULT_ROLES.find((r) => r.name === name)?.permissions).toContain("settings.view");
        }
    });

    it("give the Auditor nothing but view / export", () => {
        const auditor = DEFAULT_ROLES.find((r) => r.name === "Auditor")!;
        expect(auditor.permissions.every((p) => p.endsWith(".view") || p.endsWith(".export"))).toBe(true);
    });

    it("never give the Auditor resident documents (personal data)", () => {
        const auditor = DEFAULT_ROLES.find((r) => r.name === "Auditor")!;
        expect(auditor.permissions).not.toContain("resident-documents.view");
        expect(auditor.permissions).not.toContain("resident-documents.edit");
        expect(auditor.permissions).toContain("residents.view"); // the rest of People stays visible
    });

    it("give Partial Access Admin resident documents view + edit", () => {
        const partial = DEFAULT_ROLES.find((r) => r.name === "Partial Access Admin")!;
        expect(partial.permissions).toEqual(expect.arrayContaining(["resident-documents.view", "resident-documents.edit"]));
    });

    it("give the Email log to Partial Access Admin, never to the Auditor (personal data)", () => {
        const of = (name: string) => DEFAULT_ROLES.find((r) => r.name === name)!.permissions.filter((p) => p.startsWith("email-log."));
        expect(of("Partial Access Admin")).toEqual(["email-log.view", "email-log.edit"]);
        expect(of("Auditor")).toEqual([]);
    });

    it("has no duplicate permission names in the list", () => {
        expect(new Set(ALL_PERMISSIONS).size).toBe(ALL_PERMISSIONS.length);
    });

    it("give the Requester work-request view / create and My appointments with the own scope", () => {
        const requester = DEFAULT_ROLES.find((r) => r.name === "Requester")!;
        expect(requester.scope).toBe("own");
        expect([...requester.permissions].sort()).toEqual(["appointments.edit", "appointments.view", "bookings.create", "bookings.view", "community.edit", "community.view", "my-assistant.create", "my-assistant.view", "my-inspections.view", "my-privileges.create", "my-privileges.view", "my-services.create", "my-services.view", "ratings.create", "work-requests.create", "work-requests.view"]);
    });

    // Step 44: transcripts and WhatsApp are personal data
    it("never give the Auditor assistant transcripts or WhatsApp, and give them to Partial Access Admin", () => {
        const role = (name: string) => DEFAULT_ROLES.find((r) => r.name === name)!.permissions;
        expect(role("Auditor").filter((p) => p.startsWith("whatsapp.") || p.startsWith("assistant-transcripts."))).toEqual([]);
        expect(role("Auditor")).toEqual(expect.arrayContaining(["privileges.view", "classes.view", "assistant.view"]));
        expect(role("Partial Access Admin")).toEqual(expect.arrayContaining(["privileges.edit", "classes.export", "assistant-transcripts.view", "whatsapp.edit"]));
    });

    // Step 43 (Resident Services + ratings): the Auditor never sees inspections (signatures, photos of homes)
    it("give Resident Services: Partial Access the office set, Technician their requests, Auditor no inspections", () => {
        const role = (name: string) => DEFAULT_ROLES.find((r) => r.name === name)!.permissions;
        expect(role("Partial Access Admin")).toEqual(expect.arrayContaining(["services.delete", "service-requests.approve", "inspections.approve", "ratings.view", "ratings.edit"]));
        expect(role("Technician").filter((p) => /^(services|service-requests|inspections|ratings)\./.test(p))).toEqual(["service-requests.view", "service-requests.edit"]);
        expect(role("Auditor")).toEqual(expect.arrayContaining(["services.view", "service-requests.view", "ratings.view"]));
        expect(role("Auditor").filter((p) => p.startsWith("inspections."))).toEqual([]);
        expect(role("Requester")).not.toContain("ratings.view");
    });

    // Step 37 (Facility Booking): residents book through "bookings"; the office set goes to Partial Access; Auditor only looks
    it("give Facility Booking: Requester the resident pair, Partial Access the office set, Auditor view / export only, Technician nothing", () => {
        const role = (name: string) => DEFAULT_ROLES.find((r) => r.name === name)!.permissions;
        expect(role("Requester").filter((p) => p.startsWith("facilities."))).toEqual([]);
        for (const p of ["facilities.view", "facilities.create", "facilities.edit", "facilities.delete", "facilities.approve", "facilities.export"]) expect(role("Partial Access Admin")).toContain(p);
        expect(role("Auditor")).toEqual(expect.arrayContaining(["facilities.view", "facilities.export"]));
        expect(role("Auditor")).not.toContain("facilities.approve");
        expect(role("Auditor")).not.toContain("bookings.create");
        expect(role("Technician").some((p) => p.startsWith("facilities.") || p.startsWith("bookings."))).toBe(false);
    });

    // Step 42 (Communication): residents only read and answer events, never the office lists (drafts, read counts, attendees)
    it("give Communication: Requester only community.*, Partial Access the office set, Auditor view / export, Technician nothing", () => {
        const of = (name: string) => DEFAULT_ROLES.find((r) => r.name === name)!.permissions.filter((p) => /^(announcements|newsletters|events|community)\./.test(p));
        expect([...of("Requester")].sort()).toEqual(["community.edit", "community.view"]);
        expect(of("Partial Access Admin")).toEqual(expect.arrayContaining(["announcements.approve", "newsletters.approve", "events.approve", "events.export"]));
        expect([...of("Auditor")].sort()).toEqual(["announcements.view", "community.view", "events.export", "events.view", "newsletters.view"]);
        expect(of("Technician")).toEqual([]);
    });

    // Step 36 (DLP): technicians report defects; the office (Partial Access) runs the whole flow; the Auditor only looks
    it("give DLP defects: Technician view + create, Partial Access everything, Auditor view / export only", () => {
        const role = (name: string) => DEFAULT_ROLES.find((r) => r.name === name)!.permissions;
        expect(role("Technician")).toEqual(expect.arrayContaining(["defects.view", "defects.create"]));
        expect(role("Technician").filter((p) => p.startsWith("defects.") || p.startsWith("dlp-periods."))).toHaveLength(2);
        for (const p of ["defects.approve", "defects.delete", "dlp-periods.create", "dlp-periods.edit"]) expect(role("Partial Access Admin")).toContain(p);
        expect(role("Auditor")).toEqual(expect.arrayContaining(["defects.view", "defects.export", "dlp-periods.view"]));
        expect(role("Auditor")).not.toContain("defects.approve");
        expect(role("Requester").some((p) => p.startsWith("defects."))).toBe(false);
    });

    // Step 38 (Leasing & Contracts): the office (Partial Access) runs it; the Auditor looks but never opens contract documents
    // (personal data); technicians and residents get nothing. The "tenants" placeholder permissions are gone.
    it("give Leasing: Partial Access everything, Auditor view / export without documents, Technician / Requester nothing", () => {
        const role = (name: string) => DEFAULT_ROLES.find((r) => r.name === name)!.permissions;
        for (const p of ["leasing.view", "leasing.create", "leasing.edit", "leasing.delete", "leasing.approve", "leasing.export", "contract-documents.view", "contract-documents.edit"]) {
            expect(role("Partial Access Admin")).toContain(p);
        }
        expect(role("Auditor")).toEqual(expect.arrayContaining(["leasing.view", "leasing.export"]));
        expect(role("Auditor")).not.toContain("leasing.approve");
        expect(role("Auditor").some((p) => p.startsWith("contract-documents."))).toBe(false);
        // Rent, cheques and deposits (Step 39): the same split
        for (const p of ["rent.view", "rent.create", "rent.edit", "rent.approve", "rent.export"]) expect(role("Partial Access Admin")).toContain(p);
        expect(role("Auditor").filter((p) => p.startsWith("rent."))).toEqual(["rent.view", "rent.export"]);
        for (const name of ["Technician", "Requester"]) expect(role(name).some((p) => p.startsWith("rent."))).toBe(false);
        for (const name of ["Technician", "Requester"]) expect(role(name).some((p) => p.startsWith("leasing.") || p.startsWith("contract-documents."))).toBe(false);
        expect(DEFAULT_ROLES.flatMap((r) => r.permissions).some((p) => p.startsWith("leases.") || p.startsWith("tenant-requests."))).toBe(false);
    });
});
