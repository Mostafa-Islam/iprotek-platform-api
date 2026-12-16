/**
 * File: src/leasing/monthly-reports/owner-report-pdf.ts
 * Purpose: The layout of the monthly owner report (Step 41, #18): company header with the logo, owner + agreement, the summary
 *          (collected, the invoice, net to the owner), rent received, rent overdue per unit, cheques of the next month. It only
 *          prints: every number comes ready from monthly-reports.service.ts. All texts come from owner-report-labels.ts.
 */
import type { Content, CustomTableLayout, TableCell, TDocumentDefinitions } from "pdfmake/interfaces.js";
import { dateText, monthText } from "../../common/date-text.js";
import { renderPdf } from "../../common/pdf/pdf.js";
import type { Period } from "../owner-billing/billing-period.js";
import { qar } from "../rent/money.js";
import { REPORT_LABELS } from "./owner-report-labels.js";
import { nextMonth, type UnitArrears } from "./report-month.js";

export type OwnerReportData = {
    logo: string | null; // data URL
    company: { name: string; crNumber: string | null; phone: string | null; address: string | null };
    owner: string;
    agreementCode: string;
    buildingName: string;
    units: string;
    month: string; // "YYYY-MM"
    period: Period;
    today: string;
    collected: number; // rent received in the month
    payments: { date: string; unitNumber: string; tenantName: string; method: string; receipt: string | null; amount: number }[];
    // The issued invoice of the billing period that ends in this month (null = none ends in it)
    invoice: {
        code: string;
        period: Period;
        correction: number;
        fee: number;
        extraWorks: number;
        commissions: number;
        total: number;
        paidByOwner: number;
        net: number;
        ownerOwes: number;
        remittance: { amount: number; paidOn: string } | null;
        collected?: number; // rent of the whole billing period, when it is longer than the month
    } | null;
    arrears: UnitArrears[];
    cheques: { date: string; unitNumber: string; tenantName: string; number: string; bank: string; status: string; amount: number }[];
};

const INK = "#111827";
const GREY = "#6b7280";
const LINE = "#e5e7eb";

// Only thin grey lines between the rows
const LINES: CustomTableLayout = { hLineWidth: (i) => (i === 0 ? 0 : 0.5), vLineWidth: () => 0, hLineColor: () => LINE, paddingLeft: () => 2, paddingRight: () => 2, paddingTop: () => 4, paddingBottom: () => 4 };

const periodText = (p: Period) => `${dateText(p.start)} – ${dateText(p.end)}`;

