/**
 * File: src/prisma/prisma.service.ts
 * Purpose: One shared database client for the whole API.
 *          Inject it in any service to read or write tables.
 */
import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
// ESM needs the .js extension on relative imports
import { PrismaClient } from "../generated/prisma/client.js";

@Injectable()
export class PrismaService
    extends PrismaClient
    implements OnModuleInit, OnModuleDestroy {
    constructor() {
        // Prisma 7 talks to PostgreSQL through the pg driver adapter
        const adapter = new PrismaPg({
            connectionString: process.env.DATABASE_URL!,
        });
        super({ adapter });
    }

    // Open the connection when the API starts
    async onModuleInit() {
        await this.$connect();
    }

    // Close it cleanly when the API stops
    async onModuleDestroy() {
        await this.$disconnect();
    }
}