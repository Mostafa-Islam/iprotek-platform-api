/**
 * File: src/services/links/service-tools.service.ts
 * Purpose: What Resident Services offers to the chats of residents (Step 44, core ResidentToolRegistry): the services of their building, the
 *          free times, their own requests, and a new order (prepared first, ordered after they confirmed). Everything goes through
 *          ServiceRequestsService with the resident's OWN login: the same rules as the "Order a service" page.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { z } from "zod";
import { ResidentToolRegistry, type ActionTool, type ReadTool, type ToolContext } from "../../resident-tools/resident-tools.js";
import { ServiceRequestsService } from "../requests/service-requests.service.js";

const named = { service: z.string().trim().min(1).max(100).describe("Name of the service, as in the services tool") };
const dayOf = { date: z.iso.date().describe("YYYY-MM-DD") };
const order = z.object({
    ...named,
    ...dayOf,
    start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM").describe("Start of a free time, HH:MM"),
    notes: z.string().trim().max(500).optional(),
    car_plate: z.string().trim().max(20).optional().describe("Only for a car wash"),
    parking_spot: z.string().trim().max(50).optional().describe("Only for a car wash"),
});
type Payload = { serviceId: string; date: string; start: string; notes: string | null; carPlate: string | null; parkingSpot: string | null };

@Injectable()
export class ServiceToolsService implements OnModuleInit {
    constructor(
        private readonly requests: ServiceRequestsService,
        private readonly registry: ResidentToolRegistry, // core
    ) { }

    onModuleInit() {
        this.registry.register(this.list, this.free, this.mine, this.order);
    }

    private readonly list: ReadTool = {
        kind: "read",
        name: "services",
        description: "Services the resident can order (cleaning, car wash…): price in QAR, length, notice, whether the office must approve",
        module: "services",
        permission: "my-services.view",
        needsLogin: true,
        input: z.object({}),
        run: async (ctx) => (await this.requests.myCatalogue(ctx.companyCode, ctx.userId!)).services.map((s) => ({ name: s.name, category: s.category, description: s.description, priceQar: s.price ?? "free", minutes: s.durationMinutes, noticeHours: s.minNoticeHours, daysAhead: s.maxAdvanceDays, needsApproval: s.requiresApproval, youMayOrder: s.canOrder })),
    };

    private readonly free: ReadTool<{ service: string; date: string }> = {
        kind: "read",
        name: "service_free_times",
        description: "Free times of one service on one day. Use it before order_service",
        module: "services",
        permission: "my-services.view",
        needsLogin: true,
        input: z.object({ ...named, ...dayOf }),
        run: async (ctx, input) => {
            const s = await this.find(ctx, input.service);
            if ("problem" in s) return s;
            const slots = await this.requests.mySlots(ctx.companyCode, ctx.userId!, s.id, { from: input.date, days: 1 });
            return { service: s.name, date: input.date, freeTimes: slots.days.flatMap((d) => d.cells.filter((c) => c.state === "free").map((c) => c.start)) };
        },
    };

    private readonly mine: ReadTool = {
        kind: "read",
        name: "my_service_requests",
        description: "The resident's own service orders with their status and who comes",
        module: "services",
        permission: "my-services.view",
        needsLogin: true,
        input: z.object({}),
        run: async (ctx) => (await this.requests.mine(ctx.companyCode, ctx.userId!)).requests.slice(0, 15).map((r) => ({ code: r.code, service: r.serviceName, startsAt: local(r.startsAt, ctx.timeZone), status: r.status, doneBy: r.assigneeName, reason: r.reason })),
    };

    private readonly order: ActionTool<z.infer<typeof order>, Payload> = {
        kind: "action",
        name: "order_service",
        description: "Prepares a service order. It is NOT ordered yet: the resident sees a card and confirms it. Check the free times first.",
        module: "services",
        permission: "my-services.create",
        needsLogin: true,
        input: order,
        prepare: async (ctx, input) => {
            const s = await this.find(ctx, input.service);
            if ("problem" in s) return { problem: s.problem };
            if (!s.canOrder) return { problem: `${s.name} can't be ordered by this resident type` };
            const wash = s.category === "CAR_WASH";
            if (wash && (!input.car_plate || !input.parking_spot)) return { problem: "Ask for the car plate and the parking spot first" };
            return {
                payload: { serviceId: s.id, date: input.date, start: input.start, notes: input.notes || null, carPlate: wash ? input.car_plate! : null, parkingSpot: wash ? input.parking_spot! : null },
                details: [
                    { label: "service", value: s.name },
                    { label: "date", value: input.date },
                    { label: "time", value: input.start },
                    { label: "price", value: s.price === null ? "0" : `QAR ${s.price.toFixed(2)}` },
                    ...(wash ? [{ label: "plate" as const, value: input.car_plate! }, { label: "parking" as const, value: input.parking_spot! }] : []),
                    ...(input.notes ? [{ label: "note" as const, value: input.notes }] : []),
                ],
            };
        },
        // Every rule is checked here, under the service's lock
        execute: async (ctx, p) => {
            const r = await this.requests.orderMine(ctx.companyCode, ctx.userId!, p);
            return { id: r.id, code: r.code };
        },
    };

    private async find(ctx: ToolContext, name: string) {
        const { services } = await this.requests.myCatalogue(ctx.companyCode, ctx.userId!);
        const wanted = name.toLowerCase();
        const matches = services.filter((s) => s.name.toLowerCase() === wanted || s.nameAr === name);
        const loose = matches.length ? matches : services.filter((s) => s.name.toLowerCase().includes(wanted) || wanted.includes(s.name.toLowerCase()));
        return loose.length === 1 ? loose[0] : { problem: `Services of this building: ${services.map((s) => s.name).join(", ") || "none"}` };
    }
}

// "2026-12-20 18:00" in the company time zone
const local = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d).replace(",", "");
