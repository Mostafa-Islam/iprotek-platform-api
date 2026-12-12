/**
 * File: src/maintenance/reports/report-math.spec.ts
 * Purpose: Unit tests of the report maths: averages, percentages, overdue, counting, periods, PPM compliance,
 *          technician performance, net parts cost and the DLP contractor figures (Step 36).
 */
import {
    averageHours,
    contractorPerformance,
    countBy,
    defectFigures,
    type DefectReportRow,
    isOverdue,
    maintenanceCost,
    partsCost,
    percent,
    periodKey,
    periodLabel,
    periodsBetween,
    ppmCompliance,
    technicianPerformance,
} from "./report-math.js";

const at = (s: string) => new Date(s);
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("averageHours / percent", () => {
    it("averages hours and skips missing or negative ends", () => {
        expect(
            averageHours([
                { from: at("2026-12-01T08:00:00Z"), to: at("2026-12-01T10:00:00Z") }, // 2 h
                { from: at("2026-12-01T08:00:00Z"), to: at("2026-12-01T12:30:00Z") }, // 4.5 h
                { from: at("2026-12-01T08:00:00Z"), to: null },
                { from: at("2026-12-01T08:00:00Z"), to: at("2026-12-01T07:00:00Z") }, // before the start
            ]),
        ).toBe(3.3);
        expect(averageHours([])).toBeNull();
    });

    it("gives null for a percentage of nothing", () => {
        expect(percent(1, 3)).toBe(33.3);
        expect(percent(0, 0)).toBeNull();
    });
});

describe("isOverdue / countBy", () => {
    const today = day("2026-12-09");
    it("is overdue only when open and due before today", () => {
        expect(isOverdue({ status: "OPEN", dueDate: day("2026-12-08") }, today)).toBe(true);
        expect(isOverdue({ status: "ON_HOLD", dueDate: day("2026-12-09") }, today)).toBe(false); // due today
        expect(isOverdue({ status: "COMPLETED", dueDate: day("2026-12-01") }, today)).toBe(false);
        expect(isOverdue({ status: "OPEN", dueDate: null }, today)).toBe(false);
    });

    it("counts by label, largest first", () => {
        expect(countBy(["a", "b", "b", "c", "c"], (x) => x)).toEqual([
            { label: "b", value: 2 },
            { label: "c", value: 2 },
            { label: "a", value: 1 },
        ]);
    });
});

describe("periods", () => {
    it("keys months and Monday weeks", () => {
        expect(periodKey("2026-12-09", "month")).toBe("2026-12");
        expect(periodKey("2026-12-09", "week")).toBe("2026-12-07"); // Wednesday → its Monday
        expect(periodKey("2026-12-06", "week")).toBe("2026-11-30"); // Sunday → the Monday before
    });

    it("lists every period of the range, empty ones too", () => {
        expect(periodsBetween("2026-10-15", "2027-01-02", "month")).toEqual(["2026-10", "2026-11", "2026-12", "2027-01"]);
        expect(periodsBetween("2026-12-01", "2026-12-20", "week")).toEqual(["2026-11-30", "2026-12-07", "2026-12-14"]);
    });

    it("has days too (dashboard trend)", () => {
        expect(periodKey("2026-12-09", "day")).toBe("2026-12-09");
        expect(periodsBetween("2026-11-29", "2026-12-02", "day")).toEqual(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);
        expect(periodLabel("2026-12-02", "day")).toBe("02 Dec");
    });

    it("labels periods", () => {
        expect(periodLabel("2026-12", "month")).toBe("Dec 2026");
        expect(periodLabel("2026-12-07", "week")).toBe("Week of 07 Dec 2026");
    });
});

describe("ppmCompliance", () => {
    const today = "2026-12-09";
    const rows = [
        { dueDate: "2026-11-05", status: "CLOSED", completedOn: "2026-11-05" }, // on time
        { dueDate: "2026-11-10", status: "COMPLETED", completedOn: "2026-11-12" }, // late
        { dueDate: "2026-11-20", status: "OPEN", completedOn: null }, // overdue
        { dueDate: "2026-11-25", status: "CANCELLED", completedOn: null }, // not counted in the rate
        { dueDate: "2026-12-05", status: "COMPLETED", completedOn: "2026-12-04" }, // on time
        { dueDate: "2026-12-20", status: "OPEN", completedOn: null }, // upcoming: not counted
    ];

    it("buckets per month and computes the rate without cancelled / upcoming work", () => {
        const { buckets, total } = ppmCompliance(rows, today, "2026-11-01", "2026-12-31", "month");
        expect(buckets.map((b) => b.key)).toEqual(["2026-11", "2026-12"]);
        expect(buckets[0]).toMatchObject({ planned: 4, completed: 2, onTime: 1, late: 1, overdue: 1, cancelled: 1, upcoming: 0, compliance: 33.3 });
        expect(buckets[1]).toMatchObject({ planned: 2, completed: 1, onTime: 1, upcoming: 1, compliance: 100 });
        expect(total).toMatchObject({ planned: 6, onTime: 2, late: 1, overdue: 1, cancelled: 1, upcoming: 1, compliance: 50 });
    });

    it("has no rate when nothing was due yet", () => {
        const { total } = ppmCompliance([{ dueDate: "2026-12-20", status: "OPEN", completedOn: null }], today, "2026-12-01", "2026-12-31", "month");
        expect(total.compliance).toBeNull();
    });
});

