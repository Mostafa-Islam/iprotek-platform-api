/**
 * File: test/app.e2e-spec.ts
 * Purpose: Smoke test of the whole app: it starts, GET /health (public) answers with the database connected,
 *          and a protected route without a token is refused (401). Needs Docker + .env (same as the other e2e tests).
 *          Run: npm run test:e2e
 */
import "dotenv/config";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";

describe("App (e2e)", () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        app = moduleRef.createNestApplication();
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    // Public route: API up + database reachable
    it("GET /health → ok, database connected", async () => {
        const res = await request(app.getHttpServer()).get("/health").expect(200);
        expect(res.body).toMatchObject({ status: "ok", database: "connected" });
    });

    // Every other route needs a login
    it("GET /auth/me without a token → 401", async () => {
        await request(app.getHttpServer()).get("/auth/me").expect(401);
    });
});
