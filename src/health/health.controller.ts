/**
 * File: src/health/health.controller.ts
 * Purpose: GET /health checks that the API and the database are working.
 */
import { Controller, Get } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";

@Controller("health")
export class HealthController {
    constructor(private readonly prisma: PrismaService) { }

    @Get()
    async check() {
        // Simple query: if this works, the database connection is fine
        const companies = await this.prisma.company.count();

        return {
            status: "ok",
            database: "connected",
            companies,
            time: new Date().toISOString(),
        };
    }
}