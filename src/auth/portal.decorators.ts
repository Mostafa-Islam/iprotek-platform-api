/**
 * File: src/auth/portal.decorators.ts
 * Purpose: Which portal a route belongs to (checked by PortalGuard) and platform permissions.
 *          - no decorator             → company route: company or support token (platform token → 403)
 *          - @PlatformRoute()         → Super Admin portal: platform token only (others → 403)
 *          - @AnyPortal()             → any logged-in token (e.g. GET /auth/me)
 *          - @RequirePlatformPermission("platform.companies.create") → checked by PermissionsGuard
 */
import { SetMetadata } from "@nestjs/common";
import type { PlatformPermission } from "./platform-permissions.js";

export const PLATFORM_ROUTE_KEY = "platformRoute";
export const ANY_PORTAL_KEY = "anyPortal";
export const PLATFORM_PERMISSION_KEY = "platformPermission";

export const PlatformRoute = () => SetMetadata(PLATFORM_ROUTE_KEY, true);
export const AnyPortal = () => SetMetadata(ANY_PORTAL_KEY, true);
export const RequirePlatformPermission = (permission: PlatformPermission) => SetMetadata(PLATFORM_PERMISSION_KEY, permission);
