/**
 * File: src/subscriptions/module.guard.ts
 * Purpose: Global guard (after PortalGuard, before PermissionsGuard): a route with @RequireModule answers
 *          403 "Your company's subscription doesn't include Asset & Maintenance" when the module is off or
 *          expired for the token's company. Role permissions of that module are kept, just not usable.
 */
import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AuthRequest } from "../auth/auth.types.js";
import { moduleLabel } from "./module-list.js";
import { MODULE_KEY, type ModuleRequirement } from "./require-module.decorator.js";
import { SubscriptionsService } from "./subscriptions.service.js";

@Injectable()
export class ModuleGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        private readonly subscriptions: SubscriptionsService,
    ) { }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const required = this.reflector.getAllAndOverride<ModuleRequirement | undefined>(MODULE_KEY, [context.getHandler(), context.getClass()]);
        if (!required) return true;

        const request = context.switchToHttp().getRequest<AuthRequest>();
        const key = typeof required === "function" ? required(request) : required;
        const companyCode = request.user?.companyCode;
        // No module needed, or no company (the PortalGuard already refused platform tokens)
        if (!key || !companyCode) return true;

        if (await this.subscriptions.hasModule(companyCode, key)) return true;
        throw new ForbiddenException(`Your company's subscription doesn't include ${moduleLabel(key)}`);
    }
}
