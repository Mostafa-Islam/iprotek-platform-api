/**
 * File: src/maintenance/parts/stock-math.ts
 * Purpose: Pure stock rules (no database) shared by StockService and the unit tests (stock-math.spec.ts):
 *          - quantities: > 0, at most 2 decimals; PCS / BOX / SET whole numbers only
 *          - stockChanges(): what one movement does to each store (+ / −), never below 0
 *          - stockStatus(): In stock / Low / Out from the TOTAL of all stores (same rule for stats, badge, filter)
 *          - returnable(): how much of a work-order line can still come back
 *          StockService applies the same changes to the database with conditional updates (no race).
 */

// Same values as the PartUnit / PartMovementType enums in schema.prisma
export const PART_UNITS = ["PCS", "BOX", "LITER", "METER", "KG", "SET"] as const;
export type PartUnit = (typeof PART_UNITS)[number];
export type MovementType = "RECEIVE" | "ISSUE" | "RETURN" | "ADJUST" | "TRANSFER";

// Units counted in whole numbers (a box can't be split)
export const WHOLE_UNITS: readonly PartUnit[] = ["PCS", "BOX", "SET"];

// Short label used in messages: "3 pcs", "2.5 liter"
export const UNIT_LABEL: Record<PartUnit, string> = { PCS: "pcs", BOX: "box", LITER: "liter", METER: "meter", KG: "kg", SET: "set" };

// Rounds to cents (avoids 0.1 + 0.2 = 0.30000000000000004)
export const round2 = (n: number) => Math.round(n * 100) / 100;

// True when the number has at most 2 decimals
export const hasTwoDecimals = (n: number) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6;

// "3 pcs" / "2.5 liter"
export const formatQuantity = (n: number, unit: PartUnit) => `${round2(n)} ${UNIT_LABEL[unit]}`;

// null = fine; otherwise the message for the user (400)
export function quantityError(quantity: number, unit: PartUnit, { allowZero = false } = {}): string | null {
    if (!Number.isFinite(quantity) || quantity < 0 || (!allowZero && quantity === 0)) return allowZero ? "Quantity can't be negative" : "Quantity must be more than 0";
    if (!hasTwoDecimals(quantity)) return "Use at most 2 decimals";
    if (WHOLE_UNITS.includes(unit) && !Number.isInteger(quantity)) return `Use whole numbers for ${UNIT_LABEL[unit]}`;
    return null;
}

// One movement as the rules see it (ADJUST = the counted quantity, not the difference)
export type StockMove =
    | { type: "RECEIVE" | "RETURN"; storeId: string; quantity: number }
    | { type: "ISSUE"; storeId: string; quantity: number }
    | { type: "ADJUST"; storeId: string; newQuantity: number }
    | { type: "TRANSFER"; storeId: string; toStoreId: string; quantity: number };

// Quantity per store id (missing = 0)
export type StockLevels = Record<string, number>;

// One change to one store: delta > 0 adds, < 0 takes away
export type StockChange = { storeId: string; delta: number };

// Thrown when a store would go below 0 (the service turns it into 409 "Only 3 left in Main Store")
export class StockShortError extends Error {
    constructor(
        readonly storeId: string,
        readonly available: number,
    ) {
        super(`Only ${available} left`);
    }
}

// What one movement does to the stores. levels = current quantities (needed for ADJUST and the 0 check).
export function stockChanges(move: StockMove, levels: StockLevels): StockChange[] {
    const have = (storeId: string) => levels[storeId] ?? 0;
    // Taking away more than the store has → StockShortError
    const take = (storeId: string, quantity: number): StockChange => {
        if (round2(have(storeId) - quantity) < 0) throw new StockShortError(storeId, have(storeId));
        return { storeId, delta: -quantity };
    };

    switch (move.type) {
        case "RECEIVE":
        case "RETURN":
            return [{ storeId: move.storeId, delta: move.quantity }];
        case "ISSUE":
            return [take(move.storeId, move.quantity)];
        case "ADJUST":
            if (move.newQuantity < 0) throw new StockShortError(move.storeId, have(move.storeId));
            return [{ storeId: move.storeId, delta: round2(move.newQuantity - have(move.storeId)) }];
        case "TRANSFER":
            if (move.storeId === move.toStoreId) throw new Error("Pick two different stores");
            return [take(move.storeId, move.quantity), { storeId: move.toStoreId, delta: move.quantity }];
    }
}

// New levels after a movement (unit tests; the service updates the database instead)
export function applyMove(levels: StockLevels, move: StockMove): StockLevels {
    const next = { ...levels };
    for (const c of stockChanges(move, levels)) next[c.storeId] = round2((next[c.storeId] ?? 0) + c.delta);
    return next;
}

// Stock status from the TOTAL on hand of all stores:
// Out = 0; Low = more than 0 and ≤ the reorder level; In stock = above it
export type StockStatus = "IN_STOCK" | "LOW" | "OUT";
export function stockStatus(onHand: number, minQuantity: number): StockStatus {
    if (onHand <= 0) return "OUT";
    if (onHand <= minQuantity) return "LOW";
    return "IN_STOCK";
}

// Quantity of a work-order line that can still be returned
export const returnable = (line: { quantity: number; returnedQuantity: number }) => round2(line.quantity - line.returnedQuantity);

// Cost of a work-order line: what is still used × the cost frozen at issue time
export const lineCost = (line: { quantity: number; returnedQuantity: number; unitCost: number }) => round2(returnable(line) * line.unitCost);
