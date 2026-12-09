/**
 * File: src/auth/auth.module.ts
 * Purpose: Login feature + the global guards that protect every route, in this order:
 *          AuthGuard (token) → PortalGuard (company / platform / support token, suspended company, support
 *          session + its log) → ModuleGuard (@RequireModule, subscriptions) → PermissionsGuard.
 *          Exports DataScopeService (core: apply the role's data scope) and PortalAccessService
 *          (core: logins for staff and residents).
 */
import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { DataScopeService } from "./data-scope.js";
import { PortalAccessService } from "./portal-access.service.js";
import { PermissionsGuard } from "./permissions.guard.js";
import { PortalGuard } from "./portal.guard.js";
import { SettingsModule } from "../settings/settings.module.js";
import { ModuleGuard } from "../subscriptions/module.guard.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
@Module({
    imports: [
        SettingsModule, // company time zone for /auth/me
        SubscriptionsModule, // company modules for /auth/me and ModuleGuard
        // Reads JWT_SECRET when the app starts; tokens last 8 hours
        JwtModule.registerAsync({
            global: true,
            useFactory: () => ({
                secret: process.env.JWT_SECRET,
                signOptions: { expiresIn: "8h" },
            }),
        }),
    ],
    controllers: [AuthController],
    providers: [
        AuthService,
        DataScopeService,
        PortalAccessService,
        // Guards run in this order: 1) logged in?  2) right portal?  3) module in the plan?  4) allowed?
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: PortalGuard },
        { provide: APP_GUARD, useClass: ModuleGuard },
        { provide: APP_GUARD, useClass: PermissionsGuard },
    ],
    exports: [DataScopeService, PortalAccessService],
})
export class AuthModule { }