/**
 * File: src/history/history.types.ts
 * Purpose: Shapes of the unit / building history (CORE, Step 31). ONE event shape for every source, so the front end
 *          draws one timeline. ⚠ Mirrored by the front end features/history/types.ts — change both.
 *          Sources (core: residents, changes · Maintenance: work orders, PPM, requests, assets, parts, tenant visits, DLP defects ·
 *          Facility Booking: facility bookings, Step 37 · Leasing: contract events, Step 38 · Resident Services: service requests and
 *          move-in / move-out forms, Step 43) register in
 *          HistoryRegistry; the registry merges them by date (history-merge.ts).
 */
import type { Actor } from "../auth/data-scope.js";

// Event types = the "Type" filter (order = filter order)
export const HISTORY_TYPES = ["work-order", "ppm", "work-request", "appointment", "defect", "booking", "lease", "service", "inspection", "asset", "parts", "resident", "change"] as const;
export type HistoryEventType = (typeof HISTORY_TYPES)[number];

// Labels of the Excel export (the front end has its own copy in features/history/labels.ts)
export const HISTORY_TYPE_LABEL: Record<HistoryEventType, string> = {
    "work-order": "Work order",
    ppm: "PPM",
    "work-request": "Work request",
    appointment: "Tenant visit",
    defect: "Defect (DLP)", // Step 36
    booking: "Facility booking", // Step 37
    lease: "Lease / contract", // Step 38
    service: "Service request", // Step 43
    inspection: "Move-in / move-out form",
    asset: "Asset",
    parts: "Parts",
    resident: "Resident",
    change: "Record change",
};

// Most events in one answer (newest first); more → truncated + "narrow the period"
export const MAX_HISTORY_EVENTS = 1_000;

// One thing that happened in the place
export type HistoryEvent = {
    id: string; // "<source>:<record id>:<kind>" — unique, also the tie-break of the sort
    type: HistoryEventType;
    kind: string; // created / moved-in / moved-out / installed / moved / status / deleted / issue / return / update …
    at: string; // ISO instant (date-only events: midnight in the company time zone + allDay)
    allDay?: boolean; // true = show the date only (move-in / move-out, install date)
    endAt?: string | null; // completed (work orders, ISO) / closed — shown next to the event
    title: string;
    code?: string | null; // WO-000123, AST-00001, the unit number…
    href?: string | null; // front-end page of the record
    status?: string | null; // raw status value (WO / request), the front end labels it
    place?: { label: string; href: string } | null; // building history: "03 / U-0301" → the unit page
    who?: string | null;
    cost?: number | null; // QAR — only for users who may see costs
};

// The cards above the timeline. null = this user may not see it (permission / scope / module)
export type HistorySummary = {
    workOrders: number | null; // created in the period (scope applied)
    openWorkOrders: number | null; // open now, whatever the period
    lastService: string | null; // ISO of the latest completed work order (any period)
    maintenanceCost: number | null; // labor + parts of the period's work orders (scope all / assigned only)
    movedIn: number | null; // residents.view
    movedOut: number | null;
};

export const EMPTY_SUMMARY: HistorySummary = { workOrders: null, openWorkOrders: null, lastService: null, maintenanceCost: null, movedIn: null, movedOut: null };

// The place the history is about (company checked by the service)
export type HistoryPlace = {
    kind: "unit" | "building";
    companyId: string;
    buildingId: string;
    unitId: string | null; // set for a unit
    code: string; // unit number / building code (export file name, audit row)
    name: string; // "U-0301, Level 03 — Pearl Tower" / building name
};

// Everything a source needs for one request
export type HistoryContext = {
    place: HistoryPlace;
    actor: Actor; // scope + permissions (DataScopeService.actor)
    tz: string; // company time zone
    from: string; // plain dates "YYYY-MM-DD" (company time zone)
    to: string;
    range: { gte: Date; lt: Date }; // [from, to] as instants (timestamps)
    types: HistoryEventType[] | null; // null = every type
    status: string[] | null; // null = any; a source whose events have no status returns none
    limit: number; // each source returns at most limit + 1 events (the extra one says "there is more")
};

// What one source answers
export type HistorySourceResult = { events: HistoryEvent[]; summary?: Partial<HistorySummary>; more?: boolean };

// One source of events. module = its module key (skipped when the company doesn't have it); core sources have none.
export interface HistorySource {
    readonly key: string;
    readonly module?: string;
    readonly types: readonly HistoryEventType[]; // types it can return. It is still called under any type filter:
    // the summary cards ignore the type / status filters, so each source filters its own events (wantsType)
    collect(ctx: HistoryContext): Promise<HistorySourceResult>;
}

// true when the context's type filter allows this type
export const wantsType = (ctx: Pick<HistoryContext, "types">, type: HistoryEventType) => !ctx.types || ctx.types.includes(type);
