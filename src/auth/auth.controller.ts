/**
 * File: src/auth/auth.controller.ts
 * Purpose: POST /auth/login → token (+ kind: company / platform)
 *          GET  /auth/me    → the logged-in user (any portal: company, platform or support visit)
 */
import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { z } from "zod";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { AuthService } from "./auth.service.js";
import type { JwtPayload } from "./auth.types.js";
import { CurrentUser } from "./current-user.decorator.js";
import { AnyPortal } from "./portal.decorators.js";
import { Public } from "./public.decorator.js";

// Login body rules
const loginSchema = z.object({
    email: z.email(),
    password: z.string().min(1),
});
type LoginDto = z.infer<typeof loginSchema>;

// Activation body: token from the link + the new password (same policy as the front end)
const activateSchema = z.object({
    token: z.string().min(1),
    password: z
        .string()
        .min(8, "At least 8 characters")
        .regex(/[A-Za-z]/, "Must contain a letter")
        .regex(/\d/, "Must contain a number"),
});
type ActivateDto = z.infer<typeof activateSchema>;
@Controller("auth")
export class AuthController {
    constructor(private readonly auth: AuthService) { }

    // 200 instead of the default 201, because nothing is created
    @Public()
    @Post("login")
    @HttpCode(200)
    login(@Body(new ZodValidationPipe(loginSchema)) dto: LoginDto) {
        return this.auth.login(dto.email, dto.password);
    }

    // GET /auth/me → logged-in user's profile
    @AnyPortal()
    @Get("me")
    me(@CurrentUser() user: JwtPayload) {
        return this.auth.me(user);
    }
    // GET /auth/activate/:token → { name, email } or 404
    @Public()
    @Get("activate/:token")
    getActivation(@Param("token") token: string) {
        return this.auth.getActivation(token);
    }

    // POST /auth/activate → set password, account becomes ACTIVE
    @Public()
    @Post("activate")
    @HttpCode(200)
    activate(@Body(new ZodValidationPipe(activateSchema)) dto: ActivateDto) {
        return this.auth.activate(dto.token, dto.password);
    }
}