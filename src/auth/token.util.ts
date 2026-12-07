/**
 * File: src/auth/token.util.ts
 * Purpose: One-time tokens for links (activation, later password reset).
 *          The link carries the token; the database only keeps its sha256 hash.
 */
import { createHash, randomBytes } from "node:crypto";

// 64 random hex characters — impossible to guess
export const newToken = () => randomBytes(32).toString("hex");

// Same input → same hash, so we can look the token up without storing it
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
// Activation links work for 7 days (admins and staff portal access)
export const ACTIVATION_LINK_MS = 7 * 24 * 60 * 60 * 1000;

// New activation link: the plain token (goes in the link, shown once) + what the database stores
export function newActivation() {
    const token = newToken();
    return { token, activationTokenHash: hashToken(token), activationExpiresAt: new Date(Date.now() + ACTIVATION_LINK_MS) };
}
