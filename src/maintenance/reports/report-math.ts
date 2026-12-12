/**
 * File: src/maintenance/reports/report-math.ts
 * Purpose: Pure maths of the reports (Maintenance module), unit-tested in report-math.spec.ts:
 *          averages of durations (hours), percentages, overdue, counting by a key, period buckets (week / month),
 *          PPM compliance per period, technician performance, work-request timings, net parts cost of a line,
 *          maintenance cost of work orders (labor + parts — asset costs card and the unit / building history),
 *          DLP contractor figures (Step 36: sent, open, overdue, fixed within the fix-by date, days to rectify, back-charges).
 *          ReportsService loads the rows (data scope + company applied in the query) and calls these.
 *          Dates: plain dates are "YYYY-MM-DD" strings (company time zone); instants are Date objects.
 */
import type { DefectStatus } from "../../generated/prisma/client.js";
import { isDefectOverdue } from "../defects/defect-rules.js";
import { lineCost } from "../parts/stock-math.js";

export const HOUR_MS = 60 * 60 * 1000;

// Statuses (same meaning as work-order-status.ts / the work-order list)
const OPEN = ["OPEN", "IN_PROGRESS", "ON_HOLD"];
const FINISHED = ["COMPLETED", "CLOSED"];
export const isOpen = (status: string) => OPEN.includes(status);
export const isFinished = (status: string) => FINISHED.includes(status);

// 12.345 → 12.3
export const round1 = (n: number) => Math.round(n * 10) / 10;

// part / whole as a percentage with 1 decimal; null when there is nothing to divide by
export const percent = (part: number, whole: number): number | null => (whole > 0 ? round1((part / whole) * 100) : null);

// Average hours between pairs (pairs without an end, or ending before the start, are skipped); null = no pair
export function averageHours(pairs: { from: Date; to: Date | null | undefined }[]): number | null {
    const hours = pairs.filter((p) => p.to && p.to.getTime() >= p.from.getTime()).map((p) => (p.to!.getTime() - p.from.getTime()) / HOUR_MS);
    return hours.length ? round1(hours.reduce((a, b) => a + b, 0) / hours.length) : null;
}

// Overdue = a due date before today (company time zone, UTC-midnight date) and still open — same as the list
export const isOverdue = (wo: { status: string; dueDate: Date | null }, today: Date) => !!wo.dueDate && wo.dueDate.getTime() < today.getTime() && isOpen(wo.status);

