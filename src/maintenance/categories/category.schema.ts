/**
 * File: src/maintenance/categories/category.schema.ts
 * Purpose: Rules for the POST /categories and PATCH /categories/:id body, and the GET filter.
 *          5 types (asset, part, work order, PM, defect — Step 36). Type and code are set once on create;
 *          edit doesn't send them (read-only).
 */
import { z } from "zod";

// Same values as the CategoryType enum in schema.prisma
export const CATEGORY_TYPES = ["ASSET", "PART", "WORK_ORDER", "PM", "DEFECT"] as const;

// Badge colors = design token names on the front end
export const CATEGORY_COLORS = ["primary", "success", "warning", "danger", "purple", "indigo", "teal"] as const;

export const categorySchema = z.object({
    type: z.enum(CATEGORY_TYPES),
    name: z.string().trim().min(2).max(60),
    // Upper-cased first, then checked: "hvac" → "HVAC"
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,12}$/, "Use 2–12 letters, digits or -"),
    description: z.string().trim().max(300).nullish(),
    color: z.enum(CATEGORY_COLORS),
});

// Edit: same fields without the type and the code
export const updateCategorySchema = categorySchema.omit({ type: true, code: true });

// GET /categories?type=ASSET (optional)
export const categoryFilterSchema = z.object({ type: z.enum(CATEGORY_TYPES).optional() });

// TypeScript types made from the schemas
export type CategoryDto = z.infer<typeof categorySchema>;
export type UpdateCategoryDto = z.infer<typeof updateCategorySchema>;
export type CategoryFilterDto = z.infer<typeof categoryFilterSchema>;
