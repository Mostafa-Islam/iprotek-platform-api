/**
 * File: src/auth/platform-permissions.ts
 * Purpose: Permissions of the iProtek Super Admin portal and what each platform role gets.
 *          Kept apart from the company list (permission-list.ts): a company role can never hold them
 *          (role create / edit rejects unknown names). ⚠ Mirrored by the front end config/platform.ts.
 *          Also: what a support visit ("Enter company") may do inside a company.
 */
import type { PlatformRole, SupportMode } from "../generated/prisma/client.js";
import { ALL_PERMISSIONS } from "./permission-list.js";

export const PLATFORM_PERMISSIONS = [
    "platform.companies.view", // overview, list, detail, support log
    "platform.companies.create",
    "platform.companies.edit", // profile, new activation link for a pending admin
    "platform.companies.suspend", // suspend / activate
    "platform.companies.modules", // subscriptions
    "platform.companies.enter", // "Enter company" (mode by role)
    "platform.email.test", // send a test email with a company's sender name (Step 41, Owner only)
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

// Platform Owner = everything; Platform Support = look and help (read-only inside companies)
export const PLATFORM_ROLE_PERMISSIONS: Record<PlatformRole, readonly PlatformPermission[]> = {
    OWNER: PLATFORM_PERMISSIONS,
    SUPPORT: ["platform.companies.view", "platform.companies.enter"],
};

// The support mode a role gets when it enters a company
export const SUPPORT_MODE: Record<PlatformRole, SupportMode> = { OWNER: "FULL", SUPPORT: "READ_ONLY" };

// Company permissions during a support visit: FULL = everything, READ_ONLY = every "*.view"
// (non-GET requests are refused by the PortalGuard anyway)
export function supportPermissions(mode: SupportMode): string[] {
    return mode === "FULL" ? ["*"] : ALL_PERMISSIONS.filter((p) => p.endsWith(".view"));
}

// Support visits last 1 hour; a FULL visit needs a reason of at least 10 characters
export const SUPPORT_SESSION_MS = 60 * 60 * 1000;
export const FULL_REASON_MIN = 10;
