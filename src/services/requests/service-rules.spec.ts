/**
 * File: src/services/requests/service-rules.spec.ts
 * Purpose: Checks the order rules (slots, hours, notice, who, car wash, arrears), the slot places, the grid and the status flow.
 *          Run: npm test
 */
import type { LocalWindow } from "../../common/slots/slot-rules.js";
import { canMoveServiceRequest, serviceRequestMoveError, USES_SLOT } from "./service-request-status.js";
import { orderProblem, serviceCells, slotFull, visitWindow, type OrderContext, type ServiceRules } from "./service-rules.js";

const TZ = "Asia/Qatar";
// Monday 14 Dec 2026; open Sunday–Thursday 08:00–12:00, visits of 90 minutes → 08:00, 09:30 (11:00 would end at 12:30)
const day = { open: "08:00", close: "12:00" };
const service: ServiceRules = {
    name: "Home cleaning",
    status: "ACTIVE",
    category: "CLEANING",
    durationMinutes: 90,
    openingHours: [day, day, day, day, day, null, null],
    capacity: 2,
    minNoticeHours: 12,
    maxAdvanceDays: 14,
    allowedTypes: ["owner", "master_tenant"],
};
const at = (start: string, date = "2026-12-14") => visitWindow(service, { date, start }, TZ) as LocalWindow;
const order = (over: Partial<OrderContext> = {}): OrderContext => ({ service, window: at("09:30"), residentType: "owner", arrearsReason: null, now: new Date("2026-12-13T06:00:00Z"), today: "2026-12-13", ...over });

describe("visitWindow", () => {
    it("lasts exactly one visit, in the company time zone", () => {
        expect(at("09:30")).toMatchObject({ startMin: 570, endMin: 660, startsAt: new Date("2026-12-14T06:30:00Z"), endsAt: new Date("2026-12-14T08:00:00Z") });
    });

    it("refuses a wrong time and a visit over midnight", () => {
        expect(visitWindow(service, { date: "2026-12-14", start: "9" }, TZ)).toEqual({ error: "Use the time format HH:MM" });
        expect(visitWindow(service, { date: "2026-12-14", start: "23:00" }, TZ)).toEqual({ error: "The visit must end the same day" });
    });
});

describe("orderProblem", () => {
    it("takes a good order", () => {
        expect(orderProblem(order())).toBeNull();
    });

    it("takes only the times of the list", () => {
        expect(orderProblem(order({ window: at("09:00") }))).toContain("visits start every 90 minutes from 08:00");
        expect(orderProblem(order({ window: at("11:00") }))).toContain("is open 08:00–12:00");
        expect(orderProblem(order({ window: at("08:00", "2026-12-18") }))).toContain("closed on Fridays");
    });

    it("checks notice and days ahead", () => {
        expect(orderProblem(order({ now: new Date("2026-12-13T19:00:00Z") }))).toContain("at least 12 hour(s) ahead");
        expect(orderProblem(order({ window: at("08:00", "2026-12-28") }))).toContain("at most 14 day(s) ahead");
    });

    it("checks the service, the resident type and the overdue rent block", () => {
        expect(orderProblem(order({ service: { ...service, status: "INACTIVE" } }))).toContain("can't be ordered now");
        expect(orderProblem(order({ residentType: "tenant_member" }))).toContain("tenant members");
        expect(orderProblem(order({ arrearsReason: "Rent overdue" }))).toContain("Rent overdue");
    });

    it("needs the plate and the spot for a car wash only", () => {
        const wash = { ...service, category: "CAR_WASH" };
        expect(orderProblem(order({ service: wash }))).toBe("Type the car plate");
        expect(orderProblem(order({ service: wash, carPlate: "123456" }))).toBe("Type the parking spot");
        expect(orderProblem(order({ service: wash, carPlate: "123456", parkingSpot: "B1-12" }))).toBeNull();
    });
});

describe("slots", () => {
    it("is full when every place is taken; the next slot doesn't count", () => {
        expect(slotFull(2, at("08:00"), [at("08:00")])).toBe(false);
        expect(slotFull(2, at("08:00"), [at("08:00"), at("08:00")])).toBe(true);
        expect(slotFull(1, at("08:00"), [at("09:30")])).toBe(false);
    });

    it("counts done visits, not refused or cancelled ones", () => {
        expect(USES_SLOT).toContain("DONE");
        expect(USES_SLOT).not.toContain("CANCELLED");
        expect(USES_SLOT).not.toContain("REJECTED");
    });

    it("draws the day: free places, full, and no slot inside the notice time", () => {
        const early = { tz: TZ, now: new Date("2026-12-13T06:00:00Z") };
        expect(serviceCells(service, "2026-12-14", early, [at("08:00"), at("08:00")]).map((c) => [c.start, c.state, c.left])).toEqual([["08:00", "full", 0], ["09:30", "free", 2]]);
        expect(serviceCells(service, "2026-12-14", { tz: TZ, now: new Date("2026-12-13T18:00:00Z") }, []).map((c) => c.state)).toEqual(["past", "free"]);
        expect(serviceCells(service, "2026-12-18", early, [])).toEqual([]);
    });
});

describe("status flow", () => {
    it("goes requested → approved → scheduled → in progress → done", () => {
        const steps = ["REQUESTED", "APPROVED", "SCHEDULED", "IN_PROGRESS", "DONE"] as const;
        for (let i = 0; i < steps.length - 1; i++) expect(canMoveServiceRequest(steps[i], steps[i + 1])).toBe(true);
        expect(canMoveServiceRequest("APPROVED", "IN_PROGRESS")).toBe(false);
        expect(canMoveServiceRequest("SCHEDULED", "SCHEDULED")).toBe(true); // someone else does it
    });

    it("has final states and readable messages", () => {
        for (const from of ["DONE", "REJECTED", "CANCELLED"] as const) expect(canMoveServiceRequest(from, "CANCELLED")).toBe(false);
        expect(serviceRequestMoveError("SRV-000001", "DONE", "CANCELLED")).toBe("SRV-000001 is already done");
        expect(serviceRequestMoveError("SRV-000001", "APPROVED", "IN_PROGRESS")).toContain("Assign");
    });
});
