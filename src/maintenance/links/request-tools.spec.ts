/**
 * File: src/maintenance/links/request-tools.spec.ts
 * Purpose: The chat tools of Maintenance never leave the resident: an id passed by the model is dropped, the query is always filtered by
 *          the server's own homes, and a request is only prepared for one of their units or a common area of their building.
 */
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { ResidentHome } from "../../residents/resident-home.js";
import { ResidentToolRegistry, type ActionTool, type ReadTool, type ToolContext } from "../../resident-tools/resident-tools.js";
import type { WorkRequestsService } from "../work-requests/work-requests.service.js";
import { RequestToolsService } from "./request-tools.service.js";

const home = (n: number, buildingId = "b1"): ResidentHome => ({ residentId: `r${n}`, userId: "u1", name: "Sara", type: "owner", companyId: "c1", companyCode: "TNT-1", unitId: `unit${n}`, unitNumber: `U-${n}`, levelId: "l1", buildingId, buildingName: "Tower" });
const ctx = (homes: ResidentHome[]): ToolContext => ({ companyCode: "TNT-1", companyId: "c1", channel: "APP", homes, userId: "u1", permissions: ["*"], showAmounts: false, timeZone: "Asia/Qatar", today: "2026-12-17" });

function setup(areas: object[] = []) {
    const requests = vi.fn().mockResolvedValue([]);
    const units = vi.fn().mockResolvedValue(areas);
    const createForResident = vi.fn().mockResolvedValue({ id: "w1", code: "WR-000001" });
    const prisma = { workRequest: { findMany: requests }, unit: { findMany: units }, $transaction: (work: (tx: unknown) => unknown) => work({}) } as unknown as PrismaService;
    const registry = new ResidentToolRegistry();
    new RequestToolsService(prisma, { createForResident } as unknown as WorkRequestsService, registry).onModuleInit();
    const tools = (homes: ResidentHome[]) => registry.available(ctx(homes), ["maintenance"]);
    const tool = <T>(name: string) => tools([home(1)]).find((t) => t.name === name) as T;
    return { requests, units, createForResident, tools, read: tool<ReadTool>("my_work_requests"), create: tool<ActionTool>("create_work_request") };
}

const input = { title: "Water leak", description: "Water under the kitchen sink" };

describe("my_work_requests", () => {
    it("drops a resident id given by the model and reads only the server's residents", async () => {
        const { read, requests } = setup();
        const parsed = read.input.parse({ residentId: "r-other", resident_id: "r-other", companyId: "c2" });
        expect(parsed).toEqual({});
        await read.run(ctx([home(1), home(2)]), parsed);
        expect(requests.mock.calls[0][0].where).toMatchObject({ companyId: "c1", requesterResidentId: { in: ["r1", "r2"] } });
    });
});

describe("create_work_request", () => {
    it("only prepares: nothing is created before execute()", async () => {
        const { create, createForResident } = setup();
        const p = await create.prepare(ctx([home(1)]), create.input.parse(input));
        expect(p).toMatchObject({ payload: { residentId: "r1", place: { unitId: "unit1", buildingId: "b1" } }, details: [{ label: "title" }, { label: "description" }, { label: "place", value: "U-1, Tower" }] });
        expect(createForResident).not.toHaveBeenCalled();
    });

    it("lets a resident with two units choose one of their own, never another one", async () => {
        const { create } = setup();
        const two = ctx([home(1), home(2)]);
        expect(await create.prepare(two, create.input.parse(input))).toHaveProperty("problem");
        expect(await create.prepare(two, create.input.parse({ ...input, unit: "U-2" }))).toMatchObject({ payload: { residentId: "r2", place: { unitId: "unit2" } } });
        expect(await create.prepare(two, create.input.parse({ ...input, unit: "U-9" }))).toHaveProperty("problem");
    });

    it("searches common areas only in the resident's building", async () => {
        const lobby = { id: "a1", number: "P-G01", type: "lobby", levelId: "lg", level: { name: "Ground" } };
        const { create, units } = setup([lobby, { ...lobby, id: "a2", number: "P-G02", type: "gym" }]);
        const p = await create.prepare(ctx([home(1)]), create.input.parse({ ...input, common_area: "Lobby" }));
        expect(p).toMatchObject({ payload: { place: { unitId: "a1", buildingId: "b1" } } });
        expect(units.mock.calls[0][0].where).toMatchObject({ companyId: "c1", buildingId: "b1", category: "AREA" });
        expect(await create.prepare(ctx([home(1)]), create.input.parse({ ...input, common_area: "U-777" }))).toHaveProperty("problem");
    });

    it("refuses to run for somebody who moved out after preparing it, and there is no tool for them", async () => {
        const { create, createForResident, tools } = setup();
        const payload = { ...input, residentId: "r1", place: { buildingId: "b1", levelId: "l1", unitId: "unit1" } };
        await expect(create.execute(ctx([]), payload)).rejects.toThrow();
        await expect(create.execute(ctx([home(1, "b2")]), payload)).rejects.toThrow(); // moved to another building
        expect(createForResident).not.toHaveBeenCalled();
        expect(tools([])).toEqual([]);
        await expect(create.execute(ctx([home(1)]), payload)).resolves.toEqual({ id: "w1", code: "WR-000001" });
        expect(createForResident.mock.calls[0][1]).toMatchObject({ source: "ASSISTANT", resident: { id: "r1" } });
    });
});
