/**
 * File: src/leasing/history/history-events.ts
 * Purpose: Contract timeline lines → the core history's ONE event shape (pure, unit-tested in history-events.spec.ts).
 *          One event per contract step (drafted, signed, activated, notice, renewed, terminated, expired, cancelled), at its
 *          time; status = the contract's CURRENT status (the front end labels it); on a building history the place is the
 *          contract's unit(s) or "Whole building". Move-in / move-out come from the core resident stays, not from here.
 *          Step 39: rentEvent() = a bounced cheque or a refunded deposit (rent.view) — never an amount in a place's history.
 */
import type { HistoryEvent, HistoryPlace } from "../../history/history.types.js";

// The leasing timeline types that tell the contract's story (edits / documents stay on the contract page)
export const HISTORY_EVENT_TYPES = ["CREATED", "STATUS_CHANGED", "NOTE"] as const;

export type ContractEventRow = {
    id: string;
    type: string; // LeasingEventType
    message: string;
    actorName: string;
    at: Date;
    contract: { id: string; code: string; kind: string; status: string; units: { unit: { id: string; number: string } }[] };
};

const KIND = { TENANT_LEASE: "Lease", MANAGEMENT: "Management agreement" } as Record<string, string>;

export function contractEvent(r: ContractEventRow, view: Pick<HistoryPlace, "kind">): HistoryEvent {
    const units = r.contract.units.map((u) => u.unit);
    const placeLabel = units.length ? units.map((u) => u.number).join(", ") : "Whole building";
    return {
        id: `leasing:${r.id}:${r.type.toLowerCase()}`,
        type: "lease",
        kind: r.type === "CREATED" ? "created" : r.type === "NOTE" ? "note" : "status",
        at: r.at.toISOString(),
        title: `${KIND[r.contract.kind] ?? "Contract"} ${r.contract.code} — ${r.message}`,
        code: r.contract.code,
        href: `/contracts/${r.contract.id}`,
        status: r.contract.status,
        // Building history: which unit(s) (one unit → its page; several / the whole building → the contract)
        place: view.kind === "building" ? { label: placeLabel, href: units.length === 1 ? `/locations/units/${units[0].id}` : `/contracts/${r.contract.id}` } : null,
        who: r.actorName,
    };
}

// ---------- Rent (Step 39) ----------

export type RentEventRow = {
    id: string;
    kind: "cheque-bounced" | "deposit-refunded";
    at: Date; // midnight of that day in the company time zone
    who: string;
    contract: ContractEventRow["contract"];
};

const RENT_TITLE: Record<RentEventRow["kind"], string> = { "cheque-bounced": "a rent cheque bounced", "deposit-refunded": "deposit refunded" };

// No amounts on purpose: the history of a place is read by people who don't collect rent
export function rentEvent(r: RentEventRow, view: Pick<HistoryPlace, "kind">): HistoryEvent {
    const unit = r.contract.units[0]?.unit;
    return {
        id: `leasing:${r.id}:${r.kind}`,
        type: "lease",
        kind: r.kind,
        at: r.at.toISOString(),
        title: `Lease ${r.contract.code} — ${RENT_TITLE[r.kind]}`,
        code: r.contract.code,
        href: `/contracts/${r.contract.id}`,
        status: r.contract.status,
        place: view.kind === "building" && unit ? { label: unit.number, href: `/locations/units/${unit.id}` } : null,
        who: r.who,
    };
}
