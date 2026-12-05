/**
 * File: src/prisma/prisma.module.ts
 * Purpose: Makes PrismaService available in every module
 *          without importing this module each time.
 */
import { Global, Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service.js";

// @Global = register once in AppModule, use everywhere
@Global()
@Module({
    providers: [PrismaService],
    exports: [PrismaService],
})
export class PrismaModule { }