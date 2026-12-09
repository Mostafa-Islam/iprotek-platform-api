/**
 * File: src/audit/audit-redact.ts
 * Purpose: Pure helpers that decide WHAT an audit row may keep (CORE, unit-tested in audit-redact.spec.ts):
 *          - diffChanges(before, after) → only the fields that really changed, as { field: { from, to } }
 *          - redactChanges(changes)     → the ONE redact list applied to every row:
 *              · secrets (password, hash, token, secret, activation…) are dropped completely, at any depth
 *              · ID numbers (idNumber, QID, passport…) are masked: { from: "•••", to: "•••" }
 *              · long strings are cut, and a too-big result keeps only the field names ("changed")
 *          AuditService.log() always runs redactChanges(), so a caller can't store a secret by mistake.
 */

// One change of one field
export type FieldChange = { from: unknown; to: unknown };
export type AuditChanges = Record<string, FieldChange | "changed">;

// ---------- The redact list (keep it here, in ONE place) ----------

// Keys holding secrets: never stored, not even masked (matched case-insensitively, as a part of the key)
export const SECRET_KEY_PARTS = ["password", "hash", "token", "secret", "activation"] as const;

// Keys holding personal ID numbers: stored only as "•••" (the field name stays, so "ID number changed" is visible)
export const MASKED_KEY_PARTS = ["idnumber", "qid", "passport", "nationalid"] as const;

// What a masked value looks like
export const MASK = "•••";

// Strings longer than this are cut; a JSON larger than MAX_CHANGES_BYTES keeps only the field names
export const MAX_STRING = 500;
export const MAX_CHANGES_BYTES = 16_000;

const lower = (key: string) => key.toLowerCase().replace(/[^a-z]/g, "");
export const isSecretKey = (key: string) => SECRET_KEY_PARTS.some((p) => lower(key).includes(p));
export const isMaskedKey = (key: string) => MASKED_KEY_PARTS.some((p) => lower(key).includes(p));

// ---------- Normalising values ----------

// Prisma Decimal (has toFixed) → number; Date → ISO text (date only at UTC midnight, like @db.Date)
function plain(value: unknown): unknown {
    if (value === undefined) return null;
    if (value instanceof Date) {
        const iso = value.toISOString();
        return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
    }
    if (value && typeof value === "object" && "toFixed" in value && typeof (value as { toFixed: unknown }).toFixed === "function") {
        return Number((value as { toFixed: () => string }).toFixed());
    }
    if (Array.isArray(value)) return value.map(plain);
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, plain(v)]));
    }
    return value;
}

// Same value? (arrays of plain text compare without order: tags, permissions, ids)
function same(a: unknown, b: unknown): boolean {
    const sortList = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? [...v].sort() : v);
    return JSON.stringify(sortList(a)) === JSON.stringify(sortList(b));
}

// ---------- Diff ----------

// Fields of "after" (or the given list) whose value differs from "before". Undefined in "after" = not sent → skipped.
export function diffChanges(
    before: Record<string, unknown> | null | undefined,
    after: Record<string, unknown>,
    fields: string[] = Object.keys(after),
): AuditChanges {
    const changes: AuditChanges = {};
    for (const field of fields) {
        if (after[field] === undefined) continue;
        const from = plain(before?.[field]);
        const to = plain(after[field]);
        if (!same(from, to)) changes[field] = { from, to };
    }
    return changes;
}

// ---------- Redact ----------

// Masks one ID value (empty stays empty, so "added" / "removed" is still visible)
const mask = (value: unknown) => (value === null || value === undefined || value === "" ? null : MASK);

// Removes secrets / masks ID numbers inside any value (settings values, nested objects, lists)
export function redactValue(value: unknown): unknown {
    if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
    if (Array.isArray(value)) return value.map(redactValue);
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (isSecretKey(k)) continue;
            out[k] = isMaskedKey(k) ? mask(v) : redactValue(v);
        }
        return out;
    }
    return value;
}

// The redact list applied to a whole "changes" object (null when nothing is left)
export function redactChanges(changes: AuditChanges | null | undefined): AuditChanges | null {
    if (!changes) return null;
    const out: AuditChanges = {};
    for (const [field, change] of Object.entries(changes)) {
        if (isSecretKey(field)) continue; // secrets: not even the field name
        if (change === "changed") out[field] = "changed";
        else if (isMaskedKey(field)) out[field] = { from: mask(change.from), to: mask(change.to) };
        else out[field] = { from: redactValue(plain(change.from)), to: redactValue(plain(change.to)) };
    }
    if (Object.keys(out).length === 0) return null;

    // Too big for one row → keep only which fields changed
    if (JSON.stringify(out).length > MAX_CHANGES_BYTES) {
        return Object.fromEntries(Object.keys(out).map((k) => [k, "changed" as const]));
    }
    return out;
}

// "name, phone and 2 more" — readable list of changed fields for a summary
export function changedList(changes: AuditChanges): string {
    const keys = Object.keys(changes);
    if (keys.length <= 3) return keys.join(", ");
    return `${keys.slice(0, 3).join(", ")} and ${keys.length - 3} more`;
}
