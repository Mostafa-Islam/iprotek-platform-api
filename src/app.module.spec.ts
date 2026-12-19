/**
 * File: src/app.module.spec.ts
 * Purpose: Every module of the API can be put together (Step 44): a missing provider or import fails here, not at the first start. Only the
 *          dependency graph is built — nothing starts, no database, no timers.
 */
import { Test } from "@nestjs/testing";
import { AppModule } from "./app.module.js";
import { NotificationRegistry } from "./notifications/notification-registry.js";

describe("AppModule", () => {
    it("resolves every provider", async () => {
        process.env.JWT_SECRET ??= "unit-test";
        process.env.DATABASE_URL ??= "postgresql://unit:test@localhost:1/none";
        const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
        expect(app.get(NotificationRegistry, { strict: false })).toBeDefined();
    }, 30_000);
});
