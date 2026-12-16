/**
 * File: src/leasing/monthly-reports/report-month.spec.ts
 * Purpose: Unit tests of the monthly owner report: month and day rules, clipped periods, held reports, arrears per unit, and
 *          that the PDF really renders (with and without an invoice, names: the English one, or the code + "(Arabic name)"). Run: npm test
 */
import { printableName } from "../../common/pdf/pdf.js";
import { renderOwnerReport, type OwnerReportData } from "./owner-report-pdf.js";
import { arrearsByUnit, invoicePeriod, isMonthOver, isReportDay, monthPeriod, nextMonth, previousMonth, reportPeriod, reportState } from "./report-month.js";

const monthly = { startDate: "2026-01-01", endDate: "2027-12-31", frequency: "MONTHLY" as const };
const quarterly = { ...monthly, frequency: "QUARTERLY" as const };

describe("months", () => {
    it("reports the month before, also over the new year", () => {
        expect(previousMonth("2026-12-05")).toBe("2026-11");
        expect(previousMonth("2027-01-31")).toBe("2026-12");
        expect(nextMonth("2026-12")).toBe("2027-01");
        expect(monthPeriod("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    });

    it("starts on the chosen day and catches up later in the month", () => {
        expect([4, 5, 20].map((d) => isReportDay(`2026-12-${String(d).padStart(2, "0")}`, 5))).toEqual([false, true, true]);
        expect(isMonthOver("2026-12", "2026-12-31")).toBe(false);
        expect(isMonthOver("2026-12", "2027-01-01")).toBe(true);
    });
});

describe("periods", () => {
    it("clips the month to the agreement", () => {
        expect(reportPeriod({ ...monthly, startDate: "2026-11-10" }, "2026-11")).toEqual({ start: "2026-11-10", end: "2026-11-30" });
        expect(reportPeriod({ ...monthly, endDate: "2026-11-15" }, "2026-11")).toEqual({ start: "2026-11-01", end: "2026-11-15" });
        expect(reportPeriod({ ...monthly, endDate: "2026-10-31" }, "2026-11")).toBeNull();
        expect(reportPeriod({ ...monthly, startDate: "2026-12-01" }, "2026-11")).toBeNull();
    });

    it("has an invoice every month, or in the last month of the quarter", () => {
        expect(invoicePeriod(monthly, "2026-11")).toEqual({ start: "2026-11-01", end: "2026-11-30" });
        expect(invoicePeriod(quarterly, "2026-11")).toBeNull();
        expect(invoicePeriod(quarterly, "2026-12")).toEqual({ start: "2026-10-01", end: "2026-12-31" });
    });
});

describe("reportState", () => {
    const state = (invoiceStatus: Parameters<typeof reportState>[0]["invoiceStatus"], needsInvoice = true, monthOver = true) => reportState({ monthOver, needsInvoice, invoiceStatus });
    it("is held until the invoice is issued", () => {
        expect(state(null)).toBe("HELD");
        expect(state("DRAFT")).toBe("HELD");
        for (const s of ["ISSUED", "PART_PAID", "PAID"] as const) expect(state(s)).toBe("READY");
    });
    it("doesn't wait for an invoice in a month without one, and never reports a running month", () => {
        expect(state(null, false)).toBe("READY");
        expect(state("ISSUED", true, false)).toBe("RUNNING");
    });
});

describe("arrearsByUnit", () => {
    it("adds up the open part of the late installments per lease", () => {
        const row = { contractCode: "LSE-000002", unitNumber: "U-0302", tenantName: "Sara", status: "DUE", amount: 7000, paidAmount: 0, waivedAmount: 0 };
        const lines = arrearsByUnit([{ ...row, dueDate: "2026-11-01" }, { ...row, status: "PART_PAID", dueDate: "2026-10-01", paidAmount: 2500.5 }, { ...row, contractCode: "LSE-000001", unitNumber: "U-0301", dueDate: "2026-12-01" }], "2026-12-15");
        expect(lines.map((l) => [l.unitNumber, l.installments, l.oldestDue, l.daysLate, l.balance])).toEqual([
            ["U-0301", 1, "2026-12-01", 14, 7000],
            ["U-0302", 2, "2026-10-01", 75, 11499.5],
        ]);
    });
});

describe("the PDF", () => {
    const data: OwnerReportData = {
        logo: null,
        company: { name: "IMS", crNumber: "123456", phone: "+974 44123456", address: "Zone 40, Doha" },
        owner: "PTY-0001",
        agreementCode: "MGT-0001",
        buildingName: "Pearl Tower",
        units: "Whole building",
        month: "2026-11",
        period: { start: "2026-11-01", end: "2026-11-30" },
        today: "2026-12-05",
        collected: 9000,
        payments: [{ date: "2026-11-03", unitNumber: "U-0301", tenantName: "Ahmed", method: "Cheque", receipt: "RCPT-000001", amount: 9000 }],
        invoice: null,
        arrears: [],
        cheques: [],
    };

    const invoice = { code: "OINV-000001", period: data.period, correction: -500, fee: 680, extraWorks: 100, commissions: 0, total: 780, paidByOwner: 0, net: 7720, ownerOwes: 0, remittance: null };

    // The first PDF of a process also loads the fonts and the PDF engine. Done here, so a test only times its own render:
    // with both renders and this start in one test, a busy machine took longer than the 5 seconds a test may take
    beforeAll(async () => {
        await renderOwnerReport(data);
    });

    it.each([
        ["without", data],
        ["with", { ...data, invoice }],
    ])("renders %s an invoice", async (_name, d) => {
        expect((await renderOwnerReport(d)).subarray(0, 5).toString()).toBe("%PDF-");
    });

    it("prints the English version of a name, from either field or from a mixed one", () => {
        expect(printableName(["Ahmed Al-Kuwari", "أحمد الكواري"], "U-0301")).toBe("Ahmed Al-Kuwari");
        expect(printableName(["أحمد الكواري", "Ahmed Al-Kuwari"], "U-0301")).toBe("Ahmed Al-Kuwari"); // typed in the wrong field
        expect(printableName(["أحمد الكواري / Ahmed Al-Kuwari"], "U-0301")).toBe("Ahmed Al-Kuwari");
        expect(printableName(["Gulf Horizon W.L.L. (أفق الخليج)"], "MGT-0001")).toBe("Gulf Horizon W.L.L.");
    });

    it("prints the unit / agreement code with (Arabic name) when there is no English version", () => {
        expect(printableName(["محمد الكواري", null], "U-0302")).toBe("U-0302 (Arabic name)");
        expect(printableName(["شركة الأفق", "شركة الأفق"], "MGT-0001")).toBe("MGT-0001 (Arabic name)");
        expect(printableName(["بنك قطر"], "")).toBe("(Arabic name)"); // a bank has no code
    });
});
