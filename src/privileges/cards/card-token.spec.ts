/**
 * File: src/privileges/cards/card-token.spec.ts
 * Purpose: Card tokens: sign / verify / expiry / tampering, the code of the day, reading what a partner types.
 */
import { CARD_TOKEN_MS, cardKey, dayCode, dayCodeMatches, readCardInput, signCard, verifyCard } from "./card-token.js";

const key = cardKey("secret-1");
const card = { id: "0b8c1a52-0d0e-4f5e-9b1e-1f2a3b4c5d6e", tokenVersion: 2 };
const now = new Date("2026-12-17T10:00:00Z");

describe("card QR token", () => {
    it("is accepted until it expires and holds only the card id and version", () => {
        const { token, expiresAt } = signCard(key, card, now);
        expect(verifyCard(key, token, now)).toEqual({ ok: true, cardId: card.id, version: 2 });
        expect(expiresAt.getTime() - now.getTime()).toBe(CARD_TOKEN_MS);
        expect(verifyCard(key, token, new Date(expiresAt.getTime() - 1000)).ok).toBe(true);
        expect(verifyCard(key, token, expiresAt)).toEqual({ ok: false, reason: "expired" });
    });

    it("refuses any change, another key and other texts", () => {
        const { token } = signCard(key, card, now);
        expect(verifyCard(key, token.replace(".2.", ".3."), now)).toEqual({ ok: false, reason: "invalid" });
        expect(verifyCard(key, token.replace(card.id, "other"), now)).toEqual({ ok: false, reason: "invalid" });
        expect(verifyCard(cardKey("secret-2"), token, now)).toEqual({ ok: false, reason: "invalid" });
        for (const text of ["", "IPC1", "a.b.c", "IPC1....", "eyJhbGciOiJIUzI1NiJ9.e30.x"]) expect(verifyCard(key, text, now)).toEqual({ ok: false, reason: "invalid" });
    });
});

describe("code of the day", () => {
    it("has six digits and changes with the day, the card and its version", () => {
        const code = dayCode(key, card, "2026-12-17");
        expect(code).toMatch(/^\d{6}$/);
        expect(dayCodeMatches(key, card, "2026-12-17", code)).toBe(true);
        expect(dayCodeMatches(key, card, "2026-12-18", code)).toBe(false);
        expect(dayCodeMatches(key, { ...card, tokenVersion: 3 }, "2026-12-17", code)).toBe(false);
    });
});

describe("what a partner scans or types", () => {
    it("reads a token or the card number with its code", () => {
        expect(readCardInput(" IPC1.a.1.2.x ")).toEqual({ kind: "token", token: "IPC1.a.1.2.x" });
        for (const typed of ["PRV-000012 123456", "prv 12 123 456", "PRV-12-123456"]) expect(readCardInput(typed)).toEqual({ kind: "typed", code: "PRV-000012", dayCode: "123456" });
    });

    it("never accepts the card number alone", () => {
        for (const typed of ["PRV-000012", "000012 123456", "hello", ""]) expect(readCardInput(typed)).toBeNull();
    });
});
