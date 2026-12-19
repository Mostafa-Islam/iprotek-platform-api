/**
 * File: src/facilities/bookings/bookings.service.spec.ts
 * Purpose: Unit tests of BookingsService with a fake Prisma (Step 37):
 *          - THE concurrency guard: the facility row is locked (SELECT … FOR UPDATE) BEFORE the open bookings are read,
 *            and the insert happens in the same transaction; a full time → 409, nothing saved
 *          - closures and limits are checked under the lock (400); the office override skips only the overridable rules
 *            (limits / notice / advance) and the SAME audit row says "override"; it needs facilities.approve (403)
 *          - approval: a resident's booking of a facility that needs approval → REQUESTED; the office's → CONFIRMED
 *          - residents: only their building's facilities (404), not a resident → 403 / empty; cancel before the cut-off
 *          - office status changes: reject = REJECT audit row; completed only from the start; booking scope "own"
 *          Run: npm test
 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { AuditService } from "../../audit/audit.service.js";
import type { Actor, DataScope, DataScopeService } from "../../auth/data-scope.js";
import type { UnitRestrictionsService } from "../../locations/restrictions/unit-restrictions.service.js";
import type { NotificationService } from "../../notifications/notification.service.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import type { FacilitiesService } from "../facilities/facilities.service.js";
import { facilityClock } from "../facility-scope.js";
import { localDay } from "./booking-rules.js";
import { BookingsService } from "./bookings.service.js";

const TZ = "Asia/Qatar";
const HOUR = 3_600_000;
const ALL_DAY = { open: "00:00", close: "24:00" };

// A future date in Doha ("YYYY-MM-DD")
const inDays = (n: number) => localDay(new Date(Date.now() + n * 24 * HOUR), TZ);

// The facility as the service reads it (open all day, so the tests don't depend on the clock)
const facility = (over: Record<string, unknown> = {}) => ({
    id: "f1",
    companyId: "c1",
    code: "FAC-0001",
    name: "BBQ Area",
    status: "ACTIVE",
    buildingId: "b1",
    unitId: "area-1",
    requiresApproval: false,
    fee: null,
    deposit: null,
    capacity: 1,
    maxGuests: 10,
    mode: "SLOTS",
    slotMinutes: 60,
    minMinutes: 60,
    maxMinutes: 180,
    openingHours: [ALL_DAY, ALL_DAY, ALL_DAY, ALL_DAY, ALL_DAY, ALL_DAY, ALL_DAY],
    minNoticeHours: 0,
    maxAdvanceDays: 30,
    cancelCutoffHours: 24,
    maxPerDay: 1,
    maxPerWeek: null,
    allowedTypes: ["owner", "master_tenant", "member", "tenant_member"],
    building: { id: "b1", code: "PRL", name: "Pearl Tower" },
    ...over,
});

// The resident login with an open stay in b1 / U-0301
// (one row for both reads: the resident's own login and the office's "book for" lookup)
const residentRow = {
    id: "r1",
    name: "Fatima",
    status: "ACTIVE",
    companyId: "c1",
    stays: [{ id: "stay-1", type: "owner", buildingId: "b1", unit: { id: "u1", number: "U-0301" }, building: { id: "b1", name: "Pearl Tower" } }],
};

// Fake Prisma: only the calls the service makes; every call is written in `calls` (order checks);
// $transaction runs the callback on the same fake
function fakePrisma() {
    const calls: string[] = [];
    const track = <T>(name: string, value: T) => vi.fn(async (..._args: unknown[]): Promise<unknown> => (calls.push(name), value));
    const prisma = {
        calls,
        resident: { findFirst: track("resident.findFirst", residentRow) },
        facility: { findFirst: track("facility.findFirst", facility()) },
        facilityBooking: {
            findMany: track("bookings.findMany", []),
            findFirst: track("bookings.findFirst", null),
            count: track("bookings.count", 0),
            create: track("bookings.create", { id: "bk-new", code: "BKG-000001" }),
            updateMany: track("bookings.updateMany", { count: 1 }),
        },
        facilityClosure: { findMany: track("closures.findMany", []) },
        facilityBookingEvent: { create: track("event.create", null) },
        $queryRaw: vi.fn(async (strings: TemplateStringsArray, ..._values: unknown[]) => {
            const sql = strings.join("?");
            calls.push(sql.includes("FOR UPDATE") ? "LOCK" : "sql");
            return sql.includes("max(") ? [{ n: null }] : [];
        }),
        $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => (calls.push("tx"), cb(prisma))),
    };
    return prisma;
}

function setup(scope: DataScope = { kind: "all" }, permissions = ["*"]) {
    const prisma = fakePrisma();
    const audit = { log: vi.fn(async (_db: unknown, _entry: unknown) => undefined) };
    const actor: Actor = { userId: "u-office", name: "Office", staffId: null, permissions, scope };
    const settings = { getSetting: vi.fn(async () => ({ timezone: TZ, weekStart: "Sunday" })) } as unknown as SettingsService;
    const facilities = {
        findVisible: vi.fn(async () => facility()),
        clock: vi.fn(() => facilityClock(settings, "TNT-0001")),
    };
    const restrictions = { reasonFor: vi.fn(async (): Promise<string | null> => null) }; // core: not blocked
    const service = new BookingsService(
        prisma as unknown as PrismaService,
        facilities as unknown as FacilitiesService,
        { actor: vi.fn(async () => actor) } as unknown as DataScopeService,
        audit as unknown as AuditService,
        restrictions as unknown as UnitRestrictionsService,
        { notify: vi.fn(async () => undefined) } as unknown as NotificationService,
    );
    return { service, prisma, audit, facilities, restrictions };
}

const myBooking = (over: Record<string, unknown> = {}) => ({ facilityId: "f1", date: inDays(3), start: "18:00", end: "19:00", guests: 0, notes: null, ...over });
const officeBooking = (over: Record<string, unknown> = {}) => ({ ...myBooking(), residentId: "r1", officeNotes: null, overrideReason: null, ...over });
const json = (v: unknown) => JSON.stringify(v);

describe("no double booking (the concurrency guard)", () => {
    it("locks the facility row before reading the open bookings, and saves in the same transaction", async () => {
        const { service, prisma } = setup();
        const result = await service.bookMine("TNT-0001", "u-res", myBooking());
        expect(result).toEqual({ ok: true, id: "bk-new", code: "BKG-000001", status: "CONFIRMED" });
        const c = prisma.calls;
        expect(c.indexOf("tx")).toBeLessThan(c.indexOf("LOCK"));
        expect(c.indexOf("LOCK")).toBeLessThan(c.indexOf("bookings.findMany"));
        expect(c.indexOf("bookings.findMany")).toBeLessThan(c.indexOf("bookings.create"));
        // The lock names the facility (a parameter, not text in the SQL)
        const lock = prisma.$queryRaw.mock.calls.find(([s]) => s.join("?").includes("FOR UPDATE"))!;
        expect(lock[1]).toBe("f1");
    });

    it("refuses a time another open booking holds → 409, nothing saved", async () => {
        const { service, prisma } = setup();
        const date = inDays(3);
        const taken = { startsAt: new Date(`${date}T15:30:00+03:00`), endsAt: new Date(`${date}T18:30:00+03:00`), pax: 1 };
        prisma.facilityBooking.findMany.mockResolvedValueOnce([taken]);
        await expect(service.bookMine("TNT-0001", "u-res", myBooking({ date }))).rejects.toThrow(ConflictException);
        expect(prisma.facilityBooking.create).not.toHaveBeenCalled();
        // Only open bookings of this facility overlapping the window are read
        expect(json(prisma.facilityBooking.findMany.mock.calls[0][0])).toContain('"status":{"in":["REQUESTED","CONFIRMED"]}');
    });

    it("counts places on a shared facility (1 + guests)", async () => {
        const { service, prisma } = setup();
        prisma.facility.findFirst.mockResolvedValueOnce(facility({ capacity: 10 }));
        const date = inDays(3);
        prisma.facilityBooking.findMany.mockResolvedValueOnce([{ startsAt: new Date(`${date}T18:00:00+03:00`), endsAt: new Date(`${date}T19:00:00+03:00`), pax: 8 }]);
        await expect(service.bookMine("TNT-0001", "u-res", myBooking({ date, guests: 2 }))).rejects.toThrow("Only 2 place(s) left at this time (you asked for 3)");
    });
});

describe("closures, limits and the office override", () => {
    it("refuses a booking inside a closure (400)", async () => {
        const { service, prisma } = setup();
        const date = inDays(3);
        prisma.facilityClosure.findMany.mockResolvedValueOnce([{ startsAt: new Date(`${date}T00:00:00+03:00`), endsAt: new Date(`${date}T23:00:00+03:00`), reason: "Private event" }]);
        await expect(service.bookMine("TNT-0001", "u-res", myBooking({ date }))).rejects.toThrow(/Private event/);
        expect(prisma.facilityBooking.create).not.toHaveBeenCalled();
    });

    it("refuses a second booking of the unit that day (limit) — the office may override it with a reason", async () => {
        const res = setup();
        res.prisma.facilityBooking.count.mockResolvedValueOnce(1); // day count
        await expect(res.service.bookMine("TNT-0001", "u-res", myBooking())).rejects.toThrow("Your unit already has 1 booking(s) that day (limit 1)");

        const off = setup();
        off.prisma.facilityBooking.count.mockResolvedValueOnce(1);
        const result = await off.service.createForResident("TNT-0001", "u-office", officeBooking({ overrideReason: "Board member event, agreed by FM" }));
        expect(result.status).toBe("CONFIRMED");
        expect(off.prisma.facilityBooking.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ rulesOverridden: true, source: "OFFICE" }) }));
        const entry = off.audit.log.mock.calls[0][1] as { summary: string; changes: Record<string, unknown> };
        expect(entry.summary).toContain("override: Board member event, agreed by FM");
        expect(entry.changes).toHaveProperty("override");
    });

    it("never overrides capacity, and needs facilities.approve to override at all", async () => {
        const { service, prisma } = setup();
        const date = inDays(3);
        prisma.facilityBooking.findMany.mockResolvedValueOnce([{ startsAt: new Date(`${date}T18:00:00+03:00`), endsAt: new Date(`${date}T19:00:00+03:00`), pax: 1 }]);
        await expect(service.createForResident("TNT-0001", "u-office", officeBooking({ date, overrideReason: "VIP request from management" }))).rejects.toThrow(ConflictException);

        const clerk = setup({ kind: "all" }, ["facilities.view", "facilities.create"]);
        await expect(clerk.service.createForResident("TNT-0001", "u-office", officeBooking({ overrideReason: "Please let this one through" }))).rejects.toThrow(ForbiddenException);
    });

    it("refuses a blocked unit even for the office", async () => {
        const { service, restrictions } = setup();
        restrictions.reasonFor.mockResolvedValueOnce("Service charges unpaid");
        await expect(service.createForResident("TNT-0001", "u-office", officeBooking({ overrideReason: "Management approved it" }))).rejects.toThrow("Bookings are blocked for this unit: Service charges unpaid");
    });
});

describe("approval", () => {
    it("a resident's booking of a facility that needs approval waits (REQUESTED); the office's is CONFIRMED", async () => {
        const res = setup();
        res.prisma.facility.findFirst.mockResolvedValueOnce(facility({ requiresApproval: true }));
        expect((await res.service.bookMine("TNT-0001", "u-res", myBooking())).status).toBe("REQUESTED");
        expect(res.audit.log.mock.calls[0][1]).toEqual(expect.objectContaining({ action: "CREATE", entityType: "facility-booking", places: [{ buildingId: "b1", unitId: "area-1" }] }));

        const off = setup();
        off.facilities.findVisible.mockResolvedValueOnce(facility({ requiresApproval: true }));
        expect((await off.service.createForResident("TNT-0001", "u-office", officeBooking())).status).toBe("CONFIRMED");
    });
});

describe("residents", () => {
    it("only see facilities of their own building (another building → 404)", async () => {
        const { service, prisma } = setup();
        prisma.facility.findFirst.mockResolvedValueOnce(null);
        await expect(service.bookMine("TNT-0001", "u-res", myBooking())).rejects.toThrow(NotFoundException);
        expect(prisma.facility.findFirst).toHaveBeenCalledWith({ where: { id: "f1", companyId: "c1", buildingId: "b1" } });
    });

    it("a login that isn't a current resident: 403 for writes, an empty list for reads", async () => {
        const { service, prisma } = setup();
        prisma.resident.findFirst.mockResolvedValue(null);
        await expect(service.bookMine("TNT-0001", "u-auditor", myBooking())).rejects.toThrow(ForbiddenException);
        expect(await service.mine("TNT-0001", "u-auditor")).toEqual(expect.objectContaining({ resident: false, bookings: [] }));
    });

    it("cancel only their unit's booking, before the cut-off (409 after)", async () => {
        const { service, prisma } = setup();
        const soon = { id: "bk1", companyId: "c1", code: "BKG-000007", status: "CONFIRMED", startsAt: new Date(Date.now() + 5 * HOUR), endsAt: new Date(Date.now() + 6 * HOUR), updatedAt: new Date(), unitId: "u1", residentName: "Fatima", closureFlag: false, facility: { id: "f1", code: "FAC-0001", name: "BBQ Area", buildingId: "b1", unitId: "area-1", cancelCutoffHours: 24 } };
        prisma.facilityBooking.findFirst.mockResolvedValueOnce(soon);
        await expect(service.cancelMine("TNT-0001", "u-res", "bk1")).rejects.toThrow(/up to 24 hour\(s\) before the start/);
        expect(json(prisma.facilityBooking.findFirst.mock.calls[0][0])).toContain('"unitId":"u1"'); // my unit only

        prisma.facilityBooking.findFirst.mockResolvedValueOnce({ ...soon, startsAt: new Date(Date.now() + 48 * HOUR), endsAt: new Date(Date.now() + 49 * HOUR) });
        await expect(service.cancelMine("TNT-0001", "u-res", "bk1")).resolves.toEqual({ ok: true });
        expect(prisma.facilityBooking.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED" }) }));
    });
});

describe("office status changes", () => {
    const current = (over: Record<string, unknown> = {}) => ({
        id: "bk1",
        companyId: "c1",
        code: "BKG-000003",
        status: "REQUESTED",
        startsAt: new Date(Date.now() + 48 * HOUR),
        endsAt: new Date(Date.now() + 49 * HOUR),
        updatedAt: new Date("2026-12-01T00:00:00Z"),
        unitId: "u1",
        residentName: "Fatima",
        closureFlag: false,
        facility: { id: "f1", code: "FAC-0001", name: "Function Hall", buildingId: "b1", unitId: "area-1", cancelCutoffHours: 24 },
        ...over,
    });

    it("reject writes a REJECT audit row; approve re-checks closures under the lock", async () => {
        const { service, prisma, audit } = setup();
        prisma.facilityBooking.findFirst.mockResolvedValueOnce(current());
        await service.reject("TNT-0001", "u-office", "bk1", { reason: "Hall booked for maintenance" });
        expect(audit.log.mock.calls[0][1]).toEqual(expect.objectContaining({ action: "REJECT", entityCode: "BKG-000003" }));

        prisma.facilityBooking.findFirst.mockResolvedValueOnce(current());
        prisma.facilityClosure.findMany.mockResolvedValueOnce([{ startsAt: new Date(Date.now()), endsAt: new Date(Date.now() + 72 * HOUR), reason: "Renovation" }]);
        await expect(service.approve("TNT-0001", "u-office", "bk1", { note: null })).rejects.toThrow(/Renovation — cancel the booking instead/);
        // The lock comes before the closures are read (call order across the two fakes)
        const lockedAt = prisma.$queryRaw.mock.invocationCallOrder.at(-1)!;
        expect(lockedAt).toBeLessThan(prisma.facilityClosure.findMany.mock.invocationCallOrder.at(-1)!);
    });

    it("completed / no-show only from the start time; a changed booking → 409", async () => {
        const { service, prisma } = setup();
        prisma.facilityBooking.findFirst.mockResolvedValueOnce(current({ status: "CONFIRMED" }));
        await expect(service.complete("TNT-0001", "u-office", "bk1", { note: null })).rejects.toThrow(BadRequestException);

        prisma.facilityBooking.findFirst.mockResolvedValueOnce(current({ status: "CONFIRMED", startsAt: new Date(Date.now() - HOUR) }));
        prisma.facilityBooking.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(service.noShow("TNT-0001", "u-office", "bk1", { note: null })).rejects.toThrow("This booking was changed meanwhile — reload the page");
    });

    it("uses the booking scope: own = bookings I made", async () => {
        const { service, prisma } = setup({ kind: "own", userId: "u-office", staffId: null });
        await expect(service.cancel("TNT-0001", "u-office", "bk1", { reason: "Not needed" })).rejects.toThrow(NotFoundException);
        expect(json(prisma.facilityBooking.findFirst.mock.calls[0][0])).toContain('"bookedById":"u-office"');
    });
});
