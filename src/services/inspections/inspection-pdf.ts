/**
 * File: src/services/inspections/inspection-pdf.ts
 * Purpose: The layout of a closed move-in / move-out form (Step 43): company header, unit and resident, checklist per room (a move-out
 *          shows the move-in condition beside each item), meters with the use since the move-in, keys, both signatures — or why the
 *          resident did not sign. It only prints. English only (common/pdf/pdf.ts): Arabic text shows as a short note; photos are
 *          counted, they stay in the portal.
 */
import type { Column, Content, CustomTableLayout, TableCell, TDocumentDefinitions } from "pdfmake/interfaces.js";
import { dateText } from "../../common/date-text.js";
import { isPrintable, renderPdf } from "../../common/pdf/pdf.js";
import { isWorse } from "./inspection-rules.js";

type SignatureBox = { name: string; image: string; signedAt: string } | null; // image = data URL, signedAt = text in the company time zone

export type InspectionPdfData = {
    logo: string | null; // data URL
    company: { name: string; phone: string | null };
    code: string;
    kind: "MOVE_IN" | "MOVE_OUT";
    building: string;
    unit: string;
    resident: string;
    inspectedOn: string;
    movedInOn: string;
    movedOutOn: string | null;
    notes: string | null;
    hasMoveIn: boolean; // the move-in form exists → its columns are shown
    items: { room: string; name: string; before: string | null; condition: string | null; note: string | null; photos: number }[];
    meters: { type: string; meterNumber: string | null; before: number | null; reading: number | null; photos: number }[];
    keys: { name: string; before: number | null; count: number | null }[];
    staff: SignatureBox;
    residentSignature: SignatureBox;
    closeReason: string | null;
};

const INK = "#111827";
const GREY = "#6b7280";
const LINE = "#e5e7eb";
const RED = "#b91c1c";
const LINES: CustomTableLayout = { hLineWidth: (i) => (i === 0 ? 0 : 0.5), vLineWidth: () => 0, hLineColor: () => LINE, paddingLeft: () => 2, paddingRight: () => 4, paddingTop: () => 3, paddingBottom: () => 3 };

const CONDITION: Record<string, string> = { GOOD: "Good", FAIR: "Fair", DAMAGED: "Damaged" };
const METER: Record<string, string> = { ELECTRICITY: "Electricity (kWh)", WATER: "Water (m³)" };
export const ARABIC_TEXT = "(Arabic text — see the form online)";

// Typed text that Roboto can't print in the right order → a short note
export const pdfText = (text: string | null) => (!text ? "" : isPrintable(text) ? text : ARABIC_TEXT);
const number = (n: number | null) => (n === null ? "—" : String(n));

