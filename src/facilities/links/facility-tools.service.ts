/**
 * File: src/facilities/links/facility-tools.service.ts
 * Purpose: What Facility Booking offers to the chats of residents (Step 44, core ResidentToolRegistry): the facilities of their building with
 *          opening hours and rules, the free times of a day, their bookings, and a new booking (prepared first, booked after they confirmed).
 *          Everything goes through BookingsService with the resident's OWN login: the same rules as the "Book a facility" page.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { z } from "zod";
import { WEEKDAY_NAMES, type OpeningHours } from "../../common/slots/slot-rules.js";
import { ResidentToolRegistry, type ActionTool, type ReadTool, type ToolContext } from "../../resident-tools/resident-tools.js";
import { BookingsService } from "../bookings/bookings.service.js";

const time = z.string().regex(/^([01]\d|2[0-4]):[0-5]\d$/, "HH:MM");
const named = { facility: z.string().trim().min(1).max(100).describe("Name of the facility, as in the facilities tool") };
const dayOf = { date: z.iso.date().describe("YYYY-MM-DD") };
const booking = z.object({ ...named, ...dayOf, start: time.describe("Start, HH:MM"), end: time.describe("End, HH:MM"), guests: z.int().min(0).max(50).default(0) });
type Payload = { facilityId: string; date: string; start: string; end: string; guests: number };

const hoursText = (hours: OpeningHours) => Object.fromEntries(WEEKDAY_NAMES.map((d, i) => [d, hours[i] ? `${hours[i].open}–${hours[i].close}` : "closed"]));

@Injectable()
export class FacilityToolsService implements OnModuleInit {
    constructor(
        private readonly bookings: BookingsService,
        private readonly registry: ResidentToolRegistry, // core
    ) { }

    onModuleInit() {
        this.registry.register(this.list, this.free, this.mine, this.book);
    }

    private readonly list: ReadTool = {
        kind: "read",
        name: "facilities",
        description: "Shared facilities of the resident's building (gym, pool, hall…): opening hours per weekday, rules, fee, how to book",
        module: "facilities",
        permission: "bookings.view",
        needsLogin: true,
        input: z.object({}),
        run: async (ctx) =>
            (await this.bookings.myFacilities(ctx.companyCode, ctx.userId!)).facilities.map((f) => ({
                name: f.name,
                openingHours: hoursText(f.openingHours as OpeningHours),
                rules: f.rulesText,
                bookAs: f.mode === "SLOTS" ? `slots of ${f.slotMinutes} minutes from the opening time` : `${f.minMinutes}–${f.maxMinutes} minutes, in steps of 15`,
                longestMinutes: f.maxMinutes,
                noticeHours: f.minNoticeHours,
                daysAhead: f.maxAdvanceDays,
                maxGuests: f.maxGuests,
                needsApproval: f.requiresApproval,
                feeQar: f.fee,
                youMayBook: f.canBook,
            })),
    };

    private readonly free: ReadTool<{ facility: string; date: string }> = {
        kind: "read",
        name: "facility_free_times",
        description: "Free times of one facility on one day. Use it before book_facility",
        module: "facilities",
        permission: "bookings.view",
        needsLogin: true,
        input: z.object({ ...named, ...dayOf }),
        run: async (ctx, { facility, date }) => {
            const f = await this.find(ctx, facility);
            if ("problem" in f) return f;
            const grid = await this.bookings.myAvailability(ctx.companyCode, ctx.userId!, f.id, { from: date, days: 1 });
            return { facility: f.name, date, freeTimes: grid.days.flatMap((d) => d.cells.filter((c) => c.state === "free").map((c) => `${c.start}–${c.end}`)) };
        },
    };

    private readonly mine: ReadTool = {
        kind: "read",
        name: "my_facility_bookings",
        description: "The resident's own facility bookings (coming and recent) with their status",
        module: "facilities",
        permission: "bookings.view",
        needsLogin: true,
        input: z.object({}),
        run: async (ctx) => {
            const { bookings, blockedReason } = await this.bookings.mine(ctx.companyCode, ctx.userId!);
            return { blockedReason, bookings: bookings.slice(0, 15).map((b) => ({ code: b.code, facility: b.facilityName, startsAt: local(b.startsAt, ctx.timeZone), endsAt: local(b.endsAt, ctx.timeZone), status: b.status, guests: b.guests })) };
        },
    };

    private readonly book: ActionTool<z.infer<typeof booking>, Payload> = {
        kind: "action",
        name: "book_facility",
        description: "Prepares a facility booking. It is NOT booked yet: the resident sees a card and confirms it. Check the free times first.",
        module: "facilities",
        permission: "bookings.create",
        needsLogin: true,
        input: booking,
        prepare: async (ctx, input) => {
            const f = await this.find(ctx, input.facility);
            if ("problem" in f) return { problem: f.problem };
            if (!f.canBook) return { problem: `${f.name} can't be booked by this resident type` };
            return {
                payload: { facilityId: f.id, date: input.date, start: input.start, end: input.end, guests: input.guests },
                details: [
                    { label: "facility", value: f.name },
                    { label: "date", value: input.date },
                    { label: "time", value: `${input.start}–${input.end}` },
                    ...(input.guests ? [{ label: "guests" as const, value: String(input.guests) }] : []),
                    ...(f.fee ? [{ label: "price" as const, value: `QAR ${f.fee.toFixed(2)}` }] : []),
                ],
            };
        },
        // Every booking rule is checked here, under the facility's lock
        execute: async (ctx, p) => {
            const b = await this.bookings.bookMine(ctx.companyCode, ctx.userId!, p);
            return { id: b.id, code: b.code };
        },
    };

    // By name, only among the facilities of the resident's own building
    private async find(ctx: ToolContext, name: string) {
        const { facilities } = await this.bookings.myFacilities(ctx.companyCode, ctx.userId!);
        const wanted = name.toLowerCase();
        const matches = facilities.filter((f) => f.name.toLowerCase() === wanted || f.nameAr === name);
        const loose = matches.length ? matches : facilities.filter((f) => f.name.toLowerCase().includes(wanted) || wanted.includes(f.name.toLowerCase()));
        return loose.length === 1 ? loose[0] : { problem: `Facilities of this building: ${facilities.map((f) => f.name).join(", ") || "none"}` };
    }
}

// "2026-12-20 18:00" in the company time zone
const local = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d).replace(",", "");
