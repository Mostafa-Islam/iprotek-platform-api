/**
 * File: src/privileges/cards/card-token.ts
 * Purpose: What proves a card at a partner (Step 44), pure and unit-tested (card-token.spec.ts):
 *          - the QR: "IPC1.<card id>.<version>.<expiry>.<signature>" — HMAC-SHA256, 24 hours. Never the resident's id or name. The app makes
 *            a new one whenever it opens; raising the card's version stops every older one
 *          - typing: the card number + a 6-digit code of the day. The number alone opens nothing, so names can't be found by guessing
 *          The key is derived from JWT_SECRET for this one purpose: a card token is never a login token, and the other way round.
 */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

export const CARD_TOKEN_MS = 24 * 60 * 60 * 1000;
const PREFIX = "IPC1";

export const cardKey = (secret: string) => Buffer.from(hkdfSync("sha256", secret, "", "iprotek:privilege-card", 32));

const signature = (key: Buffer, text: string) => createHmac("sha256", key).update(text).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function signCard(key: Buffer, card: { id: string; tokenVersion: number }, now: Date): { token: string; expiresAt: Date } {
    const expiresAt = new Date(now.getTime() + CARD_TOKEN_MS);
    const text = `${PREFIX}.${card.id}.${card.tokenVersion}.${Math.floor(expiresAt.getTime() / 1000)}`;
    return { token: `${text}.${signature(key, text)}`, expiresAt };
}

export type TokenCheck = { ok: true; cardId: string; version: number } | { ok: false; reason: "invalid" | "expired" };

// The signature first: nothing of an unsigned text is used
export function verifyCard(key: Buffer, token: string, now: Date): TokenCheck {
    const cut = token.lastIndexOf(".");
    const text = token.slice(0, cut);
    if (cut < 0 || !same(token.slice(cut + 1), signature(key, text))) return { ok: false, reason: "invalid" };
    const [prefix, cardId, version, expiry] = text.split(".");
    if (prefix !== PREFIX || !expiry) return { ok: false, reason: "invalid" };
    return Number(expiry) * 1000 <= now.getTime() ? { ok: false, reason: "expired" } : { ok: true, cardId, version: Number(version) };
}

// Six digits for one card and one day (company time zone)
export function dayCode(key: Buffer, card: { id: string; tokenVersion: number }, day: string): string {
    const n = createHmac("sha256", key).update(`day:${card.id}:${card.tokenVersion}:${day}`).digest().readUInt32BE(0);
    return String(n % 1_000_000).padStart(6, "0");
}

export const dayCodeMatches = (key: Buffer, card: { id: string; tokenVersion: number }, day: string, typed: string) => same(dayCode(key, card, day), typed);

// What was scanned or typed: a token, or "PRV-000012 123456" (any case, spaces or dashes between)
export type CardInput = { kind: "token"; token: string } | { kind: "typed"; code: string; dayCode: string } | null;

export function readCardInput(text: string): CardInput {
    const value = text.trim();
    if (value.startsWith(`${PREFIX}.`)) return { kind: "token", token: value };
    const m = /^PRV[\s-]*(\d{1,6})[\s-]+(\d{3})[\s-]?(\d{3})$/i.exec(value);
    return m ? { kind: "typed", code: `PRV-${m[1].padStart(6, "0")}`, dayCode: m[2] + m[3] } : null;
}
