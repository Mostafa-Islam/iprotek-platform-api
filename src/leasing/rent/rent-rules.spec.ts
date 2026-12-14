/**
 * File: src/leasing/rent/rent-rules.spec.ts
 * Purpose: Unit tests of THE rent rules (Step 39, no database): the schedule (frequency, free months, pro-rated last part,
 *          end-of-month starts), cheque suggestions, balance / status / arrears + aging (and that the database range says the
 *          same as the rule), allocation (oldest first, linked first, typed splits), the statement and amounts in words.
 *          Run: npm test
 */
import { allocateOldestFirst, splitProblem, type OpenInstallment } from "./allocation.js";
import { amountInWords } from "./amount-in-words.js";
import { AGING_BUCKETS, arrearsDueDates, arrearsInfo, balanceOf, installmentStatus } from "./arrears-rules.js";
import { addDaysIso } from "../contracts/lease-rules.js";
import { sumMoney } from "./money.js";
import { rentSchedule, suggestCheques } from "./rent-schedule.js";
import { statementLines } from "./statement.js";

const terms = { startDate: "2026-01-01", endDate: "2026-12-31", monthlyRent: 9000, paymentFrequency: "MONTHLY" as const, freeMonths: 0 };

describe("rent schedule", () => {
    it("makes one installment per period, due on its first day", () => {
        const monthly = rentSchedule(terms);
        expect(monthly).toHaveLength(12);
        expect(monthly[0]).toEqual({ number: 1, periodStart: "2026-01-01", periodEnd: "2026-01-31", dueDate: "2026-01-01", amount: 9000 });
        expect(monthly[11]).toMatchObject({ number: 12, dueDate: "2026-12-01", periodEnd: "2026-12-31" });
        expect(rentSchedule({ ...terms, paymentFrequency: "QUARTERLY" }).map((r) => [r.dueDate, r.amount])).toEqual([["2026-01-01", 27000], ["2026-04-01", 27000], ["2026-07-01", 27000], ["2026-10-01", 27000]]);
        expect(rentSchedule({ ...terms, paymentFrequency: "HALF_YEARLY" })).toHaveLength(2);
        expect(rentSchedule({ ...terms, paymentFrequency: "YEARLY" })).toEqual([{ number: 1, periodStart: "2026-01-01", periodEnd: "2026-12-31", dueDate: "2026-01-01", amount: 108000 }]);
    });

    it("leaves out the free months at the start (the last period is shorter)", () => {
        const monthly = rentSchedule({ ...terms, freeMonths: 1 });
        expect(monthly).toHaveLength(11);
        expect(monthly[0].dueDate).toBe("2026-02-01");
        // Quarterly after 1 free month: 3 + 3 + 3 + 2 months
        expect(rentSchedule({ ...terms, freeMonths: 1, paymentFrequency: "QUARTERLY" }).map((r) => r.amount)).toEqual([27000, 27000, 27000, 18000]);
    });

    it("pro-rates the last part-month by days", () => {
        // 1 Jan → 10 Mar: two months + 10 of the 31 days of March
        const rows = rentSchedule({ ...terms, endDate: "2026-03-10" });
        expect(rows.map((r) => r.amount)).toEqual([9000, 9000, 2903.23]);
        expect(rows[2].periodEnd).toBe("2026-03-10");
        // The same inside one quarterly installment
        expect(rentSchedule({ ...terms, endDate: "2026-03-10", paymentFrequency: "QUARTERLY" }).map((r) => r.amount)).toEqual([20903.23]);
    });

    it("counts from the start date, so a lease from the 31st doesn't drift", () => {
        expect(rentSchedule({ ...terms, startDate: "2026-01-31", endDate: "2026-05-30" }).map((r) => r.dueDate)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
    });

    it("has nothing to bill without rent", () => {
        expect(rentSchedule({ ...terms, monthlyRent: 0 })).toEqual([]);
    });
});

describe("cheque suggestions", () => {
    const open = rentSchedule(terms).map((r) => ({ number: r.number, dueDate: r.dueDate, balance: r.amount }));

    it("one cheque per installment, or several installments per cheque", () => {
        expect(suggestCheques(open, 12, 0)).toHaveLength(12);
        const four = suggestCheques(open, 4, 0);
        expect(four.map((c) => [c.installmentNumber, c.amount])).toEqual([[1, 27000], [4, 27000], [7, 27000], [10, 27000]]);
        expect(sumMoney(suggestCheques(open, 5, 0).map((c) => c.amount))).toBe(108000); // uneven groups lose nothing
    });

    it("never more than agreed or than what is open", () => {
        expect(suggestCheques(open.slice(0, 4), 12, 0)).toHaveLength(4); // quarterly lease with the default 12 cheques
        expect(suggestCheques(open, 12, 12)).toEqual([]);
        expect(suggestCheques(open.slice(10), 12, 10)).toHaveLength(2);
    });
});

describe("installment status + arrears", () => {
    it("says the status from the amounts", () => {
        const i = (paidAmount: number, waivedAmount = 0) => ({ amount: 9000, paidAmount, waivedAmount });
        expect([installmentStatus(i(0)), installmentStatus(i(0.01)), installmentStatus(i(9000)), installmentStatus(i(4000, 5000))]).toEqual(["DUE", "PART_PAID", "PAID", "WAIVED"]);
        expect(balanceOf(i(4000))).toBe(5000);
        expect(balanceOf({ ...i(0), status: "CANCELLED" })).toBe(0);
    });

    it("is late only after the grace days", () => {
        const due = { status: "DUE", dueDate: "2026-12-01" };
        expect(arrearsInfo(due, "2026-12-06", 5)).toEqual({ overdue: false, daysLate: 0, bucket: null }); // the last grace day
        expect(arrearsInfo(due, "2026-12-07", 5)).toEqual({ overdue: true, daysLate: 6, bucket: "0-30" });
        expect(arrearsInfo({ ...due, status: "PAID" }, "2027-12-07", 5).overdue).toBe(false);
        expect(arrearsInfo({ ...due, status: "CANCELLED" }, "2027-12-07", 5).overdue).toBe(false);
        expect(arrearsInfo(due, "2026-12-31", 5).bucket).toBe("0-30");
        expect(arrearsInfo(due, "2027-01-01", 5).bucket).toBe("31-60");
        expect(arrearsInfo(due, "2027-03-01", 5).bucket).toBe("61-90");
        expect(arrearsInfo(due, "2027-03-02", 5).bucket).toBe("over-90");
    });

    it("the database range and the rule agree on every day and bucket", () => {
        const today = "2026-12-14";
        for (const grace of [0, 5, 30]) {
            for (let back = -5; back <= 130; back++) {
                const dueDate = addDaysIso(today, -back);
                const rule = arrearsInfo({ status: "DUE", dueDate }, today, grace);
                const inRange = (b?: (typeof AGING_BUCKETS)[number]) => {
                    const { from, before } = arrearsDueDates(today, grace, b);
                    return dueDate < before && (!from || dueDate >= from);
                };
                expect([grace, back, inRange()]).toEqual([grace, back, rule.overdue]);
                expect([grace, back, AGING_BUCKETS.filter((b) => inRange(b))]).toEqual([grace, back, rule.bucket ? [rule.bucket] : []]);
            }
        }
    });
});

describe("allocation", () => {
    const open: OpenInstallment[] = [
        { id: "b", number: 2, dueDate: "2026-02-01", balance: 9000 },
        { id: "a", number: 1, dueDate: "2026-01-01", balance: 4000.5 },
        { id: "c", number: 3, dueDate: "2026-03-01", balance: 9000 },
    ];

    it("pays the oldest first; what doesn't fit is left", () => {
        expect(allocateOldestFirst(5000, open)).toEqual({ lines: [{ installmentId: "a", amount: 4000.5 }, { installmentId: "b", amount: 999.5 }], left: 0 });
        expect(allocateOldestFirst(30000, open).left).toBe(7999.5);
    });

    it("a cheque pays its own installment first", () => {
        expect(allocateOldestFirst(10000, open, "c").lines).toEqual([{ installmentId: "c", amount: 9000 }, { installmentId: "a", amount: 1000 }]);
    });

    it("checks a typed split", () => {
        expect(splitProblem(5000, [{ installmentId: "b", amount: 5000 }], open)).toBeNull();
        expect(splitProblem(5000, [{ installmentId: "b", amount: 4000 }], open)).toContain("adds up to QAR 4,000.00");
        expect(splitProblem(9500, [{ installmentId: "b", amount: 9500 }], open)).toContain("only needs QAR 9,000.00");
        expect(splitProblem(2, [{ installmentId: "b", amount: 1 }, { installmentId: "b", amount: 1 }], open)).toContain("twice");
        expect(splitProblem(1, [{ installmentId: "x", amount: 1 }], open)).toContain("not open any more");
        expect(splitProblem(5000, [{ installmentId: "b", amount: 4000 }], open, false)).toBeNull(); // credit: part of it is fine
    });
});

describe("statement", () => {
    it("runs charges, waivers and payments up to today", () => {
        const i = (number: number, dueDate: string, over = {}) => ({ number, periodStart: dueDate, periodEnd: dueDate, dueDate, amount: 9000, waivedAmount: 0, status: "DUE", settledBefore: false, ...over });
        const { lines, balance } = statementLines(
            [i(1, "2026-01-01", { settledBefore: true, status: "WAIVED", waivedAmount: 9000 }), i(2, "2026-02-01"), i(3, "2026-03-01", { waivedAmount: 1000 }), i(4, "2026-04-01", { status: "CANCELLED" }), i(5, "2026-05-01")],
            [{ receivedOn: "2026-02-01", amount: 9000, status: "ACTIVE", text: "Payment" }, { receivedOn: "2026-02-05", amount: 500, status: "VOIDED", text: "Wrong" }],
            "2026-04-15",
        );
        expect(lines.map((l) => l.balance)).toEqual([9000, 0, 9000, 8000]);
        expect(balance).toBe(8000);
    });
});

describe("amount in words", () => {
    it("writes riyals and dirhams", () => {
        expect(amountInWords(9000.5)).toBe("Nine thousand Qatari riyals and fifty dirhams only");
        expect(amountInWords(1)).toBe("One Qatari riyal only");
        expect(amountInWords(0.25)).toBe("Twenty-five dirhams only");
        expect(amountInWords(12345)).toBe("Twelve thousand three hundred and forty-five Qatari riyals only");
        expect(amountInWords(108001)).toBe("One hundred and eight thousand and one Qatari riyals only");
        expect(amountInWords(2000000)).toBe("Two million Qatari riyals only");
    });
});
