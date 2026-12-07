/**
 * File: src/auth/auth.module.ts
 * Purpose: Login feature + the global AuthGuard that protects every route.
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
import { SettingsModule } from "../settings/settings.module.js";
@Module({
    imports: [
        SettingsModule, // company time zone for /auth/me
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
        // Guards run in this order: 1) logged in?  2) allowed?
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: PermissionsGuard },
    ],
    exports: [DataScopeService, PortalAccessService],
})
export class AuthModule { }