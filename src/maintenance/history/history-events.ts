/**
 * File: src/maintenance/history/history-events.ts
 * Purpose: Pure mapping of Maintenance records → history events (unit-tested in history-events.spec.ts):
 *          work orders (PPM ones = type "ppm"), work requests, assets (installed / moved / status / deleted from the
 *          audit log), parts issued / returned, tenant visits (Step 35: booked, confirmed, moved, no access…), DLP defects
 *          (Step 36: reported, with their current status, the contractor and the closing date). Costs only when `withCost` (work-orders.view + scope all / assigned);
 *          a work order's cost = THE rule maintenanceCost() (labor + parts, cancelled = none).
 *          Building history: each event carries its place ("03 / U-0301" → the unit page).
 */
import { zonedMidnight } from "../../common/time-zone.js";
import { windowLabel } from "../appointments/appointment-rules.js";
import type { HistoryEvent, HistoryPlace } from "../../history/history.types.js";
import { round2, UNIT_LABEL } from "../parts/stock-math.js";
import { maintenanceCost, type CostedWorkOrder } from "../reports/report-math.js";

// Where a record is (level code / unit number when it has them)
export type PlaceBits = { unitId: string | null; level: { code: string } | null; unit: { number: string } | null };

// Building history → "03 / U-0301" linking to the unit (no level / unit = the whole building → no place)
export function placeOf(view: Pick<HistoryPlace, "kind">, r: PlaceBits): HistoryEvent["place"] {
    if (view.kind !== "building") return null;
    const label = [r.level?.code, r.unit?.number].filter(Boolean).join(" / ");
    if (!label) return null;
    return { label, href: r.unitId ? `/locations/units/${r.unitId}` : "" };
}

// Asset status labels (audit "changes" keep the raw values)
const ASSET_STATUS_LABEL: Record<string, string> = { ACTIVE: "Active", UNDER_MAINTENANCE: "Under Maintenance", OUT_OF_SERVICE: "Out of Service", DISPOSED: "Disposed" };
const assetStatus = (s: unknown) => (typeof s === "string" ? (ASSET_STATUS_LABEL[s] ?? s) : "—");

// A place label from an audit row ("PRL / 03 / U-0301"); missing → "—"
const placeText = (p: unknown) => (typeof p === "string" && p ? p : "—");

// ---------- Work orders ----------

export type WorkOrderRow = PlaceBits &
    CostedWorkOrder & {
        id: string;
        woNumber: string;
        title: string;
        status: string;
        createdAt: Date;
        completedAt: Date | null;
        ppmPlan: { planNumber: string } | null;
        assignees: { name: string }[];
        vendor: { name: string } | null;
    };

export function workOrderEvent(w: WorkOrderRow, view: Pick<HistoryPlace, "kind">, withCost: boolean): HistoryEvent {
    const who = w.assignees.map((a) => a.name).join(", ") || w.vendor?.name || null;
    return {
        id: `work-orders:${w.id}:created`,
        type: w.ppmPlan ? "ppm" : "work-order",
        kind: "created",
        at: w.createdAt.toISOString(),
        endAt: w.completedAt?.toISOString() ?? null,
        title: w.ppmPlan ? `${w.title} (PPM plan ${w.ppmPlan.planNumber})` : w.title,
        code: w.woNumber,
        href: `/work-orders/${w.id}`,
        status: w.status,
        place: placeOf(view, w),
        who,
        cost: withCost && w.status !== "CANCELLED" ? maintenanceCost([w]).total : null,
    };
}

// ---------- Work requests ----------

export type WorkRequestRow = PlaceBits & { id: string; requestNumber: string; title: string; status: string; createdAt: Date; requesterName: string | null };

export function workRequestEvent(r: WorkRequestRow, view: Pick<HistoryPlace, "kind">): HistoryEvent {
    return {
        id: `work-requests:${r.id}:created`,
        type: "work-request",
        kind: "created",
        at: r.createdAt.toISOString(),
        title: r.title,
        code: r.requestNumber,
        href: `/work-requests/${r.id}`,
        status: r.status,
        place: placeOf(view, r),
        who: r.requesterName,
    };
}

// ---------- DLP defects (Step 36) ----------

export type DefectRow = PlaceBits & {
    id: string;
    defectNumber: string;
    title: string;
    status: string;
    createdAt: Date;
    closedAt: Date | null;
    reporterName: string;
    backCharge: boolean;
    vendor: { name: string } | null;
};

// One event per defect (when it was recorded); "who" = the contractor once sent, else who found it
export function defectEvent(d: DefectRow, view: Pick<HistoryPlace, "kind">): HistoryEvent {
    return {
        id: `defects:${d.id}:reported`,
        type: "defect",
        kind: "reported",
        at: d.createdAt.toISOString(),
        endAt: d.closedAt?.toISOString() ?? null,
        title: d.backCharge ? `${d.title} (back-charge)` : d.title,
        code: d.defectNumber,
        href: `/defects/${d.id}`,
        status: d.status,
        place: placeOf(view, d),
        who: d.vendor?.name ?? d.reporterName,
    };
}

// ---------- Tenant visits (Step 35) ----------

export type AppointmentEventRow = {
    id: string;
    type: string; // AppointmentEventType
    startsAt: Date | null;
    endsAt: Date | null;
    fromStartsAt: Date | null;
    fromEndsAt: Date | null;
    note: string | null;
    actorType: string; // OFFICE / RESIDENT / SYSTEM
    actorName: string;
    at: Date;
    appointment: { contactName: string | null; workOrder: PlaceBits & { id: string; woNumber: string } };
};