describe("technicianPerformance", () => {
    const today = day("2026-12-09");
    const orders = [
        { status: "COMPLETED", dueDate: null, createdAt: at("2026-12-01T08:00:00Z"), completedAt: at("2026-12-01T12:00:00Z"), assigneeIds: ["a", "b"] },
        { status: "OPEN", dueDate: day("2026-12-05"), createdAt: at("2026-12-02T08:00:00Z"), completedAt: null, assigneeIds: ["a"] },
        { status: "CANCELLED", dueDate: null, createdAt: at("2026-12-03T08:00:00Z"), completedAt: null, assigneeIds: ["a"] },
    ];

    it("counts per assignee (a work order with two staff counts for both)", () => {
        const rows = technicianPerformance(orders, today);
        expect(rows[0]).toEqual({ staffId: "a", assigned: 3, completed: 1, open: 1, overdue: 1, avgCompletionHours: 4, completionRate: 50 });
        expect(rows[1]).toEqual({ staffId: "b", assigned: 1, completed: 1, open: 0, overdue: 0, avgCompletionHours: 4, completionRate: 100 });
    });

    it("can keep one technician only", () => {
        expect(technicianPerformance(orders, today, "b").map((r) => r.staffId)).toEqual(["b"]);
    });
});

describe("partsCost", () => {
    it("is (issued − returned) × frozen cost, from Decimal-like values", () => {
        expect(partsCost([{ quantity: "5", returnedQuantity: "2", unitCost: "12.5" }, { quantity: 1, returnedQuantity: 0, unitCost: 3.33 }])).toBe(40.83);
    });
});

// THE maintenance cost (asset costs card + unit / building history)
describe("maintenanceCost", () => {
    it("adds labor and net parts, leaving cancelled work orders out", () => {
        const cost = maintenanceCost([
            { status: "COMPLETED", laborCost: "100.50", parts: [{ quantity: "2", returnedQuantity: "1", unitCost: "25" }] },
            { status: "OPEN", laborCost: null, parts: [{ quantity: "1", returnedQuantity: "0", unitCost: "10.25" }] },
            { status: "CANCELLED", laborCost: "999", parts: [{ quantity: "5", returnedQuantity: "0", unitCost: "100" }] },
        ]);
        expect(cost).toEqual({ laborCost: 100.5, partsCost: 35.25, total: 135.75, workOrders: 2 });
    });

    it("is zero for no work orders", () => {
        expect(maintenanceCost([])).toEqual({ laborCost: 0, partsCost: 0, total: 0, workOrders: 0 });
    });
});

describe("DLP contractor figures (Step 36)", () => {
    const today = new Date("2026-12-12T00:00:00.000Z");
    const row = (over: Partial<DefectReportRow>): DefectReportRow => ({
        vendorName: "Al Jazeera",
        status: "SENT",
        sentAt: new Date("2026-12-01T06:00:00Z"),
        targetDate: new Date("2026-12-10T00:00:00Z"),
        rectifiedAt: null,
        rectifiedOn: null,
        reopenCount: 0,
        backCharge: false,
        backChargeCost: 0,
        ...over,
    });

    it("counts open, overdue (with the contractor, past the fix-by date) and never-sent defects apart", () => {
        const f = defectFigures(
            [
                row({}), // overdue (target 10 Dec, today 12 Dec)
                row({ status: "INSPECTED", targetDate: new Date("2026-12-20T00:00:00Z") }), // open, on time
                row({ status: "RECTIFIED", rectifiedAt: new Date("2026-12-05T06:00:00Z"), rectifiedOn: "2026-12-05" }), // waiting for us — never overdue
                row({ vendorName: null, status: "REPORTED", sentAt: null, targetDate: null }), // not sent
            ],
            today,
        );
        expect(f).toMatchObject({ sent: 3, open: 3, overdue: 1, rectified: 1 });
    });

    it("measures fixed within the fix-by date and the average days sent → rectified", () => {
        const f = defectFigures(
            [
                row({ status: "CLOSED", rectifiedAt: new Date("2026-12-05T06:00:00Z"), rectifiedOn: "2026-12-05" }), // 4 days, on time
                row({ status: "CLOSED", rectifiedAt: new Date("2026-12-11T06:00:00Z"), rectifiedOn: "2026-12-11" }), // 10 days, late
                row({ status: "CLOSED", rectifiedAt: new Date("2026-12-10T06:00:00Z"), rectifiedOn: "2026-12-10" }), // fix-by day itself = on time
            ],
            today,
        );
        expect(f.withinTarget).toBe(66.7);
        expect(f.avgDaysToRectify).toBe(7.7);
        expect(defectFigures([row({})], today).withinTarget).toBeNull(); // nothing rectified → "—", never 0 %
    });

    it("adds up back-charges and reopened defects", () => {
        const f = defectFigures([row({ status: "CONVERTED", backCharge: true, backChargeCost: 1250.5 }), row({ status: "REOPENED", reopenCount: 2 })], today);
        expect(f).toMatchObject({ backCharged: 1, backChargeCost: 1250.5, reopened: 1 });
    });

    it("gives one row per contractor (never-sent left out), most defects first", () => {
        const rows = contractorPerformance([row({}), row({ vendorName: "Doha MEP" }), row({ vendorName: "Doha MEP" }), row({ vendorName: null, sentAt: null })], today);
        expect(rows.map((r) => [r.contractor, r.sent])).toEqual([
            ["Doha MEP", 2],
            ["Al Jazeera", 1],
        ]);
    });
});
