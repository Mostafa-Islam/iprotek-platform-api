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