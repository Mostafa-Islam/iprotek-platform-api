/**
 * File: src/auth/require-permission.decorator.ts
 * Purpose: @RequirePermission("buildings.create") — the route needs this permission.
 *          Routes without it only need a logged-in user.
 */
import { SetMetadata } from "@nestjs/common";

export const PERMISSION_KEY = "permission";
export const RequirePermission = (permission: string) => SetMetadata(PERMISSION_KEY, permission);