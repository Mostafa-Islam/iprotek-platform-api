/**
 * File: src/maintenance/parts/part.schema.ts
 * Purpose: Rules for the part bodies and filters:
 *          POST / PATCH /parts, PATCH /parts/:id/status, GET /parts?…,
 *          POST /parts/:id/receive | adjust | transfer, and the work-order lines
 *          (POST /work-orders/:id/parts, POST /work-orders/:id/parts/:lineId/return).
 *          The part code (PRT-00001) is NOT in the body: the API generates it.
 *          Whole numbers for pcs / box / set are checked in the service (it knows the part's unit).
 */
import { z } from "zod";
import { hasTwoDecimals, PART_UNITS, type StockStatus } from "./stock-math.js";

// Stock states of the list filter (same values as stockStatus())
const STOCK_STATES: StockStatus[] = ["IN_STOCK", "LOW", "OUT"];
type StockState = StockStatus;

// Money / quantity with at most 2 decimals
const amount = (max: number) => z.number().min(0).max(max).refine(hasTwoDecimals, "Use at most 2 decimals");
const quantity = z.number().positive("Quantity must be more than 0").max(1_000_000).refine(hasTwoDecimals, "Use at most 2 decimals");

export const partSchema = z.object({
    name: z.string().trim().min(2).max(120),
    categoryId: z.uuid("Select a part category"), // Category of type PART
    partNumber: z.string().trim().max(60).nullish(), // manufacturer's number
    brand: z.string().trim().max(60).nullish(),
    unit: z.enum(PART_UNITS),
    unitCost: amount(9_999_999_999), // QAR
    defaultVendorId: z.uuid().nullish(),
    minQuantity: amount(1_000_000), // reorder level
    compatibleAssetIds: z.array(z.uuid()).max(200), // optional: assets it fits
    notes: z.string().trim().max(1000).nullish(),
});

// PATCH /parts/:id/status
export const partStatusSchema = z.object({ status: z.enum(["ACTIVE", "INACTIVE"]) });

// GET /parts?categoryId=&storeId=&stock=LOW&status=&assetId=&search=
export const partFilterSchema = z.object({
    categoryId: z.uuid().optional(),
    storeId: z.uuid().optional(), // parts with stock in this store
    // One or more stock states, comma-separated ("LOW,OUT")
    stock: z
        .string()
        .optional()
        .transform((value, ctx) => {
            if (!value) return undefined;
            const list = value.split(",").map((s) => s.trim());
            const unknown = list.filter((s) => !STOCK_STATES.includes(s as StockState));
            if (unknown.length) ctx.addIssue({ code: "custom", message: `Unknown stock state: ${unknown.join(", ")}` });
            return list as StockState[];
        }),
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
    assetId: z.uuid().optional(), // compatible with this asset
    search: z.string().trim().max(100).optional(),
});

// GET /parts/usage?assetId= (asset page: parts used on its work orders)
export const partUsageFilterSchema = z.object({ assetId: z.uuid() });

// POST /parts/:id/receive → stock in from a vendor; the part's unit cost becomes this price
export const receiveSchema = z.object({
    storeId: z.uuid("Select a store"),
    quantity,
    unitCost: amount(9_999_999_999),
    vendorId: z.uuid().nullish(),
    reference: z.string().trim().max(60).nullish(), // invoice / delivery note
    note: z.string().trim().max(500).nullish(),
});

// POST /parts/:id/adjust → the counted quantity in one store (reason required)
export const adjustSchema = z.object({
    storeId: z.uuid("Select a store"),
    newQuantity: amount(1_000_000),
    reason: z.string().trim().min(3, "Write the reason (at least 3 characters)").max(500),
});

// POST /parts/:id/transfer → store to store
export const transferSchema = z
    .object({
        fromStoreId: z.uuid("Select the store to take from"),
        toStoreId: z.uuid("Select the store to move to"),
        quantity,
        note: z.string().trim().max(500).nullish(),
    })
    .refine((d) => d.fromStoreId !== d.toStoreId, { path: ["toStoreId"], message: "Pick two different stores" });

// POST /work-orders/:id/parts → issue a part from a store
export const issuePartSchema = z.object({ partId: z.uuid("Select a part"), storeId: z.uuid("Select a store"), quantity });

// POST /work-orders/:id/parts/:lineId/return → back to the store it came from
export const returnPartSchema = z.object({ quantity });

// TypeScript types made from the schemas
export type PartDto = z.infer<typeof partSchema>;
export type PartStatusDto = z.infer<typeof partStatusSchema>;
export type PartFilterDto = z.infer<typeof partFilterSchema>;
export type PartUsageFilterDto = z.infer<typeof partUsageFilterSchema>;
export type ReceiveDto = z.infer<typeof receiveSchema>;
export type AdjustDto = z.infer<typeof adjustSchema>;
export type TransferDto = z.infer<typeof transferSchema>;
export type IssuePartDto = z.infer<typeof issuePartSchema>;
export type ReturnPartDto = z.infer<typeof returnPartSchema>;
