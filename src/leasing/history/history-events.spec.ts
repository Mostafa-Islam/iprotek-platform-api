/**
 * File: src/leasing/history/history-events.spec.ts
 * Purpose: Checks the contract step → history event mapping (title, kind, current status, place on a building history).
 *          Run: npm test
 */
import { contractEvent, type ContractEventRow } from "./history-events.js";

const row: ContractEventRow = {
    id: "e1",
    type: "STATUS_CHANGED",
    message: "Activated (moved in 2026-12-01) — Ahmed added as Master Tenant",
    actorName: "IMS Admin",
    at: new Date("2026-12-01T07:00:00Z"),
    contract: { id: "k1", code: "LSE-000004", kind: "TENANT_LEASE", status: "ACTIVE", units: [{ unit: { id: "u1", number: "U-0301" } }] },
};

describe("contractEvent", () => {
    it("maps a contract step to one lease event", () => {
        expect(contractEvent(row, { kind: "unit" })).toEqual({
            id: "leasing:e1:status_changed",
            type: "lease",
            kind: "status",
            at: "2026-12-01T07:00:00.000Z",
            title: "Lease LSE-000004 — Activated (moved in 2026-12-01) — Ahmed added as Master Tenant",
            code: "LSE-000004",
            href: "/contracts/k1",
            status: "ACTIVE",
            place: null,
            who: "IMS Admin",
        });
    });

    it("shows the unit on a building history, or the whole building for an agreement", () => {
        expect(contractEvent(row, { kind: "building" }).place).toEqual({ label: "U-0301", href: "/locations/units/u1" });
        const agreement = { ...row, type: "CREATED", contract: { ...row.contract, code: "MGT-0001", kind: "MANAGEMENT", units: [] } };
        expect(contractEvent(agreement, { kind: "building" })).toMatchObject({ kind: "created", title: expect.stringMatching(/^Management agreement MGT-0001/), place: { label: "Whole building", href: "/contracts/k1" } });
    });
});
