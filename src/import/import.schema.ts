/**
 * File: src/import/import.schema.ts
 * Purpose: Rules for the import routes: the :entity in the URL and the commit body.
 */
import { z } from "zod";
import { IMPORT_ENTITIES } from "./import.types.js";

// /import/:entity/… → one of the 6 entities (400 otherwise)
export const importEntitySchema = z.enum(IMPORT_ENTITIES, { error: "Unknown import type" });

// POST /import/jobs/:id/commit → "all" (only without errors) or "valid-only" (error rows skipped)
export const commitSchema = z.object({ mode: z.enum(["all", "valid-only"]) });

// TypeScript types made from the schemas
export type CommitDto = z.infer<typeof commitSchema>;
