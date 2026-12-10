/**
 * File: src/maintenance/assets/asset.schema.ts
 * Purpose: Rules for the POST /assets and PATCH /assets/:id body, and the GET /assets filters.
 *          Optional fields accept null = "clear this field". Dates are "YYYY-MM-DD", cost is QAR.
 *          The asset code (AST-00001) is NOT in the body: the API generates it.
 *          Location: building required, level and unit optional (unit needs its level).
 */
import { z } from "zod";

// Same values as the enums in schema.prisma.
// UNDER_MAINTENANCE is set / cleared automatically by work orders — the service refuses it by hand (400).
export const ASSET_STATUSES = ["ACTIVE", "UNDER_MAINTENANCE", "OUT_OF_SERVICE", "DISPOSED"] as const;
export const ASSET_CRITICALITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;

// "2026-03-01" (no time)
const date = z.iso.date("Use the format YYYY-MM-DD").nullish();
// Short optional text (brand, model…)
const text = z.string().trim().max(100).nullish();

export const assetSchema = z.object({
    name: z.string().trim().min(2).max(120),
    categoryId: z.uuid("Select a category"),
    buildingId: z.uuid("Select a building"),
    levelId: z.uuid().nullish(),
    unitId: z.uuid().nullish(), // may be a common area (plant room…)
    brand: text,
    model: text,
    serialNumber: text,
    supplier: text,
    purchaseDate: date,
    purchaseCost: z.number().min(0).max(9_999_999_999).nullish(),
    installDate: date,
    warrantyExpiry: date,
    status: z.enum(ASSET_STATUSES),
    criticality: z.enum(ASSET_CRITICALITIES),
    notes: z.string().trim().max(1000).nullish(),
});

// GET /assets?buildingId=&levelId=&unitId=&categoryId=&status=&criticality= (all optional)
export const assetFilterSchema = z.object({
    buildingId: z.uuid().optional(),
    levelId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    status: z.enum(ASSET_STATUSES).optional(),
    criticality: z.enum(ASSET_CRITICALITIES).optional(),
    warranty: z.enum(["soon", "expired"]).optional(), // warrantyAlert (asset-rules.ts): assets in use only
});

// ---------- Files (Step 29) ----------

// Photos (JPG / PNG / WebP) 5 MB, documents (PDF) 10 MB, at most 20 files per asset — checked by the shared
// core rules (common/storage/uploads.ts); the upload interceptor's limit is the biggest size
export const MAX_ASSET_FILES = 20;
export const MAX_ASSET_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_ASSET_DOCUMENT_BYTES = 10 * 1024 * 1024;

// TypeScript types made from the schemas
export type AssetDto = z.infer<typeof assetSchema>;
export type AssetFilterDto = z.infer<typeof assetFilterSchema>;
