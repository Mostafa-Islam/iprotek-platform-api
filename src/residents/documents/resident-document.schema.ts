/**
 * File: src/residents/documents/resident-document.schema.ts
 * Purpose: Limits and body rules of the resident documents routes (Step 34).
 *          The upload is multipart: the details arrive as text fields next to the file ("" = not given,
 *          applyLease "true" / "false"); the PATCH body is JSON (null = clear). Dates are "YYYY-MM-DD".
 *          applyLease = also set the resident's lease start / end from the contract's issue / expiry dates
 *          (only a LEASE_CONTRACT of a tenant, both dates given — checked by the service).
 */
import { z } from "zod";
import { MB } from "../../common/storage/uploads.js";

// Same values as the ResidentDocumentKind enum in schema.prisma
export const RESIDENT_DOCUMENT_KINDS = ["QID", "PASSPORT", "LEASE_CONTRACT", "OWNERSHIP_DEED", "TENANCY_REGISTRATION", "OTHER"] as const;

// At most 30 files per resident, 10 MB each (a PDF or a photo of a QID)
export const MAX_RESIDENT_DOCUMENTS = 30;
export const MAX_RESIDENT_DOCUMENT_BYTES = 10 * MB;

// Multipart text: "" → undefined (not given)
const blank = (v: unknown) => (v === "" ? undefined : v);
const plainDate = z.iso.date("Use the format YYYY-MM-DD");
// JSON true / false, or the multipart text "true" / "false"
const flag = z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean()).optional();

// Fields shared by the upload and the edit
const details = {
    kind: z.enum(RESIDENT_DOCUMENT_KINDS, "Choose the document type"),
    title: z.preprocess(blank, z.string().trim().max(120).nullish()),
    issueDate: z.preprocess(blank, plainDate.nullish()),
    expiryDate: z.preprocess(blank, plainDate.nullish()),
    stayId: z.preprocess(blank, z.uuid("Choose a stay").nullish()), // the stay a lease contract belongs to
    applyLease: flag,
};

// The expiry date can't be before the issue date ("YYYY-MM-DD" strings compare correctly)
const datesInOrder = (d: { issueDate?: string | null; expiryDate?: string | null }) => !d.issueDate || !d.expiryDate || d.expiryDate >= d.issueDate;
const DATES_MESSAGE = { message: "The expiry date can't be before the issue date", path: ["expiryDate"] };

// POST /residents/:id/documents (multipart fields next to "file")
export const residentDocumentUploadSchema = z.object(details).refine(datesInOrder, DATES_MESSAGE);

// PATCH /residents/:id/documents/:docId (details only; the file itself never changes — upload a new one)
export const residentDocumentUpdateSchema = z.object(details).refine(datesInOrder, DATES_MESSAGE);

export type ResidentDocumentDto = z.infer<typeof residentDocumentUploadSchema>;

// GET /residents?documents= (optional): residents with an expiring / expired document (dashboard links)
export const documentAlertFilterSchema = z.enum(["expiring", "expired"]).optional();
export type DocumentAlertFilter = z.infer<typeof documentAlertFilterSchema>;
