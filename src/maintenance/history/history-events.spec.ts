/**
 * File: src/maintenance/history/history-events.spec.ts
 * Purpose: Unit tests of the Maintenance history event mapping: work orders (PPM type, cost only when allowed,
 *          cancelled = no cost, same math as maintenanceCost), requests, the building-history place label, assets
 *          (install date as an all-day event, moves / status / disposal from audit rows, other edits ignored) and parts
 *          (a return's cost is negative), tenant visits (Step 35: titles per step, resident marked, contact changes hidden).
 */
import { maintenanceCost } from "../reports/report-math.js";
import { appointmentEvent, assetAuditEvent, assetInstalledEvent, defectEvent, partEvent, placeOf, workOrderEvent, workRequestEvent, type AppointmentEventRow, type WorkOrderRow } from "./history-events.js";

const unitView = { kind: "unit" as const };
const buildingView = { kind: "building" as const };
const at = new Date("2026-11-02T06:30:00.000Z");
const place = { unitId: "u1", level: { code: "03" }, unit: { number: "U-0301" } };

// A work order with 100 labor + 2 × 25 parts (1 returned) = 125
const wo = (over: Partial<WorkOrderRow> = {}): WorkOrderRow => ({
    id: "w1",
    woNumber: "WO-000010",
    title: "AC leaking",
    status: "COMPLETED",
    createdAt: at,
    completedAt: new Date("2026-11-03T09:00:00.000Z"),
    ppmPlan: null,
    assignees: [{ name: "Ali" }, { name: "Sam" }],
    vendor: null,
    laborCost: "100",
    parts: [{ quantity: "2", returnedQuantity: "1", unitCost: "25" }],
    ...place,
    ...over,
});

describe("work-order events", () => {
    it("maps a work order with its code, link, status, assignees, completion and cost", () => {
        const e = workOrderEvent(wo(), unitView, true);
        expect(e).toMatchObject({ id: "work-orders:w1:created", type: "work-order", code: "WO-000010", href: "/work-orders/w1", status: "COMPLETED", who: "Ali, Sam", cost: 125, endAt: "2026-11-03T09:00:00.000Z", place: null });
        expect(e.cost).toBe(maintenanceCost([wo()]).total); // the one cost rule
    });

    it("is type PPM when a plan made it", () => {
        const e = workOrderEvent(wo({ ppmPlan: { planNumber: "PPM-0002" } }), unitView, true);
        expect(e.type).toBe("ppm");
        expect(e.title).toContain("PPM-0002");
    });

    it("hides the cost without the right to see it, and has none when cancelled", () => {
        expect(workOrderEvent(wo(), unitView, false).cost).toBeNull();
        expect(workOrderEvent(wo({ status: "CANCELLED" }), unitView, true).cost).toBeNull();
    });

    it("names the vendor when nobody is assigned", () => {
        expect(workOrderEvent(wo({ assignees: [], vendor: { name: "CoolAir" } }), unitView, true).who).toBe("CoolAir");
    });
});

describe("place label (building history)", () => {
    it("shows level / unit with a link to the unit, nothing on the unit history or for the whole building", () => {
        expect(placeOf(buildingView, place)).toEqual({ label: "03 / U-0301", href: "/locations/units/u1" });
        expect(placeOf(unitView, place)).toBeNull();
        expect(placeOf(buildingView, { unitId: null, level: null, unit: null })).toBeNull();
    });

    it("work requests carry it too", () => {
        const e = workRequestEvent({ id: "r1", requestNumber: "WR-000003", title: "Door", status: "SUBMITTED", createdAt: at, requesterName: "Mona", ...place }, buildingView);
        expect(e).toMatchObject({ type: "work-request", code: "WR-000003", href: "/work-requests/r1", who: "Mona", place: { label: "03 / U-0301" } });
    });
});

describe("asset events", () => {
    const asset = { id: "a1", assetCode: "AST-00001", name: "Split AC", createdAt: at, ...place };

    it("an install date is an all-day event at midnight in the company time zone", () => {
        const e = assetInstalledEvent({ ...asset, installDate: new Date("2026-03-01T00:00:00.000Z") }, unitView, "Asia/Qatar");
        expect(e).toMatchObject({ kind: "installed", allDay: true, at: "2026-02-28T21:00:00.000Z", title: "Installed Split AC" });
    });

    it("without an install date it is the registration time", () => {
        expect(assetInstalledEvent({ ...asset, installDate: null }, unitView, "Asia/Qatar")).toMatchObject({ kind: "installed", allDay: false, at: at.toISOString() });
    });

    const row = (action: string, changes: unknown) => ({ id: "l1", action, entityId: "a1", entityCode: "AST-00001", summary: "Edited asset Split AC", changes, actorName: "Admin", createdAt: at });

    it("moves and status changes become events; other edits don't", () => {
        expect(assetAuditEvent(row("UPDATE", { place: { from: "PRL / 03 / U-0301", to: "PRL / 04 / U-0401" } }), "Admin")).toMatchObject({
            kind: "moved",
            title: "AST-00001: moved PRL / 03 / U-0301 → PRL / 04 / U-0401",
            href: "/assets/a1",
        });
        expect(assetAuditEvent(row("STATUS_CHANGE", { status: { from: "ACTIVE", to: "DISPOSED" } }), "Admin")).toMatchObject({ kind: "disposed", title: "AST-00001: status Active → Disposed" });
        expect(assetAuditEvent(row("STATUS_CHANGE", { status: { from: "ACTIVE", to: "OUT_OF_SERVICE" } }), "Admin")?.kind).toBe("status");
        expect(assetAuditEvent(row("UPDATE", { brand: { from: "LG", to: "Gree" } }), "Admin")).toBeNull();
        expect(assetAuditEvent(row("DELETE", null), "Admin")).toMatchObject({ kind: "deleted", href: null });
    });
});