export function renderInspection(d: InspectionPdfData): Promise<Buffer> {
    const out = d.kind === "MOVE_OUT";
    const compare = out && d.hasMoveIn;
    const title = out ? "Move-out form" : "Move-in form";
    const heading = (text: string): Content => ({ text, style: "heading" });
    const table = (headers: string[], widths: (string | number)[], rows: TableCell[][]): Content => ({
        table: { headerRows: 1, dontBreakRows: true, widths, body: [headers.map((h): TableCell => ({ text: h, style: "th" })), ...rows] },
        layout: LINES,
    });

    // ---------- Checklist per room ----------
    const rooms = [...new Set(d.items.map((i) => i.room))];
    const checklist = rooms.flatMap((room): Content[] => [
        { text: pdfText(room), bold: true, margin: [0, 8, 0, 2] },
        table(
            ["Item", ...(compare ? ["At move-in"] : []), out ? "At move-out" : "Condition", "Note", "Photos"],
            compare ? [150, 60, 65, "*", 40] : [170, 70, "*", 40],
            d.items
                .filter((i) => i.room === room)
                .map((i): TableCell[] => [
                    pdfText(i.name),
                    ...(compare ? [i.before ? CONDITION[i.before] : "—"] : []),
                    { text: i.condition ? CONDITION[i.condition] : "—", bold: i.condition === "DAMAGED", color: isWorse(i.before, i.condition) || i.condition === "DAMAGED" ? RED : INK },
                    pdfText(i.note),
                    i.photos ? String(i.photos) : "—",
                ]),
        ),
    ]);

    // ---------- Signatures ----------
    const signature = (label: string, s: SignatureBox, missing: string): Column => ({
        width: "*",
        stack: [
            { text: label, style: "th" },
            s ? { image: s.image, fit: [200, 70] as [number, number], margin: [0, 4, 0, 4] } : { text: missing, color: RED, margin: [0, 8, 8, 8] },
            ...(s ? [{ text: s.name, bold: true }, { text: s.signedAt, color: GREY }] : []),
        ],
    });

    const doc: TDocumentDefinitions = {
        pageSize: "A4",
        pageMargins: [40, 40, 40, 50],
        info: { title: `${title} ${d.code}`, author: d.company.name },
        defaultStyle: { font: "Roboto", fontSize: 9, color: INK, lineHeight: 1.15 },
        styles: { heading: { fontSize: 12, bold: true, margin: [0, 16, 0, 4] }, th: { color: GREY, fontSize: 8 } },
        footer: (page, pages) => ({ text: `${d.company.name} · ${d.code} · page ${page} of ${pages}`, alignment: "center", color: GREY, fontSize: 8, margin: [0, 16, 0, 0] }),
        content: [
            // ---------- Header ----------
            {
                columns: [
                    ...(d.logo ? [{ image: d.logo, fit: [110, 48] as [number, number], width: 120 }] : []),
                    { width: "*", stack: [{ text: d.company.name, bold: true, fontSize: 12 }, ...(d.company.phone ? [{ text: d.company.phone, color: GREY }] : [])] },
                    { width: "auto", stack: [{ text: title, bold: true, fontSize: 16, alignment: "right" }, { text: d.code, alignment: "right", fontSize: 11 }] },
                ],
            },
            { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineColor: LINE }], margin: [0, 12, 0, 12] },
            {
                columns: [
                    ["Resident", d.resident],
                    ["Building", d.building],
                    ["Unit", d.unit],
                    ["Inspected on", dateText(d.inspectedOn)],
                    out ? ["Moved out on", d.movedOutOn ? dateText(d.movedOutOn) : "—"] : ["Moved in on", dateText(d.movedInOn)],
                ].map(([label, value]) => ({ stack: [{ text: label, style: "th" }, value] })),
                columnGap: 10,
            },

            heading("Checklist"),
            ...checklist,

            heading("Meter readings"),
            table(
                ["Meter", "Number", ...(compare ? ["At move-in"] : []), "Reading", ...(compare ? ["Used"] : []), "Photos"],
                compare ? ["*", 90, 70, 70, 70, 40] : ["*", 120, 90, 40],
                d.meters.map((m): TableCell[] => [
                    METER[m.type] ?? m.type,
                    m.meterNumber || "—",
                    ...(compare ? [number(m.before)] : []),
                    number(m.reading),
                    ...(compare ? [m.before !== null && m.reading !== null ? number(Math.round((m.reading - m.before) * 1000) / 1000) : "—"] : []),
                    m.photos ? String(m.photos) : "—",
                ]),
            ),

            heading(out ? "Keys and access cards given back" : "Keys and access cards handed over"),
            d.keys.length
                ? table(["Key / card", ...(compare ? ["Handed over"] : []), out ? "Given back" : "Count"], compare ? ["*", 80, 80] : ["*", 80], d.keys.map((k): TableCell[] => [pdfText(k.name), ...(compare ? [number(k.before)] : []), number(k.count)]))
                : { text: "None", color: GREY },

            ...(d.notes ? [heading("Notes"), { text: pdfText(d.notes) }] : []),

            heading("Signatures"),
            { columns: [signature("Staff member", d.staff, "Not signed"), signature("Resident", d.residentSignature, `Not signed by the resident: ${pdfText(d.closeReason)}`)], columnGap: 20, unbreakable: true },
            { text: "Photos of the items and meters are kept with this form in the portal.", color: GREY, fontSize: 8, margin: [0, 14, 0, 0] },
        ],
    };
    return renderPdf(doc);
}
