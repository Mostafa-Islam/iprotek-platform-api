/**
 * File: src/leasing/rent/reports/rent-report-math.spec.ts
 * Purpose: Checks THE rent report numbers (Step 39): billed / collected / outstanding per month (cancelled out, waived off,
 *          deposits apart, exact dirhams) and the aging per lease. Run: npm test
 */
import { agingByLease, collectionBy, collectionTotals } from "./rent-report-math.js";

const bill = (dueDate: string, paidAmount: number, over = {}) => ({ dueDate, building: "Pearl", amount: 9000, paidAmount, waivedAmount: 0, status: "DUE", ...over });

describe("rent collection", () => {
    it("bills by due date and collects by payment date", () => {
        const lines = collectionBy(
            [bill("2026-11-01", 9000), bill("2026-12-01", 4000.1), bill("2026-12-05", 0, { status: "CANCELLED" }), bill("2026-12-07", 0, { waivedAmount: 9000, status: "WAIVED" })],
            [{ receivedOn: "2026-12-02", building: "Pearl", amount: 13000.1, method: "CASH" }, { receivedOn: "2026-12-09", building: "Pearl", amount: 500, method: "DEPOSIT" }],
            (r) => r.date.slice(0, 7),
        );
        expect(lines).toEqual([
            { label: "2026-11", billed: 9000, collected: 0, fromDeposits: 0, outstanding: 0 },
            { label: "2026-12", billed: 9000, collected: 13000.1, fromDeposits: 500, outstanding: 4999.9 },
        ]);
        expect(collectionTotals(lines)).toEqual({ billed: 18000, collected: 13000.1, fromDeposits: 500, outstanding: 4999.9, rate: 72.2 });
        expect(collectionTotals([]).rate).toBeNull();
    });
});

describe("arrears aging", () => {
    it("adds up per lease, biggest debt first", () => {
        const row = (contractId: string, balance: number, daysLate: number, bucket: "0-30" | "31-60" | "over-90") => ({ contractId, contract: contractId, tenant: "T", unit: "U", building: "Pearl", balance, daysLate, bucket });
        const lines = agingByLease([row("A", 9000, 10, "0-30"), row("B", 5000, 12, "0-30"), row("B", 7000.5, 100, "over-90")]);
        expect(lines.map((l) => [l.contract, l["0-30"], l["over-90"], l.total, l.oldestDays])).toEqual([["B", 5000, 7000.5, 12000.5, 100], ["A", 9000, 0, 9000, 10]]);
    });
});
