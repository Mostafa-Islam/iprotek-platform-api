/**
 * File: src/maintenance/parts/stock-math.spec.ts
 * Purpose: Unit tests of the stock rules: receive / issue / return / transfer / adjust, never below 0,
 *          whole numbers for pcs / box / set, 2 decimals for liter / meter / kg, stock status (Low / Out),
 *          returnable quantity and line cost. Run: npm test
 */
import { applyMove, lineCost, quantityError, returnable, stockChanges, stockStatus, StockShortError } from "./stock-math.js";

// Two stores: Main has 10, Workshop has 0.5
const MAIN = "main";
const SHOP = "shop";
const start = { [MAIN]: 10, [SHOP]: 0.5 };

describe("applyMove", () => {
    it("receive adds to the store (a new store starts at 0)", () => {
        expect(applyMove(start, { type: "RECEIVE", storeId: MAIN, quantity: 5 })).toEqual({ [MAIN]: 15, [SHOP]: 0.5 });
        expect(applyMove({}, { type: "RECEIVE", storeId: SHOP, quantity: 2.25 })).toEqual({ [SHOP]: 2.25 });
    });

    it("issue takes from the store, down to exactly 0", () => {
        expect(applyMove(start, { type: "ISSUE", storeId: MAIN, quantity: 4 })[MAIN]).toBe(6);
        expect(applyMove(start, { type: "ISSUE", storeId: MAIN, quantity: 10 })[MAIN]).toBe(0);
    });

    it("issue never goes below 0 (StockShortError with what is left)", () => {
        expect(() => applyMove(start, { type: "ISSUE", storeId: MAIN, quantity: 11 })).toThrow(StockShortError);
        try {
            applyMove(start, { type: "ISSUE", storeId: SHOP, quantity: 1 });
        } catch (e) {
            expect(e).toBeInstanceOf(StockShortError);
            expect((e as StockShortError).available).toBe(0.5);
            expect((e as StockShortError).storeId).toBe(SHOP);
        }
        expect(() => applyMove({}, { type: "ISSUE", storeId: MAIN, quantity: 1 })).toThrow(StockShortError);
    });

    it("return adds back to the store", () => {
        expect(applyMove(start, { type: "RETURN", storeId: SHOP, quantity: 0.25 })[SHOP]).toBe(0.75);
    });

    it("transfer moves stock between two stores, never below 0 in the source", () => {
        expect(applyMove(start, { type: "TRANSFER", storeId: MAIN, toStoreId: SHOP, quantity: 3 })).toEqual({ [MAIN]: 7, [SHOP]: 3.5 });
        expect(() => applyMove(start, { type: "TRANSFER", storeId: SHOP, toStoreId: MAIN, quantity: 1 })).toThrow(StockShortError);
        expect(() => applyMove(start, { type: "TRANSFER", storeId: MAIN, toStoreId: MAIN, quantity: 1 })).toThrow("Pick two different stores");
    });

    it("adjust sets the counted quantity (up, down or to 0), never negative", () => {
        expect(stockChanges({ type: "ADJUST", storeId: MAIN, newQuantity: 7 }, start)).toEqual([{ storeId: MAIN, delta: -3 }]);
        expect(stockChanges({ type: "ADJUST", storeId: SHOP, newQuantity: 2 }, start)).toEqual([{ storeId: SHOP, delta: 1.5 }]);
        expect(applyMove(start, { type: "ADJUST", storeId: MAIN, newQuantity: 0 })[MAIN]).toBe(0);
        expect(() => applyMove(start, { type: "ADJUST", storeId: MAIN, newQuantity: -1 })).toThrow(StockShortError);
    });

    it("keeps cents exact (0.1 + 0.2)", () => {
        const a = applyMove({ [MAIN]: 0.1 }, { type: "RECEIVE", storeId: MAIN, quantity: 0.2 });
        expect(a[MAIN]).toBe(0.3);
        expect(applyMove(a, { type: "ISSUE", storeId: MAIN, quantity: 0.3 })[MAIN]).toBe(0);
    });
});

describe("quantityError", () => {
    it("whole numbers for pcs / box / set", () => {
        expect(quantityError(2, "PCS")).toBeNull();
        expect(quantityError(1.5, "PCS")).toBe("Use whole numbers for pcs");
        expect(quantityError(0.5, "BOX")).toBe("Use whole numbers for box");
        expect(quantityError(2.5, "SET")).toBe("Use whole numbers for set");
    });

    it("up to 2 decimals for liter / meter / kg", () => {
        expect(quantityError(2.5, "LITER")).toBeNull();
        expect(quantityError(0.75, "KG")).toBeNull();
        expect(quantityError(1.234, "METER")).toBe("Use at most 2 decimals");
    });

    it("more than 0 (or 0 when counting stock)", () => {
        expect(quantityError(0, "PCS")).toBe("Quantity must be more than 0");
        expect(quantityError(-1, "KG")).toBe("Quantity must be more than 0");
        expect(quantityError(0, "PCS", { allowZero: true })).toBeNull();
        expect(quantityError(-1, "PCS", { allowZero: true })).toBe("Quantity can't be negative");
    });
});

describe("stockStatus", () => {
    it("Out = 0, Low = above 0 and ≤ reorder level, In stock = above it (total of all stores)", () => {
        expect(stockStatus(0, 5)).toBe("OUT");
        expect(stockStatus(0, 0)).toBe("OUT");
        expect(stockStatus(3, 5)).toBe("LOW");
        expect(stockStatus(5, 5)).toBe("LOW");
        expect(stockStatus(6, 5)).toBe("IN_STOCK");
        expect(stockStatus(1, 0)).toBe("IN_STOCK");
    });
});

describe("work-order lines", () => {
    it("returnable = issued − already returned; cost uses the frozen unit cost", () => {
        const line = { quantity: 4, returnedQuantity: 1, unitCost: 12.5 };
        expect(returnable(line)).toBe(3);
        expect(lineCost(line)).toBe(37.5);
        expect(lineCost({ ...line, returnedQuantity: 4 })).toBe(0);
    });
});
