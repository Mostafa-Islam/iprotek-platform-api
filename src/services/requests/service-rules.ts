/**
 * File: src/services/requests/service-rules.ts
 * Purpose: THE rules of ordering a service (Step 43, #25), pure and unit-tested (service-rules.spec.ts). Hours, notice, days ahead and
 *          the grid are the shared slot rules (common/slots/slot-rules.ts); here is what is special to services:
 *          - one request = one slot: it starts N × the service's length after the opening time and lasts exactly that long
 *          - a slot has "capacity" places, whoever orders (the service locks the row, then asks slotFull)
 *          - who may order (resident types), the overdue-rent block (setting), the car plate + parking spot of a car wash
 */
import {
    bookingWindow,
    clockOf,
    DAY_MINUTES,
    dayCells,
    hoursProblem,
    minutesOf,
    openWindow,
    overlaps,
    timingProblems,
    TYPE_TEXT,
    type Cell,
    type LocalWindow,
    type OpeningHours,
    type Window,
} from "../../common/slots/slot-rules.js";

// The service's rules as the checks need them (a Service row fits)
export type ServiceRules = {
    name: string;
    status: string;
    category: string;
    durationMinutes: number;
    openingHours: unknown; // Json column: OpeningHours
    capacity: number;
    minNoticeHours: number;
    maxAdvanceDays: number;
    allowedTypes: readonly string[];
};

// Date + "09:00" → the window of one visit, or the first format problem (400)
export function visitWindow(service: Pick<ServiceRules, "durationMinutes">, input: { date: string; start: string }, timeZone: string): LocalWindow | { error: string } {
    const start = minutesOf(input.start);
    if (start === null) return { error: "Use the time format HH:MM" };
    const end = start + service.durationMinutes;
    if (end > DAY_MINUTES) return { error: "The visit must end the same day" };
    return bookingWindow({ date: input.date, start: input.start, end: clockOf(end) }, timeZone);
}

export type OrderContext = {
    service: ServiceRules;
    window: LocalWindow;
    residentType: string;
    arrearsReason: string | null; // set = the setting blocks units with overdue rent and this unit has some
    carPlate?: string | null;
    parkingSpot?: string | null;
    now: Date;
    today: string;
};

// The first reason why this order can't be taken (400), or null. The slot's places are checked later, under the lock
export function orderProblem(ctx: OrderContext): string | null {
    const { service: s, window: w } = ctx;
    if (s.status !== "ACTIVE") return `${s.name} can't be ordered now`;
    if (!s.allowedTypes.includes(ctx.residentType)) return `${s.name} can't be ordered by ${TYPE_TEXT[ctx.residentType] ?? "this resident type"}`;
    if (ctx.arrearsReason) return `Services can't be ordered for this unit: ${ctx.arrearsReason}`;
    if (s.category === "CAR_WASH" && !ctx.carPlate) return "Type the car plate";
    if (s.category === "CAR_WASH" && !ctx.parkingSpot) return "Type the parking spot";
    const hours = s.openingHours as OpeningHours;
    const closed = hoursProblem(s.name, hours, w);
    if (closed) return closed.message;
    const open = openWindow(hours, w.date)!.open;
    if ((w.startMin - open) % s.durationMinutes !== 0) return `Choose one of the times on the list — visits start every ${s.durationMinutes} minutes from ${clockOf(open)}`;
    return timingProblems(s.name, s, w, ctx.now, ctx.today)[0]?.message ?? null;
}

// taken = the requests that use this slot (not rejected / cancelled)
export const slotFull = (capacity: number, window: Window, taken: Window[]) => taken.filter((t) => overlaps(window, t)).length >= capacity;

// The slots of one day; a slot inside the notice time shows as past (it can't be ordered any more)
export function serviceCells(s: Pick<ServiceRules, "durationMinutes" | "openingHours" | "capacity" | "minNoticeHours">, date: string, clock: { tz: string; now: Date }, taken: Window[]): Cell[] {
    const rules = { capacity: s.capacity, mode: "SLOTS" as const, slotMinutes: s.durationMinutes, openingHours: s.openingHours as OpeningHours };
    const earliest = new Date(clock.now.getTime() + s.minNoticeHours * 3_600_000);
    return dayCells(rules, date, clock.tz, taken.map((t) => ({ ...t, pax: 1 })), [], earliest);
}
