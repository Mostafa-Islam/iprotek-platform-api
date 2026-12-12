/**
 * File: src/maintenance/appointments/appointments.service.spec.ts
 * Purpose: Unit tests of AppointmentsService with a fake Prisma (Step 35):
 *          - PPM hook: a TO_BOOK visit with the picked contact; empty unit / common area → none (note only)
 *          - NO_ACCESS: IN_PROGRESS work order → ON_HOLD with the reason; OPEN → stays OPEN (timeline note);
 *            always a new TO_BOOK visit; ONE audit row with the unit as place
 *          - clash with the same technician → 409 "Visit clash: …"; "Save anyway" → saved + written in the audit row
 *          - a time in the past → 400; the work-order scope is in every lookup (technician = own work orders)
 *          - resident: not a resident login → 403 / empty list; only visits of the CURRENT unit; "another time" → TO_BOOK
 *          - work order completed / cancelled → the open visit DONE (visit day reached) or CANCELLED
 *          Run: npm test
 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { AuditService } from "../../audit/audit.service.js";
import type { Actor, DataScope, DataScopeService } from "../../auth/data-scope.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import { localDay } from "./appointment-rules.js";
import { AppointmentsService } from "./appointments.service.js";

const TZ = "Asia/Qatar";
const HOUR = 3_600_000;

// Fake Prisma with only the calls the service makes; $transaction runs the callback on the same fake
function fakePrisma() {
    const fn = () => vi.fn(async (..._args: unknown[]): Promise<unknown> => null);
    const prisma = {
        appointment: { findFirst: fn(), findMany: fn(), create: vi.fn(async () => ({ id: "new-appt" })), updateMany: vi.fn(async () => ({ count: 1 })), update: fn(), count: vi.fn(async () => 0) },
        appointmentEvent: { create: fn() },
        workOrderActivity: { create: fn() },
        workOrder: { findFirst: fn(), update: fn() },
        residentStay: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
        resident: { findFirst: fn() },
        unit: { findUnique: fn() },
        $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma)),
    };
    return prisma;
}

function setup(scope: DataScope = { kind: "all" }, permissions = ["*"]) {
    const prisma = fakePrisma();
    const audit = { log: vi.fn(async () => undefined) };
    const actor: Actor = { userId: "u-office", name: "Office", staffId: scope.kind === "own" ? scope.staffId : null, permissions, scope };
    const service = new AppointmentsService(
        prisma as unknown as PrismaService,
        { actor: vi.fn(async () => actor) } as unknown as DataScopeService,
        { getSetting: vi.fn(async () => ({ timezone: TZ })) } as unknown as SettingsService,
        audit as unknown as AuditService,
    );
    return { service, prisma, audit };
}

// An appointment as CURRENT_SELECT reads it
const current = (over: Record<string, unknown> = {}, wo: Record<string, unknown> = {}) => ({
    id: "a1",
    companyId: "c1",
    status: "CONFIRMED",
    startsAt: new Date(Date.now() - HOUR),
    endsAt: new Date(Date.now() + HOUR),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    buildingId: "b1",
    unitId: "unit-1",
    contactResidentId: "r1",
    contactName: "Fatima",
    notes: null,
    unit: { number: "U-0301" },
    workOrder: { id: "w1", woNumber: "WO-000001", status: "IN_PROGRESS", assignees: [{ id: "s1", name: "Ahmed" }], ...wo },
    ...over,
});

const stay = (residentId: string, type: string, status = "ACTIVE") => ({ residentId, residentName: `Name ${residentId}`, type, movedInOn: new Date("2025-01-01"), resident: { status, phone: "+974 55123456" } });

// A future date in Doha (the form's "YYYY-MM-DD")
const inDays = (n: number) => localDay(new Date(Date.now() + n * 24 * HOUR), TZ);
const json = (v: unknown) => JSON.stringify(v);

describe("openForPlan (PPM generator hook)", () => {
    it("creates a TO_BOOK visit with the Master Tenant as contact", async () => {
        const { service, prisma } = setup();
        prisma.unit.findUnique.mockResolvedValueOnce({ number: "U-0301", category: "UNIT" });
        prisma.residentStay.findMany.mockResolvedValueOnce([stay("owner-1", "owner"), stay("tenant-1", "master_tenant")]);
        const result = await service.openForPlan(prisma as never, { companyId: "c1", workOrderId: "w1", buildingId: "b1", unitId: "unit-1" });
        expect(result).toEqual({ created: true, note: "Tenant appointment to book with Name tenant-1" });
        expect(prisma.appointment.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ workOrderId: "w1", unitId: "unit-1", contactResidentId: "tenant-1" }) }));
        expect(prisma.appointmentEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: "CREATED", actorType: "SYSTEM" }) });
    });

    it("makes no visit for an empty unit or a common area (note only)", async () => {
        const { service, prisma } = setup();
        prisma.unit.findUnique.mockResolvedValueOnce({ number: "U-0302", category: "UNIT" });
        prisma.residentStay.findMany.mockResolvedValueOnce([stay("gone", "master_tenant", "INACTIVE")]);
        expect(await service.openForPlan(prisma as never, { companyId: "c1", workOrderId: "w1", buildingId: "b1", unitId: "unit-2" })).toEqual({
            created: false,
            note: "No current resident in U-0302 — no tenant appointment needed",
        });
        prisma.unit.findUnique.mockResolvedValueOnce({ number: "A-G01", category: "AREA" });
        expect((await service.openForPlan(prisma as never, { companyId: "c1", workOrderId: "w1", buildingId: "b1", unitId: "area" })).created).toBe(false);
        expect(prisma.appointment.create).not.toHaveBeenCalled();
    });
});

describe("no access", () => {
    it("IN_PROGRESS work order → ON_HOLD with the reason, a new TO_BOOK visit, ONE audit row on the unit", async () => {
        const { service, prisma, audit } = setup();
        prisma.appointment.findFirst.mockResolvedValueOnce(current());
        prisma.residentStay.findMany.mockResolvedValueOnce([stay("r1", "master_tenant")]);
        await service.noAccess("TNT-0001", "u-office", "a1", { reason: "Nobody home" });

        expect(prisma.appointment.updateMany).toHaveBeenCalledWith({ where: { id: "a1", status: "CONFIRMED", updatedAt: expect.any(Date) }, data: expect.objectContaining({ status: "NO_ACCESS", outcomeNote: "Nobody home" }) });
        expect(prisma.appointment.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ workOrderId: "w1", contactResidentId: "r1" }) }));
        expect(prisma.workOrder.update).toHaveBeenCalledWith({ where: { id: "w1" }, data: { status: "ON_HOLD" } });
        expect(prisma.workOrderActivity.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: "STATUS_CHANGED", message: "In Progress → On Hold: No access — Nobody home" }) });
        expect(audit.log).toHaveBeenCalledTimes(1);
        expect(audit.log).toHaveBeenCalledWith(prisma, expect.objectContaining({
            action: "UPDATE",
            entityType: "work-order",
            places: [{ buildingId: "b1", unitId: "unit-1" }],
            changes: { appointment: { from: "CONFIRMED", to: "NO_ACCESS" }, status: { from: "IN_PROGRESS", to: "ON_HOLD" } },
        }));
    });

    it("OPEN work order stays OPEN: a timeline note only, no status change", async () => {
        const { service, prisma, audit } = setup();
        prisma.appointment.findFirst.mockResolvedValueOnce(current({}, { status: "OPEN" }));
        prisma.residentStay.findMany.mockResolvedValueOnce([stay("r1", "master_tenant")]);
        await service.noAccess("TNT-0001", "u-office", "a1", { reason: "Nobody home" });
        expect(prisma.workOrder.update).not.toHaveBeenCalled();
        expect(prisma.workOrderActivity.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: "UPDATED", message: "No access — Nobody home" }) });
        expect(audit.log).toHaveBeenCalledWith(prisma, expect.objectContaining({ changes: { appointment: { from: "CONFIRMED", to: "NO_ACCESS" } } }));
    });

    it("refuses a visit that is still in the future (400) and a TO_BOOK one (409)", async () => {
        const { service, prisma } = setup();
        prisma.appointment.findFirst.mockResolvedValueOnce(current({ startsAt: new Date(Date.now() + 72 * HOUR) }));
        await expect(service.noAccess("TNT-0001", "u-office", "a1", { reason: "x x x" })).rejects.toThrow(BadRequestException);
        prisma.appointment.findFirst.mockResolvedValueOnce(current({ status: "TO_BOOK", startsAt: null, endsAt: null }));
        await expect(service.noAccess("TNT-0001", "u-office", "a1", { reason: "x x x" })).rejects.toThrow(ConflictException);
    });
});

describe("schedule", () => {
    const body = (over = {}) => ({ date: inDays(3), start: "09:00", end: "11:00", confirmed: false, allowClash: false, ...over });
    const other = () => {
        const d = new Date(`${inDays(3)}T06:30:00Z`); // 09:30 Doha
        return { startsAt: d, endsAt: new Date(d.getTime() + HOUR), unit: { number: "U-0402" }, workOrder: { woNumber: "WO-000123", assignees: [{ id: "s1", name: "Ahmed" }] } };
    };

    it("warns about another visit of the same technician (409 Visit clash)", async () => {
        const { service, prisma } = setup();
        prisma.appointment.findFirst.mockResolvedValueOnce(current({ status: "TO_BOOK", startsAt: null, endsAt: null })).mockResolvedValueOnce(other());
        await expect(service.schedule("TNT-0001", "u-office", "a1", body())).rejects.toThrow(/^Visit clash: Ahmed already has a visit .* \(WO-000123, U-0402\) — save anyway\?$/);
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("'Save anyway' saves and writes the clash into the same audit row", async () => {
        const { service, prisma, audit } = setup();
        prisma.appointment.findFirst.mockResolvedValueOnce(current({ status: "TO_BOOK", startsAt: null, endsAt: null })).mockResolvedValueOnce(other());
        await service.schedule("TNT-0001", "u-office", "a1", body({ allowClash: true }));
        expect(audit.log).toHaveBeenCalledTimes(1);
        const entry = (audit.log.mock.calls[0] as unknown[])[1] as { summary: string; changes: Record<string, { to: unknown }> };
        expect(entry.summary).toContain("(saved despite a clash)");
        expect(String(entry.changes.clashWarning.to)).toMatch(/^Saved despite clash: Ahmed already has a visit/);
        expect(entry.changes.appointment).toEqual({ from: "TO_BOOK", to: "PROPOSED" });
    });

    it("a reschedule keeps the old window in a RESCHEDULED event and counts it", async () => {
        const { service, prisma } = setup();
        const old = current({ status: "CONFIRMED", startsAt: new Date(Date.now() + 24 * HOUR), endsAt: new Date(Date.now() + 26 * HOUR) });
        prisma.appointment.findFirst.mockResolvedValueOnce(old).mockResolvedValueOnce(null);
        await service.schedule("TNT-0001", "u-office", "a1", body());
        expect(prisma.appointment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "PROPOSED", rescheduleCount: { increment: 1 }, confirmedAt: null }) }));
        expect(prisma.appointmentEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: "RESCHEDULED", fromStartsAt: old.startsAt }) });
    });

    it("refuses a time in the past (400)", async () => {
        const { service, prisma } = setup();
        prisma.appointment.findFirst.mockResolvedValueOnce(current({ status: "TO_BOOK", startsAt: null, endsAt: null }));
        await expect(service.schedule("TNT-0001", "u-office", "a1", body({ date: inDays(-1) }))).rejects.toThrow("The visit can't start in the past");
    });

    it("looks the visit up inside the work-order scope (technician = own work orders) → 404 outside", async () => {
        const { service, prisma } = setup({ kind: "own", userId: "u-tech", staffId: "s-me" }, ["work-orders.view", "work-orders.edit"]);
        await expect(service.schedule("TNT-0001", "u-tech", "a1", body())).rejects.toThrow(NotFoundException);
        expect(json(prisma.appointment.findFirst.mock.calls[0])).toContain('"workOrder":{"is":{"assignees":{"some":{"id":"s-me"}}}}');
    });
});

describe("resident (My appointments)", () => {
    it("a login that isn't a resident gets an empty list, and 403 on writes", async () => {
        const { service, prisma } = setup();
        prisma.resident.findFirst.mockResolvedValue(null);
        expect(await service.mine("TNT-0001", "u-auditor")).toEqual({ resident: false, unitNumber: null, appointments: [] });
        await expect(service.residentConfirm("TNT-0001", "u-auditor", "a1")).rejects.toThrow(ForbiddenException);
    });

    it("only finds visits of the resident's CURRENT unit (open stay) → 404 for others", async () => {
        const { service, prisma } = setup();
        prisma.resident.findFirst.mockResolvedValue({ id: "r1", name: "Fatima", companyId: "c1", stays: [{ unitId: "unit-1" }] });
        await expect(service.residentConfirm("TNT-0001", "u-res", "a-other")).rejects.toThrow(NotFoundException);
        expect(prisma.appointment.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "a-other", companyId: "c1", unitId: "unit-1" } }));
        // Moved out (no open stay) → nothing at all
        prisma.resident.findFirst.mockResolvedValue({ id: "r1", name: "Fatima", companyId: "c1", stays: [] });
        await expect(service.requestChange("TNT-0001", "u-res", "a1", { note: "Next week please" })).rejects.toThrow(NotFoundException);
    });

    it("confirms a proposed future visit; 'another time' sends it back to TO_BOOK with the note", async () => {
        const { service, prisma } = setup();
        prisma.resident.findFirst.mockResolvedValue({ id: "r1", name: "Fatima", companyId: "c1", stays: [{ unitId: "unit-1" }] });
        const future = { startsAt: new Date(Date.now() + 48 * HOUR), endsAt: new Date(Date.now() + 50 * HOUR) };
        prisma.appointment.findFirst.mockResolvedValueOnce(current({ status: "PROPOSED", ...future }));
        await service.residentConfirm("TNT-0001", "u-res", "a1");
        expect(prisma.appointment.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "CONFIRMED", confirmedVia: "RESIDENT" }) }));

        prisma.appointment.findFirst.mockResolvedValueOnce(current({ status: "CONFIRMED", ...future }));
        await service.requestChange("TNT-0001", "u-res", "a1", { note: "Next week please" });
        expect(prisma.appointment.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "TO_BOOK", startsAt: null, changeRequested: true, residentNote: "Next week please" }) }));
        expect(prisma.appointmentEvent.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ type: "CHANGE_REQUESTED", actorType: "RESIDENT" }) });
    });

    it("can't move a visit that has already started (409)", async () => {
        const { service, prisma } = setup();
        prisma.resident.findFirst.mockResolvedValue({ id: "r1", name: "Fatima", companyId: "c1", stays: [{ unitId: "unit-1" }] });
        prisma.appointment.findFirst.mockResolvedValueOnce(current({ status: "CONFIRMED" }));
        await expect(service.requestChange("TNT-0001", "u-res", "a1", { note: "Next week please" })).rejects.toThrow(ConflictException);
    });
});

describe("closeWithWorkOrder (work order completed / cancelled)", () => {
    const todayIso = localDay(new Date(), TZ);

    it("completed with a visit today → DONE; a future or untimed visit → CANCELLED; none → null", async () => {
        const { service, prisma } = setup();
        prisma.appointment.findFirst.mockResolvedValueOnce({ id: "a1", status: "CONFIRMED", startsAt: new Date(), endsAt: new Date(Date.now() + HOUR) });
        expect(await service.closeWithWorkOrder(prisma as never, { workOrderId: "w1", companyId: "c1", to: "COMPLETED", tz: TZ, todayIso })).toEqual({ from: "CONFIRMED", to: "DONE" });

        prisma.appointment.findFirst.mockResolvedValueOnce({ id: "a2", status: "PROPOSED", startsAt: new Date(Date.now() + 72 * HOUR), endsAt: new Date(Date.now() + 74 * HOUR) });
        expect(await service.closeWithWorkOrder(prisma as never, { workOrderId: "w1", companyId: "c1", to: "COMPLETED", tz: TZ, todayIso })).toEqual({ from: "PROPOSED", to: "CANCELLED" });

        prisma.appointment.findFirst.mockResolvedValueOnce({ id: "a3", status: "TO_BOOK", startsAt: null, endsAt: null });
        expect(await service.closeWithWorkOrder(prisma as never, { workOrderId: "w1", companyId: "c1", to: "CANCELLED", tz: TZ, todayIso })).toEqual({ from: "TO_BOOK", to: "CANCELLED" });

        prisma.appointment.findFirst.mockResolvedValueOnce(null);
        expect(await service.closeWithWorkOrder(prisma as never, { workOrderId: "w1", companyId: "c1", to: "CANCELLED", tz: TZ, todayIso })).toBeNull();
    });
});
