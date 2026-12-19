/**
 * File: test/resident-world.ts
 * Purpose: The small world the Step 44 e2e tests live in: the app (with raw bodies, like main.ts), ONE temporary IMS building, residents
 *          made through the API (each a Unit Owner in their own unit, with a login), request helpers — and one clean-up by the ids of it all.
 *          Company settings and secrets a test changes are put back exactly as they were (raw rows: the developer's own keys stay readable).
 */
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { hash } from "bcryptjs";
import { randomInt } from "node:crypto";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { StorageService } from "../src/common/storage/storage.service.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { PrismaService } from "../src/prisma/prisma.service.js";
import { removeInspections } from "./inspection-cleanup.js";
import { removeCards } from "./step44-cleanup.js";

const PASSWORD = "Resident@1234";
export const dohaDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Qatar", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + n * 86_400_000));

export type TestResident = { id: string; unitId: string; userId: string; name: string; phone: string; token: string };

export class ResidentWorld {
    app!: INestApplication<App>;
    prisma!: PrismaService;
    admin = ""; // tokens
    demo = ""; // a company without any of these modules
    companyId = "";
    buildingId = "";
    levelId = "";
    readonly residents: TestResident[] = [];
    private readonly unitIds: string[] = [];
    private readonly settings: { key: string; value: Prisma.InputJsonValue | null }[] = [];
    private readonly secrets: { name: string; row: Prisma.CompanySecretUncheckedCreateInput | null }[] = [];

    constructor(private readonly tag: string, readonly stamp = Date.now().toString(36)) { }

    async open() {
        const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
        this.app = moduleRef.createNestApplication({ rawBody: true });
        await this.app.init();
        this.prisma = this.app.get(PrismaService);
        this.admin = await this.login("admin@ims.qa", "Admin@123");
        this.demo = await this.login("admin@demo.qa", "Admin@123");
        this.companyId = (await this.prisma.company.findUniqueOrThrow({ where: { code: "TNT-0001" }, select: { id: true } })).id;
        this.buildingId = (await this.prisma.building.create({ data: { companyId: this.companyId, code: `${this.tag}-${this.stamp}`, name: `E2E ${this.tag} ${this.stamp}`, type: "residential" }, select: { id: true } })).id;
        this.levelId = (await this.prisma.level.create({ data: { companyId: this.companyId, buildingId: this.buildingId, code: "01", name: "Level 1", sortOrder: 1 }, select: { id: true } })).id;
    }

    // ---------- Requests ----------

    api = () => request(this.app.getHttpServer());
    as = (token: string) => ({ authorization: `Bearer ${token}` });
    get = async (path: string, token = this.admin, expected = 200) => (await this.api().get(path).set(this.as(token)).expect(expected)).body;
    post = async (path: string, body: object, expected: number, token = this.admin) => (await this.api().post(path).set(this.as(token)).send(body).expect(expected)).body;
    login = async (email: string, password: string) => (await this.api().post("/auth/login").send({ email, password }).expect(200)).body.accessToken as string;

    // ---------- People ----------

    // A Unit Owner who moves into a new unit of our building, with a login (Requester role)
    async resident(name: string): Promise<TestResident> {
        const unit = await this.prisma.unit.create({ data: { companyId: this.companyId, buildingId: this.buildingId, levelId: this.levelId, number: `${name}-${this.stamp}`, category: "UNIT", type: "apartment" }, select: { id: true } });
        this.unitIds.push(unit.id);
        const phone = `+974 55${String(randomInt(1_000_000)).padStart(6, "0")}`;
        const full = `${name} ${this.stamp}`;
        const { id } = await this.post("/residents", { unitId: unit.id, type: "owner", name: full, phone, tags: [], appMember: false, moveInDate: dohaDay(-20) }, 201);
        const person: TestResident = { id, unitId: unit.id, userId: "", name: full, phone, token: "" };
        this.residents.push(person); // from here on the clean-up knows them
        const role = await this.prisma.role.findFirstOrThrow({ where: { companyId: this.companyId, name: "Requester" }, select: { id: true } });
        const email = `${name.toLowerCase()}.${this.stamp}@e2e.test`;
        person.userId = (await this.prisma.user.create({ data: { companyId: this.companyId, roleId: role.id, email, name: full, passwordHash: await hash(PASSWORD, 10), status: "ACTIVE", buildings: { connect: { id: this.buildingId } } }, select: { id: true } })).id;
        await this.prisma.resident.update({ where: { id }, data: { userId: person.userId } });
        person.token = await this.login(email, PASSWORD);
        return person;
    }