describe("part events", () => {
    const move = (type: string) => ({
        id: "m1",
        type,
        quantity: "2",
        unitCost: "12.5",
        actorName: "Ali",
        createdAt: at,
        part: { id: "p1", partCode: "PRT-00001", name: "Air filter", unit: "PCS" as const },
        workOrder: { woNumber: "WO-000010", ...place },
    });

    it("an issue costs quantity × the cost frozen at that moment; a return is negative", () => {
        expect(partEvent(move("ISSUE"), unitView, true)).toMatchObject({ kind: "issue", title: "Issued 2 pcs Air filter to WO-000010", cost: 25, href: "/parts/p1" });
        expect(partEvent(move("RETURN"), unitView, true)).toMatchObject({ kind: "return", title: "Returned 2 pcs Air filter from WO-000010", cost: -25 });
        expect(partEvent(move("ISSUE"), unitView, false).cost).toBeNull();
    });
});

describe("defect events (Step 36)", () => {
    const defect = {
        id: "d1",
        defectNumber: "DEF-000004",
        title: "Water seepage at ceiling",
        status: "SENT",
        createdAt: new Date("2026-11-02T08:00:00.000Z"),
        closedAt: null,
        reporterName: "Fatima",
        backCharge: false,
        vendor: { name: "Al Jazeera Contracting" } as { name: string } | null,
        unitId: "u1",
        level: { code: "03" },
        unit: { number: "U-0301" },
    };

    it("is a 'defect' event with its status, link, and the contractor as who", () => {
        const e = defectEvent(defect, { kind: "building" });
        expect(e).toMatchObject({ id: "defects:d1:reported", type: "defect", kind: "reported", code: "DEF-000004", href: "/defects/d1", status: "SENT", who: "Al Jazeera Contracting" });
        expect(e.place).toEqual({ label: "03 / U-0301", href: "/locations/units/u1" });
    });

    it("names the finder before sending, and marks a back-charge", () => {
        expect(defectEvent({ ...defect, vendor: null }, { kind: "unit" }).who).toBe("Fatima");
        expect(defectEvent({ ...defect, backCharge: true }, { kind: "unit" }).title).toBe("Water seepage at ceiling (back-charge)");
    });
});

describe("tenant visit events", () => {
    const visit = (over: Partial<AppointmentEventRow> = {}): AppointmentEventRow => ({
        id: "e1",
        type: "CONFIRMED",
        startsAt: new Date("2026-12-14T06:00:00.000Z"),
        endsAt: new Date("2026-12-14T08:00:00.000Z"),
        fromStartsAt: null,
        fromEndsAt: null,
        note: null,
        actorType: "OFFICE",
        actorName: "Office",
        at,
        appointment: { contactName: "Fatima", workOrder: { id: "w1", woNumber: "WO-000010", ...place } },
        ...over,
    });

    it("titles each step with the window in the company time zone and links the work order", () => {
        expect(appointmentEvent(visit(), buildingView, "Asia/Qatar")).toMatchObject({
            id: "appointments:e1:confirmed",
            type: "appointment",
            kind: "confirmed",
            title: "Visit confirmed: 14 Dec 2026, 09:00–11:00",
            code: "WO-000010",
            href: "/work-orders/w1",
            place: { label: "03 / U-0301", href: "/locations/units/u1" },
        });
        const moved = visit({ type: "RESCHEDULED", fromStartsAt: new Date("2026-12-13T06:00:00.000Z"), fromEndsAt: new Date("2026-12-13T07:00:00.000Z") });
        expect(appointmentEvent(moved, unitView, "Asia/Qatar")?.title).toBe("Visit moved from 13 Dec 2026, 09:00–10:00 to 14 Dec 2026, 09:00–11:00");
        expect(appointmentEvent(visit({ type: "CREATED", startsAt: null, endsAt: null }), unitView, "Asia/Qatar")?.title).toBe("Visit to book with Fatima");
    });

    it("adds the reason to no access, marks the resident and hides contact changes", () => {
        expect(appointmentEvent(visit({ type: "NO_ACCESS", note: "Nobody home" }), unitView, "Asia/Qatar")?.title).toBe("No access: 14 Dec 2026, 09:00–11:00 — Nobody home");
        expect(appointmentEvent(visit({ actorType: "RESIDENT", actorName: "Fatima" }), unitView, "Asia/Qatar")?.who).toBe("Fatima (resident)");
        expect(appointmentEvent(visit({ type: "CONTACT_CHANGED" }), unitView, "Asia/Qatar")).toBeNull();
    });
});