// [{label, value}] sorted by value (largest first), then label
export function countBy<T>(items: T[], labelOf: (item: T) => string): { label: string; value: number }[] {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(labelOf(item), (counts.get(labelOf(item)) ?? 0) + 1);
    return [...counts.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

// ---------- Periods ----------

export type Period = "day" | "week" | "month";

const asDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

// Key of the period a plain date falls in: day = the date, month "2026-12", week = its Monday "2026-12-07"
export function periodKey(date: string, period: Period): string {
    if (period === "day") return date;
    if (period === "month") return date.slice(0, 7);
    const d = asDate(date);
    const back = (d.getUTCDay() + 6) % 7; // Monday = 0
    d.setUTCDate(d.getUTCDate() - back);
    return iso(d);
}

// Every period key from "from" to "to" (both plain dates), in order — empty periods are shown too
export function periodsBetween(from: string, to: string, period: Period): string[] {
    const keys: string[] = [];
    const d = asDate(period === "month" ? `${from.slice(0, 7)}-01` : periodKey(from, period));
    const end = asDate(to);
    while (d.getTime() <= end.getTime() && keys.length < 400) {
        keys.push(periodKey(iso(d), period));
        if (period === "month") d.setUTCMonth(d.getUTCMonth() + 1);
        else d.setUTCDate(d.getUTCDate() + (period === "day" ? 1 : 7));
    }
    return keys;
}

// "2026-12" → "Dec 2026"; week "2026-12-07" → "Week of 07 Dec 2026"; day "2026-12-07" → "07 Dec"
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function periodLabel(key: string, period: Period): string {
    const [y, m, d] = key.split("-");
    if (period === "day") return `${d} ${MONTHS[Number(m) - 1]}`;
    return period === "month" ? `${MONTHS[Number(m) - 1]} ${y}` : `Week of ${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

// ---------- PPM compliance ----------

// One PPM work order: its due date and, when finished, the plain date it was completed (company time zone)
export type PpmRow = { dueDate: string; status: string; completedOn: string | null };

export type ComplianceBucket = {
    key: string;
    label: string;
    planned: number; // generated work orders due in the period (cancelled included)
    completed: number; // finished (on time + late)
    onTime: number; // completed on or before the due date
    late: number;
    overdue: number; // still open, due date passed
    upcoming: number; // still open, not due yet (not counted in the rate)
    cancelled: number;
    compliance: number | null; // on time ÷ (planned − cancelled − upcoming), %
};

// Planned vs completed vs overdue per period, and the compliance % (cancelled and not-yet-due work excluded)
export function ppmCompliance(rows: PpmRow[], today: string, from: string, to: string, period: Period): { buckets: ComplianceBucket[]; total: ComplianceBucket } {
    const empty = (key: string, label: string): ComplianceBucket => ({ key, label, planned: 0, completed: 0, onTime: 0, late: 0, overdue: 0, upcoming: 0, cancelled: 0, compliance: null });
    const buckets = new Map(periodsBetween(from, to, period).map((k) => [k, empty(k, periodLabel(k, period))]));
    const total = empty("total", "Total");

    for (const row of rows) {
        const bucket = buckets.get(periodKey(row.dueDate, period));
        for (const b of bucket ? [bucket, total] : [total]) {
            b.planned++;
            if (row.status === "CANCELLED") b.cancelled++;
            else if (isFinished(row.status)) {
                b.completed++;
                if (row.completedOn && row.completedOn <= row.dueDate) b.onTime++;
                else b.late++;
            } else if (row.dueDate < today) b.overdue++;
            else b.upcoming++;
        }
    }
    const rate = (b: ComplianceBucket) => ({ ...b, compliance: percent(b.onTime, b.planned - b.cancelled - b.upcoming) });
    return { buckets: [...buckets.values()].map(rate), total: rate(total) };
}

// ---------- Technician performance ----------

export type TechWorkOrder = { status: string; dueDate: Date | null; createdAt: Date; completedAt: Date | null; assigneeIds: string[] };

export type TechRow = { staffId: string; assigned: number; completed: number; open: number; overdue: number; avgCompletionHours: number | null; completionRate: number | null };

// Per assignee: assigned, completed, open, overdue, average completion time (created → completed), completion rate.
// Cancelled work orders count as assigned but never in the rate.
export function technicianPerformance(orders: TechWorkOrder[], today: Date, onlyStaffId?: string): TechRow[] {
    const byStaff = new Map<string, TechWorkOrder[]>();
    for (const wo of orders) {
        for (const id of wo.assigneeIds) {
            if (onlyStaffId && id !== onlyStaffId) continue;
            byStaff.set(id, [...(byStaff.get(id) ?? []), wo]);
        }
    }
    return [...byStaff.entries()]
        .map(([staffId, list]) => {
            const done = list.filter((w) => isFinished(w.status));
            const cancelled = list.filter((w) => w.status === "CANCELLED").length;
            return {
                staffId,
                assigned: list.length,
                completed: done.length,
                open: list.filter((w) => isOpen(w.status)).length,
                overdue: list.filter((w) => isOverdue(w, today)).length,
                avgCompletionHours: averageHours(done.map((w) => ({ from: w.createdAt, to: w.completedAt }))),
                completionRate: percent(done.length, list.length - cancelled),
            };
        })
        .sort((a, b) => b.assigned - a.assigned || b.completed - a.completed);
}

// ---------- Parts ----------

// Net cost of work-order part lines (issued − returned) × the cost frozen at issue
export function partsCost(lines: { quantity: unknown; returnedQuantity: unknown; unitCost: unknown }[]): number {
    const total = lines.reduce((sum, l) => sum + lineCost({ quantity: Number(l.quantity), returnedQuantity: Number(l.returnedQuantity), unitCost: Number(l.unitCost) }), 0);
    return Math.round(total * 100) / 100;
}

// One work order's lines for the cost: status, labor cost and its part lines
export type CostedWorkOrder = { status: string; laborCost: unknown; parts: { quantity: unknown; returnedQuantity: unknown; unitCost: unknown }[] };

// THE maintenance cost of work orders: labor + parts (partsCost), cancelled ones left out (their parts went back
// to stock). Used by the asset "Maintenance Cost" card and the unit / building history.
export function maintenanceCost(orders: CostedWorkOrder[]): { laborCost: number; partsCost: number; total: number; workOrders: number } {
    const counted = orders.filter((o) => o.status !== "CANCELLED");
    const laborCost = Math.round(counted.reduce((sum, o) => sum + Number(o.laborCost ?? 0), 0) * 100) / 100;
    const parts = Math.round(counted.reduce((sum, o) => sum + partsCost(o.parts), 0) * 100) / 100;
    return { laborCost, partsCost: parts, total: Math.round((laborCost + parts) * 100) / 100, workOrders: counted.length };
}

// ---------- DLP defects (Step 36): contractor performance ----------

// One defect as the "Contractor Defects" report needs it (rectifiedOn = the rectified day in the company time zone)
export type DefectReportRow = {
    vendorName: string | null; // the contractor it was sent to (null = never sent)
    status: string;
    sentAt: Date | null;
    targetDate: Date | null; // plain date (UTC midnight)
    rectifiedAt: Date | null;
    rectifiedOn: string | null; // "YYYY-MM-DD"
    reopenCount: number;
    backCharge: boolean;
    backChargeCost: number; // maintenanceCost of the back-charge work order (0 otherwise)
};

export type DefectFigures = {
    sent: number; // ever sent to a contractor
    open: number; // with the contractor or waiting for our check (SENT / INSPECTED / REOPENED / RECTIFIED)
    overdue: number; // isDefectOverdue (the list's rule)
    rectified: number; // rectified at least once (RECTIFIED / CLOSED…)
    withinTarget: number | null; // % of the rectified ones fixed on or before the fix-by date
    avgDaysToRectify: number | null; // sent → rectified, days (1 decimal)
    reopened: number;
    backCharged: number;
    backChargeCost: number; // QAR
};

const WAITING_ON_CONTRACTOR = ["SENT", "INSPECTED", "REOPENED", "RECTIFIED"];

// THE contractor figures of a set of defects (the totals and each contractor's row use the same function)
export function defectFigures(rows: DefectReportRow[], today: Date): DefectFigures {
    const sent = rows.filter((r) => r.sentAt);
    const rectified = sent.filter((r) => r.rectifiedAt);
    const onTime = rectified.filter((r) => r.targetDate && r.rectifiedOn && r.rectifiedOn <= iso(r.targetDate));
    const hours = averageHours(rectified.map((r) => ({ from: r.sentAt!, to: r.rectifiedAt })));
    const charged = rows.filter((r) => r.backCharge);
    return {
        sent: sent.length,
        open: rows.filter((r) => WAITING_ON_CONTRACTOR.includes(r.status)).length,
        overdue: rows.filter((r) => isDefectOverdue(r.status as DefectStatus, r.targetDate, today)).length,
        rectified: rectified.length,
        withinTarget: percent(onTime.length, rectified.length),
        avgDaysToRectify: hours === null ? null : round1(hours / 24),
        reopened: rows.filter((r) => r.reopenCount > 0).length,
        backCharged: charged.length,
        backChargeCost: Math.round(charged.reduce((sum, r) => sum + r.backChargeCost, 0) * 100) / 100,
    };
}

// One row per contractor (defects never sent are left out), most defects first
export function contractorPerformance(rows: DefectReportRow[], today: Date): (DefectFigures & { contractor: string })[] {
    const byVendor = new Map<string, DefectReportRow[]>();
    for (const r of rows) if (r.vendorName) byVendor.set(r.vendorName, [...(byVendor.get(r.vendorName) ?? []), r]);
    return [...byVendor.entries()]
        .map(([contractor, list]) => ({ contractor, ...defectFigures(list, today) }))
        .sort((a, b) => b.sent - a.sent || a.contractor.localeCompare(b.contractor));
}
