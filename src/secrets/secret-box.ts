/**
 * File: src/secrets/secret-box.ts
 * Purpose: Encrypts the keys of external services (CORE, Step 44), pure and unit-tested (secret-box.spec.ts): AES-256-GCM with the key
 *          INTEGRATIONS_KEY (32 random bytes as base64 or 64 hex characters).
 *          - The text is bound to its company and name: a row copied to another company can't be opened there
 *          - open() never throws: a missing or changed key, or a damaged row → null ("needs re-entry"). Nothing is ever kept as plain text
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const IV_BYTES = 12;
const TAG_BYTES = 16;

// The .env value → 32 bytes, or null when it is missing or has the wrong form
export function parseKey(text: string | undefined): Buffer | null {
    const value = text?.trim() ?? "";
    if (/^[0-9a-f]{64}$/i.test(value)) return Buffer.from(value, "hex");
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
    return Buffer.from(value, "base64");
}

const boundTo = (companyId: string, name: string) => Buffer.from(`${companyId}:${name}`, "utf8");

// → base64 of iv + tag + data
export function seal(key: Buffer, companyId: string, name: string, plain: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(boundTo(companyId, name));
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function open(key: Buffer | null, companyId: string, name: string, sealed: string): string | null {
    if (!key) return null;
    try {
        const bytes = Buffer.from(sealed, "base64");
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, IV_BYTES));
        decipher.setAAD(boundTo(companyId, name));
        decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
        return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
    } catch {
        return null; // another key, or a damaged row
    }
}