export function renderOwnerReport(d: OwnerReportData): Promise<Buffer> {
    const t = REPORT_LABELS.en;
    const right = (text: string, bold = false): TableCell => ({ text, alignment: "right", bold });
    const heading = (text: string): Content => ({ text, style: "heading" });
    const empty = (text: string): Content => ({ text, color: GREY });

    // A list with a header row (repeated on every page) and an optional total; the last column is an amount
    const list = (headers: string[], widths: (string | number)[], rows: string[][], total: number): Content => ({
        table: {
            headerRows: 1,
            dontBreakRows: true,
            widths,
            body: [
                headers.map((h, i): TableCell => ({ text: h, style: "th", alignment: i === headers.length - 1 ? "right" : "left" })),
                ...rows.map((r) => r.map((c, i) => (i === r.length - 1 ? right(c) : c))),
                [{ text: t.total, bold: true, colSpan: headers.length - 1 }, ...headers.slice(2).map(() => ""), right(qar(total), true)],
            ],
        },
        layout: LINES,
    });
    const sum = (rows: { amount: number }[]) => rows.reduce((cents, r) => cents + Math.round(r.amount * 100), 0) / 100;

    // ---------- Summary: what came in, what is taken off, what goes to the owner ----------
    const i = d.invoice;
    const summary: [string, string, boolean?][] = [[`${t.rentCollected} (${periodText(d.period)})`, qar(d.collected), !i]];
    if (i) {
        if (i.collected !== undefined) summary.push([`${t.rentCollected} (${periodText(i.period)})`, qar(i.collected)]);
        if (i.correction !== 0) summary.push([t.correction, qar(i.correction)]);
        summary.push([t.managementFee, qar(-i.fee)]);
        if (i.extraWorks !== 0) summary.push([t.extraWorks, qar(-i.extraWorks)]);
        if (i.commissions !== 0) summary.push([t.commissions, qar(-i.commissions)]);
        if (i.paidByOwner !== 0) summary.push([t.paidByOwner, qar(i.paidByOwner)]);
        summary.push(i.ownerOwes > 0 ? [t.ownerOwes, qar(i.ownerOwes), true] : [t.net, qar(i.net), true]);
        summary.push([t.paidOut, i.remittance ? `${qar(i.remittance.amount)} · ${dateText(i.remittance.paidOn)}` : t.notPaidOut]);
    }

    const doc: TDocumentDefinitions = {
        pageSize: "A4",
        pageMargins: [40, 40, 40, 50],
        info: { title: `${t.title} ${monthText(d.month)} ${d.agreementCode}`, author: d.company.name },
        defaultStyle: { font: "Roboto", fontSize: 9, color: INK, lineHeight: 1.15 },
        styles: { heading: { fontSize: 12, bold: true, margin: [0, 18, 0, 6] }, th: { color: GREY, fontSize: 8 } },
        footer: (page, pages) => ({ text: `${d.company.name} · ${d.agreementCode} · ${t.page} ${page} ${t.of} ${pages}`, alignment: "center", color: GREY, fontSize: 8, margin: [0, 16, 0, 0] }),
        content: [
            // ---------- Header ----------
            {
                columns: [
                    ...(d.logo ? [{ image: d.logo, fit: [110, 48] as [number, number], width: 120 }] : []),
                    {
                        width: "*",
                        stack: [{ text: d.company.name, bold: true, fontSize: 12 }, ...[d.company.address, d.company.phone, d.company.crNumber && `CR ${d.company.crNumber}`].filter((x) => !!x).map((x) => ({ text: x as string, color: GREY }))],
                    },
                    { width: "auto", stack: [{ text: t.title, bold: true, fontSize: 16, alignment: "right" }, { text: monthText(d.month), alignment: "right", fontSize: 11 }] },
                ],
            },
            { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineColor: LINE }], margin: [0, 12, 0, 12] },
            {
                columns: [
                    [t.owner, d.owner],
                    [t.agreement, d.agreementCode],
                    [t.building, d.buildingName],
                    [t.units, d.units],
                    [t.printedOn, dateText(d.today)],
                ].map(([label, value]) => ({ stack: [{ text: label, style: "th" }, value] })),
                columnGap: 10,
            },

            // ---------- Summary ----------
            heading(i ? `${t.summary} — ${t.invoiceFor} ${i.code} (${periodText(i.period)})` : t.summary),
            { table: { widths: ["*", "auto"], body: summary.map(([label, value, bold]): TableCell[] => [{ text: label, bold: !!bold }, right(value, !!bold)]) }, layout: LINES },
            ...(i ? [] : [{ text: t.noInvoice, color: GREY, margin: [0, 6, 0, 0] as [number, number, number, number] }]),

            // ---------- Rent received ----------
            heading(`${t.payments} — ${periodText(d.period)}`),
            d.payments.length
                ? list([t.date, t.unit, t.tenant, t.method, t.receipt, t.amount], [60, 60, "*", 75, 70, 80], d.payments.map((p) => [dateText(p.date), p.unitNumber, p.tenantName, p.method, p.receipt ?? "—", qar(p.amount)]), d.collected)
                : empty(t.noPayments),

            // ---------- Overdue ----------
            heading(`${t.arrears} — ${t.asAt} ${dateText(d.today)}`),
            d.arrears.length
                ? list([t.unit, t.tenant, t.oldestDue, t.daysLate, t.amount], [70, "*", 90, 60, 80], d.arrears.map((a) => [a.unitNumber, a.tenantName, dateText(a.oldestDue), String(a.daysLate), qar(a.balance)]), sum(d.arrears.map((a) => ({ amount: a.balance }))))
                : empty(t.noArrears),

            // ---------- Cheques of the next month ----------
            heading(`${t.cheques} ${monthText(nextMonth(d.month))}`),
            d.cheques.length
                ? list([t.date, t.unit, t.tenant, t.chequeNumber, t.bank, t.status, t.amount], [58, 55, "*", 60, 60, 50, 80], d.cheques.map((c) => [dateText(c.date), c.unitNumber, c.tenantName, c.number, c.bank, c.status, qar(c.amount)]), sum(d.cheques))
                : empty(t.noCheques),
        ],
    };
    return renderPdf(doc);
}