    // ---------- Settings and secrets of IMS, restored at the end ----------

    async setting(key: string, value: Prisma.InputJsonValue) {
        const where = { companyId_key: { companyId: this.companyId, key } };
        if (!this.settings.some((s) => s.key === key)) this.settings.push({ key, value: ((await this.prisma.companySetting.findUnique({ where }))?.value as Prisma.InputJsonValue | undefined) ?? null });
        await this.prisma.companySetting.upsert({ where, create: { companyId: this.companyId, key, value }, update: { value } });
    }

    // Puts the stored key aside, so a test can save its own
    async setAsideSecret(name: string) {
        const where = { companyId_name: { companyId: this.companyId, name } };
        this.secrets.push({ name, row: await this.prisma.companySecret.findUnique({ where }) });
        await this.prisma.companySecret.deleteMany({ where: { companyId: this.companyId, name } });
    }

    // ---------- Clean-up ----------

    async close() {
        if (!this.app) return;
        const { prisma, companyId } = this;
        const steps: (() => Promise<unknown>)[] = [];
        const ids = this.residents.map((r) => r.id);
        const storage = this.app.get(StorageService);
        steps.push(
            // The developer's own settings and keys first, whatever happens later
            ...this.settings.map((s) => () => (s.value === null ? prisma.companySetting.deleteMany({ where: { companyId, key: s.key } }) : prisma.companySetting.update({ where: { companyId_key: { companyId, key: s.key } }, data: { value: s.value } }))),
            ...this.secrets.map(({ name, row }) => async () => {
                const mine = await prisma.companySecret.findFirst({ where: { companyId, name }, select: { id: true } });
                if (mine) await prisma.auditLog.deleteMany({ where: { entityId: mine.id } });
                await prisma.companySecret.deleteMany({ where: { companyId, name } });
                if (row) await prisma.companySecret.create({ data: row });
            }),
            async () => {
                const photos = await prisma.workRequestPhoto.findMany({ where: { workRequest: { requesterResidentId: { in: ids } } }, select: { storedName: true } });
                await prisma.workRequest.deleteMany({ where: { requesterResidentId: { in: ids } } });
                await storage.removeQuietly(photos.map((p) => p.storedName));
            },
            () => prisma.assistantConversation.deleteMany({ where: { residentId: { in: ids } } }),
            () => prisma.whatsAppContact.deleteMany({ where: { residentId: { in: ids } } }),
            () => removeCards(prisma, ids),
            () => removeInspections(prisma, { unitIds: this.unitIds }, storage),
            () => prisma.residentStay.deleteMany({ where: { unitId: { in: this.unitIds } } }),
            () => prisma.resident.deleteMany({ where: { id: { in: ids } } }), // bell, usage and actions cascade
            () => prisma.user.deleteMany({ where: { id: { in: this.residents.map((r) => r.userId).filter(Boolean) } } }),
            () => (this.buildingId ? prisma.auditLog.deleteMany({ where: { companyId, OR: [{ buildingIds: { has: this.buildingId } }, { entityId: { in: ids } }, { actorId: { in: this.residents.map((r) => r.userId).filter(Boolean) } }] } }) : Promise.resolve()),
            () => (this.buildingId ? prisma.building.deleteMany({ where: { id: this.buildingId } }) : Promise.resolve()),
        );
        let failed: unknown;
        for (const step of steps) {
            try {
                await step();
            } catch (e) {
                failed ??= e; // the other steps still run; the first problem is reported
            }
        }
        await this.app.close();
        if (failed) throw failed;
    }
}
