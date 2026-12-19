/**
 * File: src/whatsapp/rules/webhook-signature.ts
 * Purpose: Is this webhook really from Meta? (Step 44), pure and unit-tested. X-Hub-Signature-256 = HMAC-SHA256 of the RAW body with the app
 *          secret: the bytes as they arrived, never a parsed and re-written JSON.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const signBody = (raw: Buffer, appSecret: string) => `sha256=${createHmac("sha256", appSecret).update(raw).digest("hex")}`;

export function signatureOk(raw: Buffer | undefined, header: string | undefined, appSecret: string | null): boolean {
    if (!raw || !appSecret || !header || !/^sha256=[0-9a-f]{64}$/i.test(header)) return false;
    return timingSafeEqual(Buffer.from(header.toLowerCase()), Buffer.from(signBody(raw, appSecret)));
}
