/**
 * File: src/facilities/links/facility-links.service.ts
 * Purpose: What Facility Booking offers to other modules through the core ModuleLinks (Step 44): the open bookings of the facility in a
 *          common area at given times (Classes shows them as a clash warning). Only the booking's code and time, nobody's name.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { ModuleLinks, type AreaBooking, type FacilitiesLink } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { OPEN_BOOKING_STATUSES } from "../bookings/booking-status.js";

@Injectable()
export class FacilityLinksService implements FacilitiesLink, OnModuleInit {
    constructor(
        private readonly prisma: PrismaService,
        private readonly links: ModuleLinks,
    ) { }

    onModuleInit() {
        this.links.register("facilities", this);
    }

    async bookingsAt(companyCode: string, areaUnitId: string, windows: { startsAt: Date; endsAt: Date }[]): Promise<AreaBooking[]> {
        if (windows.length === 0) return [];
        const first = new Date(Math.min(...windows.map((w) => w.startsAt.getTime())));
        const last = new Date(Math.max(...windows.map((w) => w.endsAt.getTime())));
        const rows = await this.prisma.facilityBooking.findMany({
            where: { company: { code: companyCode }, facility: { unitId: areaUnitId }, status: { in: OPEN_BOOKING_STATUSES }, startsAt: { lt: last }, endsAt: { gt: first } },
            orderBy: { startsAt: "asc" },
            select: { code: true, startsAt: true, endsAt: true, facility: { select: { name: true } } },
        });
        return rows.filter((b) => windows.some((w) => b.startsAt < w.endsAt && w.startsAt < b.endsAt)).map((b) => ({ code: b.code, facilityName: b.facility.name, startsAt: b.startsAt, endsAt: b.endsAt }));
    }
}
