/**
 * File: src/auth/auth.module.ts
 * Purpose: Login feature + the global AuthGuard that protects every route.
 */
import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { PermissionsGuard } from "./permissions.guard.js";
@Module({
    imports: [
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
        // Guards run in this order: 1) logged in?  2) allowed?
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: PermissionsGuard },
    ],
})
export class AuthModule { }