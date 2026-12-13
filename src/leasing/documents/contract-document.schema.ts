/**
 * File: src/leasing/documents/contract-document.schema.ts
 * Purpose: Rules for POST /contracts/:id/documents (multipart "file" + kind + title): PDF or photo by the bytes,
 *          10 MB, at most 20 per contract (shared core upload rules, Step 29).
 */
import { z } from "zod";
import { MB } from "../../common/storage/uploads.js";

export const CONTRACT_DOCUMENT_KINDS = ["SIGNED_CONTRACT", "ADDENDUM", "REGISTRATION", "ID_COPY", "OTHER"] as const;
export const MAX_CONTRACT_DOCUMENT_BYTES = 10 * MB;
export const MAX_CONTRACT_DOCUMENTS = 20;

export const contractDocumentSchema = z.object({
    kind: z.enum(CONTRACT_DOCUMENT_KINDS),
    title: z.string().trim().max(150).nullish(),
});

export type ContractDocumentDto = z.infer<typeof contractDocumentSchema>;
