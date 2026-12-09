/**
 * File: src/subscriptions/require-module.decorator.ts
 * Purpose: @RequireModule("maintenance") on a controller (or route) → ModuleGuard refuses with 403 when the
 *          company's subscription doesn't include that module today. A function may pick the module from
 *          the request (e.g. Settings → the module of the :key), undefined = core.
 */
import { SetMetadata } from "@nestjs/common";
import type { AuthRequest } from "../auth/auth.types.js";

export const MODULE_KEY = "requiredModule";
export type ModuleRequirement = string | ((request: AuthRequest) => string | undefined);

export const RequireModule = (module: ModuleRequirement) => SetMetadata(MODULE_KEY, module);
