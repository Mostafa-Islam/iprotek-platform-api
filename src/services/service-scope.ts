/**
 * File: src/services/service-scope.ts
 * Purpose: Data scope and shared filters of the Resident Services module (Step 43), in ONE place:
 *          - catalogue: company-wide reference data; an "assigned" user sees the services offered in their buildings (a service
 *            without buildings is offered everywhere) and may only change services limited to their own buildings (canEditService)
 *          - requests: assigned = my buildings; own = assigned to my staff record (technicians)
 *          - inspections: assigned = my buildings; own = the forms I made
 *          - requestListWhere() / inspectionListWhere(): ONE "where" for the lists AND the dashboard (same numbers)
 *          - serviceClock(): the company's clock; residentHome(): the resident behind a login with their open stay
 */
import { ForbiddenException } from "@nestjs/common";
import type { Prisma, ResidentType } from "../generated/prisma/client.js";
import { scopeWhere, type DataScope } from "../auth/data-scope.js";
import { localDay } from "../common/slots/slot-rules.js";
import { addDays } from "../common/time-zone.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { SettingsService } from "../settings/settings.service.js";
import type { InspectionFilterDto } from "./inspections/inspection.schema.js";
import type { RequestFilterDto } from "./requests/service-request.schema.js";
import { OPEN_REQUEST_STATUSES } from "./requests/service-request-status.js";

export const serviceScope = (scope: DataScope): Prisma.ServiceWhereInput =>
    scopeWhere<Prisma.ServiceWhereInput>(scope, { byBuildings: (ids) => ({ OR: [{ buildings: { none: {} } }, { buildings: { some: { id: { in: ids } } } }] }), byOwn: () => ({}) }) ?? {};

// "assigned": the service must be limited to buildings that are all mine
export const canEditService = (scope: DataScope, buildingIds: string[]) => scope.kind !== "assigned" || (buildingIds.length > 0 && buildingIds.every((id) => scope.buildingIds.includes(id)));

export const requestScope = (scope: DataScope): Prisma.ServiceRequestWhereInput =>
    scopeWhere<Prisma.ServiceRequestWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ staffId }) => (staffId ? { staffId } : { id: { in: [] } }),
    }) ?? {};

export const inspectionScope = (scope: DataScope): Prisma.InspectionWhereInput =>
    scopeWhere<Prisma.InspectionWhereInput>(scope, { byBuildings: (ids) => ({ buildingId: { in: ids } }), byOwn: ({ userId }) => ({ createdById: userId }) }) ?? {};

// ---------- Clock ----------

export type ServiceClock = { tz: string; now: Date; today: string };

export async function serviceClock(settings: SettingsService, companyCode: string, now = new Date()): Promise<ServiceClock> {
    const tz = (await settings.getSetting(companyCode, "general")).timezone;
    return { tz, now, today: localDay(now, tz) };
}

// "YYYY-MM-DD" ↔ a date column
export const toDateCol = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
export const plain = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
export const toNum = (d: { toString(): string } | null | undefined) => (d === null || d === undefined ? null : Number(d.toString()));

// ---------- Lists ----------

// to-approve = REQUESTED · to-assign = APPROVED · today = today's, not refused · upcoming = open, from today on
export function requestListWhere(f: Partial<RequestFilterDto>, clock: Pick<ServiceClock, "today">): Prisma.ServiceRequestWhereInput[] {
    const today = toDateCol(clock.today);
    const view: Prisma.ServiceRequestWhereInput =
        f.view === "to-approve"
            ? { status: "REQUESTED" }
            : f.view === "to-assign"
              ? { status: "APPROVED" }
              : f.view === "today"
                ? { status: { notIn: ["CANCELLED", "REJECTED"] }, day: today }
                : f.view === "upcoming"
                  ? { status: { in: OPEN_REQUEST_STATUSES }, day: { gte: today, lt: toDateCol(addDays(clock.today, 14)) } }
                  : {};
    const text = f.search ? { contains: f.search, mode: "insensitive" as const } : null;
    return [
        view,
        f.status ? { status: f.status } : {},
        f.serviceId ? { serviceId: f.serviceId } : {},
        f.category ? { service: { is: { category: f.category } } } : {},
        f.buildingId ? { buildingId: f.buildingId } : {},
        f.unitId ? { unitId: f.unitId } : {},
        f.staffId ? { staffId: f.staffId } : {},
        f.vendorId ? { vendorId: f.vendorId } : {},
        f.charged ? { price: { gt: 0 }, charged: f.charged === "yes", ...(f.charged === "no" ? { status: "DONE" as const } : {}) } : {},
        f.from || f.to ? { day: { ...(f.from ? { gte: toDateCol(f.from) } : {}), ...(f.to ? { lte: toDateCol(f.to) } : {}) } } : {},
        text ? { OR: [{ code: text }, { residentName: text }, { serviceName: text }, { assigneeName: text }, { carPlate: text }, { unit: { is: { number: text } } }] } : {},
    ];
}

export function inspectionListWhere(f: Partial<InspectionFilterDto>): Prisma.InspectionWhereInput[] {
    const text = f.search ? { contains: f.search, mode: "insensitive" as const } : null;
    return [
        f.status ? { status: f.status } : {},
        f.kind ? { kind: f.kind } : {},
        f.buildingId ? { buildingId: f.buildingId } : {},
        f.unitId ? { unitId: f.unitId } : {},
        text ? { OR: [{ code: text }, { residentName: text }, { unit: { is: { number: text } } }] } : {},
    ];
}

// ---------- Resident ----------

export type Home = { residentId: string; name: string; type: ResidentType; companyId: string; unitId: string; unitNumber: string; buildingId: string; buildingName: string };

// null = not a resident login, or nobody lives anywhere now
export async function residentHome(prisma: PrismaService, companyCode: string, userId: string): Promise<Home | null> {
    const stay = await prisma.residentStay.findFirst({
        where: { movedOutOn: null, company: { code: companyCode }, resident: { is: { userId, status: "ACTIVE" } } },
        select: { residentId: true, type: true, companyId: true, resident: { select: { name: true } }, unit: { select: { id: true, number: true } }, building: { select: { id: true, name: true } } },
    });
    if (!stay) return null;
    return { residentId: stay.residentId!, name: stay.resident!.name, type: stay.type, companyId: stay.companyId, unitId: stay.unit.id, unitNumber: stay.unit.number, buildingId: stay.building.id, buildingName: stay.building.name };
}

export async function requireHome(prisma: PrismaService, companyCode: string, userId: string): Promise<Home> {
    const me = await residentHome(prisma, companyCode, userId);
    if (!me) throw new ForbiddenException("Services are for residents with a portal login who live in a unit now");
    return me;
}
