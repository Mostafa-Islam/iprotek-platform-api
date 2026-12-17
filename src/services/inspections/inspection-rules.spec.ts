/**
 * File: src/services/inspections/inspection-rules.spec.ts
 * Purpose: Checks the move-in / move-out form rules: who gets one, its checklist, locking, signing, damages. Run: npm test
 */
import { closesForm, closeUnsignedProblem, damageProblem, editProblem, isWorse, needsForm, signProblem, startingItems, startingKeys, type Party } from "./inspection-rules.js";

const template = { rooms: [{ name: "Kitchen", items: ["Walls", "Sink"] }, { name: "Bath", items: ["Tiles"] }], keys: ["Main door"] };
const full = { status: "OPEN" as const, signed: [] as Party[], inspectedOn: "2026-12-16", items: [{ condition: "GOOD" }] };

describe("a new form", () => {
    it("is made for the unit holder only", () => {
        expect(["owner", "master_tenant", "member", "tenant_member"].map(needsForm)).toEqual([true, true, false, false]);
    });

    it("takes the template, or the move-in checklist linked item by item", () => {
        expect(startingItems(template, null)).toEqual([
            { room: "Kitchen", name: "Walls", sortOrder: 0, moveInItemId: null },
            { room: "Kitchen", name: "Sink", sortOrder: 1, moveInItemId: null },
            { room: "Bath", name: "Tiles", sortOrder: 2, moveInItemId: null },
        ]);
        expect(startingItems(template, [{ id: "a", room: "Hall", name: "Door" }])).toEqual([{ room: "Hall", name: "Door", sortOrder: 0, moveInItemId: "a" }]);
        expect(startingKeys(template, [])).toEqual([{ name: "Main door", sortOrder: 0 }]);
        expect(startingKeys(template, [{ name: "Card" }])).toEqual([{ name: "Card", sortOrder: 0 }]);
    });
});

describe("locking", () => {
    it("can be changed while open without a signature", () => {
        expect(editProblem({ status: "OPEN", signed: [] })).toBeNull();
    });

    it("is frozen by the first signature and locked when closed", () => {
        expect(editProblem({ status: "OPEN", signed: ["STAFF"] })).toContain("clear the signatures");
        for (const status of ["SIGNED", "UNSIGNED", "CANCELLED"] as const) expect(editProblem({ status, signed: ["STAFF", "RESIDENT"] })).toContain("can't be changed any more");
    });
});

describe("signing", () => {
    it("needs the date and every item checked", () => {
        expect(signProblem(full, "STAFF")).toBeNull();
        expect(signProblem({ ...full, inspectedOn: null }, "STAFF")).toContain("inspection date");
        expect(signProblem({ ...full, items: [{ condition: "GOOD" }, { condition: null }] }, "STAFF")).toContain("1 left");
        expect(signProblem({ ...full, items: [] }, "STAFF")).toContain("empty");
    });

    it("takes one signature per party and closes with both, in any order", () => {
        expect(signProblem({ ...full, signed: ["STAFF"] }, "STAFF")).toContain("already signed");
        expect(closesForm([], "RESIDENT")).toBe(false);
        expect(closesForm(["RESIDENT"], "STAFF")).toBe(true);
    });

    it("closes without the resident only after the staff signature", () => {
        expect(closeUnsignedProblem(full)).toContain("signs first");
        expect(closeUnsignedProblem({ ...full, signed: ["STAFF"] })).toBeNull();
        expect(closeUnsignedProblem({ ...full, signed: ["RESIDENT"] })).toContain("The resident signed");
        expect(closeUnsignedProblem({ ...full, status: "SIGNED", signed: ["STAFF", "RESIDENT"] })).toContain("can't be changed");
    });
});

describe("damages", () => {
    const item = { condition: "DAMAGED", workOrderId: null, depositClaimId: null };
    const out = { kind: "MOVE_OUT" as const, status: "SIGNED" as const };

    it("become a deduction or a work order after the form is closed, once each", () => {
        expect(damageProblem(out, item, "deduction")).toBeNull();
        expect(damageProblem({ ...out, status: "UNSIGNED" }, item, "work-order")).toBeNull();
        expect(damageProblem({ ...out, status: "OPEN" }, item, "deduction")).toContain("Finish the form first");
        expect(damageProblem(out, { ...item, depositClaimId: "c" }, "deduction")).toContain("already sent");
        expect(damageProblem(out, { ...item, depositClaimId: "c" }, "work-order")).toBeNull(); // both are fine
        expect(damageProblem(out, { ...item, workOrderId: "w" }, "work-order")).toContain("already has");
    });

    it("need a damaged item, and a move-out for the deposit", () => {
        expect(damageProblem(out, { ...item, condition: "FAIR" }, "deduction")).toContain("isn't damaged");
        expect(damageProblem({ ...out, kind: "MOVE_IN" }, item, "deduction")).toContain("Only damages of a move-out");
        expect(damageProblem({ ...out, kind: "MOVE_IN" }, item, "work-order")).toBeNull();
    });

    it("marks only what got worse", () => {
        expect(isWorse("GOOD", "DAMAGED")).toBe(true);
        expect(isWorse("DAMAGED", "DAMAGED")).toBe(false);
        expect(isWorse(null, "DAMAGED")).toBe(false);
    });
});
