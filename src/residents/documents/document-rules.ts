/**
 * File: src/residents/documents/document-rules.ts
 * Purpose: Resident document expiry rule — the ONE copy (pure, unit-tested in document-rules.spec.ts), like asset-rules.ts.
 *          The API sends the result with every document, resident row and the dashboard; the front end only shows it.
 *          - only QID / PASSPORT / LEASE_CONTRACT expire (EXPIRY_KINDS); other kinds are always "none"
 *          - expiryDays  = days from the company's "today" to the expiry date (negative = expired)
 *          - expiryState = "none" | "expired" | "soon" (≤ DOCUMENT_SOON_DAYS days left) | "ok"
 *          - per resident and kind ONLY the document with the latest expiry date counts: uploading a renewed QID clears
 *            the alert of the old one (the old one is "superseded")
 *          - only current residents (ACTIVE / PENDING) get alerts — a moved-out resident never alerts
 */
import type { RecordStatus, ResidentDocumentKind } from "../../generated/prisma/client.js";

// Days before the expiry date that count as "expiring soon"
export const DOCUMENT_SOON_DAYS = 30;

// Kinds with an expiry rule
export const EXPIRY_KINDS: readonly ResidentDocumentKind[] = ["QID", "PASSPORT", "LEASE_CONTRACT"];

// Residents that can have alerts (still living there)
const CURRENT: readonly RecordStatus[] = ["ACTIVE", "PENDING"];

export type ExpiryState = "none" | "expired" | "soon" | "ok";
export type DocumentAlert = "soon" | "expired";

const DAY_MS = 24 * 60 * 60 * 1000;

// What the rule needs of a document (expiry and today are plain dates: UTC midnight, like @db.Date)
export type ExpiryInput = { id: string; kind: ResidentDocumentKind; expiryDate: Date | null };

// Days left and state of ONE document
export function documentExpiry(kind: ResidentDocumentKind, expiry: Date | null, today: Date) {
    if (!expiry || !EXPIRY_KINDS.includes(kind)) return { expiryDays: null, expiryState: "none" as ExpiryState };
    const expiryDays = Math.round((expiry.getTime() - today.getTime()) / DAY_MS);
    const expiryState: ExpiryState = expiryDays < 0 ? "expired" : expiryDays <= DOCUMENT_SOON_DAYS ? "soon" : "ok";
    return { expiryDays, expiryState };
}

// Ids of the documents that count: per kind with an expiry rule, the one with the latest expiry date
// (equal dates → the first in the list counts)
export function countingIds(docs: ExpiryInput[]): Set<string> {
    const best = new Map<ResidentDocumentKind, ExpiryInput>();
    for (const d of docs) {
        if (!d.expiryDate || !EXPIRY_KINDS.includes(d.kind)) continue;
        const current = best.get(d.kind);
        if (!current || d.expiryDate.getTime() > current.expiryDate!.getTime()) best.set(d.kind, d);
    }
    return new Set([...best.values()].map((d) => d.id));
}

// Every document of ONE resident with its state, alert (null = none) and "superseded" (a newer one of the kind counts)
export function withExpiry<T extends ExpiryInput>(docs: T[], today: Date, residentStatus: RecordStatus) {
    const counting = countingIds(docs);
    const current = CURRENT.includes(residentStatus);
    return docs.map((d) => {
        const { expiryDays, expiryState } = documentExpiry(d.kind, d.expiryDate, today);
        const counts = counting.has(d.id);
        const alert: DocumentAlert | null = current && counts && (expiryState === "soon" || expiryState === "expired") ? expiryState : null;
        return { ...d, expiryDays, expiryState, alert, superseded: expiryState !== "none" && !counts };
    });
}

// Alert counts of ONE resident: { expiring, expired } — used by the residents list, its ?documents= filter and the dashboard
export function residentAlerts(docs: ExpiryInput[], today: Date, residentStatus: RecordStatus) {
    const rows = withExpiry(docs, today, residentStatus);
    return {
        expiring: rows.filter((d) => d.alert === "soon").length,
        expired: rows.filter((d) => d.alert === "expired").length,
    };
}
