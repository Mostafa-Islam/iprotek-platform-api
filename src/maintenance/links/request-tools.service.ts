/**
 * File: src/maintenance/links/request-tools.service.ts
 * Purpose: What Maintenance offers to the chats of residents (Step 44, core ResidentToolRegistry): their open work requests with the status,
 *          and a new work request — prepared first, created only after the resident confirmed it. The place is one of THEIR units or a common
 *          area of their building; the server writes the confirm card.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { z } from "zod";
import { withCodeRetry } from "../../common/codes.js";
import type { LinkPlace } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { chooseHome, ResidentToolRegistry, type ActionTool, type ReadTool, type ToolContext } from "../../resident-tools/resident-tools.js";
import { WorkRequestsService } from "../work-requests/work-requests.service.js";

const newRequest = z.object({
    title: z.string().trim().min(3).max(150).describe("Short title of the problem, e.g. 'Water leak under the kitchen sink'"),
    description: z.string().trim().min(10).max(2000).describe("What is wrong, in the resident's own words (at least 10 characters)"),
    unit: z.string().trim().max(30).optional().describe("Number of the resident's own unit, only when they have more than one"),
    common_area: z.string().trim().max(60).optional().describe("Only for a problem in a shared place: its name or number, e.g. 'lobby' or 'P-G01'"),
});
type Payload = { title: string; description: string; place: LinkPlace; residentId: string };

@Injectable()
export class RequestToolsService implements OnModuleInit {
    constructor(
        private readonly prisma: PrismaService,
        private readonly requests: WorkRequestsService,
        private readonly registry: ResidentToolRegistry, // core
    ) { }

    onModuleInit() {
        this.registry.register(this.mine, this.create);
    }

    private readonly mine: ReadTool<Record<string, never>> = {
        kind: "read",
        name: "my_work_requests",
        description: "The resident's own maintenance requests of the last 90 days, with the status and the planned work. Use it for 'what about my request?'",
        module: "maintenance",
        permission: "work-requests.view",
        input: z.object({}),
        run: async (ctx) => {
            const rows = await this.prisma.workRequest.findMany({
                where: { companyId: ctx.companyId, requesterResidentId: { in: ctx.homes.map((h) => h.residentId) }, createdAt: { gte: new Date(Date.now() - 90 * 86_400_000) } },
                orderBy: { createdAt: "desc" },
                take: 20,
                select: { requestNumber: true, title: true, kind: true, status: true, rejectionReason: true, createdAt: true, workOrder: { select: { status: true, dueDate: true } }, defect: { select: { status: true, targetDate: true } } },
            });
            return rows.map((r) => ({
                code: r.requestNumber,
                title: r.title,
                kind: r.kind,
                status: r.workOrder?.status ?? r.defect?.status ?? r.status,
                open: !(r.status === "REJECTED" || r.status === "CANCELLED" || ["COMPLETED", "CLOSED", "CANCELLED"].includes(r.workOrder?.status ?? "") || ["CLOSED"].includes(r.defect?.status ?? "")),
                sentOn: r.createdAt.toISOString().slice(0, 10),
                plannedFor: (r.workOrder?.dueDate ?? r.defect?.targetDate)?.toISOString().slice(0, 10) ?? null,
                rejectionReason: r.rejectionReason,
            }));
        },
    };

    private readonly create: ActionTool<z.infer<typeof newRequest>, Payload> = {
        kind: "action",
        name: "create_work_request",
        description: "Prepares a maintenance request (something broken, leaking, not working). It is NOT sent yet: the resident sees a card and confirms it. Collect what is wrong and where first.",
        module: "maintenance",
        permission: "work-requests.create",
        input: newRequest,
        prepare: async (ctx, input) => {
            const chosen = chooseHome(ctx.homes, input.unit);
            if ("problem" in chosen) return chosen;
            const where = await this.place(ctx, chosen.home, input.common_area);
            if ("problem" in where) return where;
            return {
                payload: { title: input.title, description: input.description, place: where.place, residentId: chosen.home.residentId },
                details: [
                    { label: "title", value: input.title },
                    { label: "description", value: input.description },
                    { label: "place", value: where.text },
                ],
            };
        },
        execute: async (ctx, p) => {
            // Still theirs? The context is fresh: somebody who moved out in between has no homes
            const home = ctx.homes.find((h) => h.residentId === p.residentId);
            if (!home || home.buildingId !== p.place.buildingId) throw new Error("The resident doesn't live there any more");
            return withCodeRetry(() =>
                this.prisma.$transaction((tx) =>
                    this.requests.createForResident(tx, {
                        ...p.place,
                        companyId: ctx.companyId,
                        title: p.title,
                        description: p.description,
                        resident: { id: home.residentId, name: home.name, userId: home.userId },
                        requesterName: home.name,
                        source: ctx.channel === "WHATSAPP" ? "WHATSAPP" : "ASSISTANT",
                        photo: ctx.photo,
                    }),
                ),
            );
        },
    };

    // Their unit, or one common area of the same building found by number or kind ("lobby")
    private async place(ctx: ToolContext, home: ToolContext["homes"][number], area: string | undefined): Promise<{ place: LinkPlace; text: string } | { problem: string }> {
        if (!area) return { place: { buildingId: home.buildingId, levelId: home.levelId, unitId: home.unitId }, text: `${home.unitNumber}, ${home.buildingName}` };
        const areas = await this.prisma.unit.findMany({ where: { companyId: ctx.companyId, buildingId: home.buildingId, category: "AREA" }, orderBy: { number: "asc" }, select: { id: true, number: true, type: true, levelId: true, level: { select: { name: true } } } });
        const wanted = area.toLowerCase().replace(/[-_]/g, " ");
        const name = (a: (typeof areas)[number]) => a.type.replace(/[-_]/g, " ");
        const found = areas.filter((a) => a.number.toLowerCase() === area.toLowerCase());
        const matches = found.length ? found : areas.filter((a) => name(a).toLowerCase().includes(wanted) || wanted.includes(name(a).toLowerCase()));
        const list = (rows: typeof areas) => rows.slice(0, 15).map((a) => `${name(a)} ${a.number} (${a.level.name})`).join("; ");
        if (matches.length === 0) return { problem: areas.length ? `No common area fits "${area}". Ask which one: ${list(areas)}` : "This building has no common areas in the system — use the resident's unit and name the place in the description" };
        if (matches.length > 1) return { problem: `Several places fit. Ask which one: ${list(matches)}` };
        const [a] = matches;
        return { place: { buildingId: home.buildingId, levelId: a.levelId, unitId: a.id }, text: `${name(a)} ${a.number}, ${home.buildingName}` };
    }
}
