/**
 * File: src/auth/public.decorator.ts
 * Purpose: @Public() marks a route that works without login (e.g. /auth/login, /health).
 */
import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);