// Event type → history kind + title (contact changes are not shown: an office detail)
const VISIT_KIND: Record<string, string> = {
    CREATED: "to-book",
    PROPOSED: "proposed",
    CONFIRMED: "confirmed",
    RESCHEDULED: "rescheduled",
    CHANGE_REQUESTED: "change-requested",
    DONE: "done",
    NO_ACCESS: "no-access",
    CANCELLED: "cancelled",
};

export function appointmentEvent(e: AppointmentEventRow, view: Pick<HistoryPlace, "kind">, tz: string): HistoryEvent | null {
    const kind = VISIT_KIND[e.type];
    if (!kind) return null;
    const wo = e.appointment.workOrder;
    const when = windowLabel(e, tz);
    const before = windowLabel({ startsAt: e.fromStartsAt, endsAt: e.fromEndsAt }, tz);
    const contact = e.appointment.contactName ?? "the resident";
    const titles: Record<string, string> = {
        "to-book": `Visit to book with ${contact}`,
        proposed: `Visit proposed: ${when}`,
        confirmed: `Visit confirmed: ${when}`,
        rescheduled: `Visit moved from ${before} to ${when}`,
        "change-requested": `Resident asked for another time instead of ${before}`,
        done: `Visit done: ${when}`,
        "no-access": `No access: ${when}`,
        cancelled: `Visit cancelled${e.startsAt ? `: ${when}` : ""}`,
    };
    return {
        id: `appointments:${e.id}:${kind}`,
        type: "appointment",
        kind,
        at: e.at.toISOString(),
        title: e.note && (kind === "no-access" || kind === "cancelled" || kind === "change-requested") ? `${titles[kind]} — ${e.note}` : titles[kind],
        code: wo.woNumber,
        href: `/work-orders/${wo.id}`,
        place: placeOf(view, wo),
        who: e.actorType === "RESIDENT" ? `${e.actorName} (resident)` : e.actorName,
    };
}

// ---------- Assets ----------

export type AssetRow = PlaceBits & { id: string; assetCode: string; name: string; installDate: Date | null; createdAt: Date };

// An asset that is here now: installed on its install date (all day), else when it was registered
export function assetInstalledEvent(a: AssetRow, view: Pick<HistoryPlace, "kind">, tz: string): HistoryEvent {
    return {
        id: `assets:${a.id}:installed`,
        type: "asset",
        kind: "installed",
        at: a.installDate ? zonedMidnight(a.installDate.toISOString().slice(0, 10), tz).toISOString() : a.createdAt.toISOString(),
        allDay: !!a.installDate,
        title: a.installDate ? `Installed ${a.name}` : `Registered ${a.name}`,
        code: a.assetCode,
        href: `/assets/${a.id}`,
        place: placeOf(view, a),
    };
}

// An asset audit row (moves, status changes, deletes) — rows that touched neither place nor status → null
export type AssetAuditRow = { id: string; action: string; entityId: string | null; entityCode: string | null; summary: string; changes: unknown; actorName: string; createdAt: Date };
type Change = { from?: unknown; to?: unknown };

export function assetAuditEvent(r: AssetAuditRow, who: string): HistoryEvent | null {
    const changes = (r.changes ?? {}) as Record<string, Change | undefined>;
    const code = r.entityCode ?? "Asset";
    const base = { id: `assets:${r.id}:${r.action.toLowerCase()}`, type: "asset" as const, at: r.createdAt.toISOString(), code: r.entityCode, who };

    if (r.action === "DELETE") return { ...base, kind: "deleted", title: r.summary, href: null };
    const moved = changes.place && typeof changes.place === "object" ? changes.place : null;
    const status = changes.status && typeof changes.status === "object" ? changes.status : null;
    if (!moved && !status) return null;

    const parts = [
        moved ? `moved ${placeText(moved.from)} → ${placeText(moved.to)}` : null,
        status ? `status ${assetStatus(status.from)} → ${assetStatus(status.to)}` : null,
    ].filter(Boolean);
    return { ...base, kind: moved ? "moved" : status?.to === "DISPOSED" ? "disposed" : "status", title: `${code}: ${parts.join("; ")}`, href: r.entityId ? `/assets/${r.entityId}` : null };
}

// ---------- Parts ----------

export type PartMoveRow = {
    id: string;
    type: string; // ISSUE / RETURN
    quantity: unknown;
    unitCost: unknown;
    actorName: string;
    createdAt: Date;
    part: { id: string; partCode: string; name: string; unit: keyof typeof UNIT_LABEL };
    workOrder: (PlaceBits & { woNumber: string }) | null;
};

// Issued / returned on a work order of the place; a return's cost is negative (it goes back to stock)
export function partEvent(m: PartMoveRow, view: Pick<HistoryPlace, "kind">, withCost: boolean): HistoryEvent {
    const qty = Number(m.quantity);
    const issue = m.type === "ISSUE";
    const what = `${round2(qty)} ${UNIT_LABEL[m.part.unit]} ${m.part.name}`;
    const wo = m.workOrder?.woNumber ?? "a work order";
    const cost = m.unitCost === null || m.unitCost === undefined ? null : round2(qty * Number(m.unitCost));
    return {
        id: `parts:${m.id}:${issue ? "issue" : "return"}`,
        type: "parts",
        kind: issue ? "issue" : "return",
        at: m.createdAt.toISOString(),
        title: issue ? `Issued ${what} to ${wo}` : `Returned ${what} from ${wo}`,
        code: m.part.partCode,
        href: `/parts/${m.part.id}`,
        place: m.workOrder ? placeOf(view, m.workOrder) : null,
        who: m.actorName,
        cost: withCost && cost !== null ? (issue ? cost : -cost) : null,
    };
}
