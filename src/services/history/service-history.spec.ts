/**
 * File: src/services/history/service-history.spec.ts
 * Purpose: Checks the service request / form → history event mapping. Run: npm test
 */
import { inspectionEvent, serviceEvent } from "./service-history.source.js";

const unit = { id: "u1", number: "U-0301" };

describe("service history events", () => {
    it("maps a service request at its visit time", () => {
        const row = { id: "r1", code: "SRV-000002", serviceName: "Car wash", status: "DONE", startsAt: new Date("2026-12-14T06:00:00Z"), residentName: "Maryam", unit };
        expect(serviceEvent(row, { kind: "unit" })).toEqual({ id: "services:r1:request", type: "service", kind: "ordered", at: "2026-12-14T06:00:00.000Z", title: "Car wash", code: "SRV-000002", href: "/service-requests/r1", status: "DONE", place: null, who: "Maryam" });
        expect(serviceEvent(row, { kind: "building" }).place).toEqual({ label: "U-0301", href: "/locations/units/u1" });
    });

    it("maps a form with the moment it was closed", () => {
        const row = { id: "i1", code: "INS-000001", kind: "MOVE_OUT" as const, status: "SIGNED", createdAt: new Date("2026-12-01T06:00:00Z"), closedAt: new Date("2026-12-02T06:00:00Z"), residentName: "Omar", unit };
        expect(inspectionEvent(row, { kind: "unit" })).toMatchObject({ type: "inspection", title: "Move-out form", href: "/inspections/i1", endAt: "2026-12-02T06:00:00.000Z" });
        expect(inspectionEvent({ ...row, closedAt: null }, { kind: "unit" }).endAt).toBeNull();
    });
});
