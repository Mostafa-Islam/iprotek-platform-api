/**
 * File: src/facilities/reports/facility-reports.service.ts
 * Purpose: The Facility Usage report (Step 37, module "facilities"): bookings that START in the period (company time zone)
 *          inside the user's booking scope (assigned = facilities in my buildings, own = bookings I made), optional
 *          building / facility / status. Returns the CORE ReportResult shape (src/reports/report.types.ts) — the page,
 *          print and the Excel export (core reports-xlsx.ts) draw the same data. All numbers: usage-math.ts.
 *          Permissions: the routes need reports.view / reports.export (like every report); this service also needs
 *          facilities.view / facilities.export (403) — the report shows residents' names and units.
 *          An export writes ONE EXPORT audit row (entityType "report", entityCode "facility-usage").
 */
import { ForbiddenException, Injectable } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { zonedDayRange } from "../../common/time-zone.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { ReportCell, ReportResult, ReportTable } from "../../reports/report.types.js";
import { buildReportWorkbook } from "../../reports/reports-xlsx.js";
import { SettingsService } from "../../settings/settings.service.js";
import { localDay, weekdayOf } from "../bookings/booking-rules.js";
import { BOOKING_STATUS_LABEL } from "../bookings/booking-status.js";
import { bookingScopeFilter, facilityScopeFilter, toNum } from "../facility-scope.js";
import type { UsageFilterDto } from "./facility-reports.schema.js";
import { byWeekday, countBy, isUsed, perFacility, usageFigures, type UsageRow } from "./usage-math.js";

export const USAGE_REPORT_KEY = "facility-usage";
const TITLE = "Facility Usage";

// Rows of a table (more → "first 1,000 of N")
const MAX_TABLE_ROWS = 1_000;

@Injectable()
export class FacilityReportsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: time zone
        private readonly audit: AuditService, // core: EXPORT rows
    ) { }

    // The filter bar's lists: buildings with facilities in scope, the facilities
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.actor(userId, "facilities.view");
        const facilities = await this.prisma.facility.findMany({
            where: { AND: [{ company: { code: companyCode } }, facilityScopeFilter(actor.scope)] },
            orderBy: [{ building: { code: "asc" } }, { name: "asc" }],
            select: { id: true, code: true, name: true, buildingId: true, building: { select: { code: true, name: true } } },
        });
        const buildings = [...new Map(facilities.map((f) => [f.buildingId, { id: f.buildingId, code: f.building.code, name: f.building.name }])).values()];
        return { buildings, facilities: facilities.map(({ building, ...f }) => ({ ...f, buildingName: building.name })) };
    }

    // The report as data
    async run(companyCode: string, userId: string, filter: UsageFilterDto): Promise<ReportResult> {
        return this.build(companyCode, await this.actor(userId, "facilities.view"), filter);
    }

    // The same report as an .xlsx; the export itself is audited
    async export(companyCode: string, userId: string, filter: UsageFilterDto) {
        const result = await this.build(companyCode, await this.actor(userId, "facilities.export"), filter);
        const buffer = await buildReportWorkbook(result);
        await this.audit.log(this.prisma, {
            action: "EXPORT",
            entityType: AUDIT_ENTITY.report,
            entityCode: USAGE_REPORT_KEY,
            summary: `Exported the ${TITLE} report (${filter.from} to ${filter.to}) to Excel`,
        });
        return { buffer, fileName: `${USAGE_REPORT_KEY}-report-${filter.from}-to-${filter.to}.xlsx` };
    }

    // ---------- Private helpers ----------

    private async build(companyCode: string, actor: Actor, filter: UsageFilterDto): Promise<ReportResult> {
        const tz = (await this.settings.getSetting(companyCode, "general")).timezone;
        const now = new Date();
        const where: Prisma.FacilityBookingWhereInput = {
            AND: [
                { company: { code: companyCode }, startsAt: zonedDayRange(filter.from, filter.to, tz) },
                bookingScopeFilter(actor.scope),
                filter.buildingId ? { buildingId: filter.buildingId } : {},
                filter.facilityId ? { facilityId: filter.facilityId } : {},
                filter.status ? { status: filter.status } : {},
            ],
        };
        const rows = await this.prisma.facilityBooking.findMany({
            where,
            orderBy: { startsAt: "asc" },
            select: {
                id: true,
                code: true,
                status: true,
                startsAt: true,
                endsAt: true,
                pax: true,
                fee: true,
                residentName: true,
                facilityId: true,
                facility: { select: { name: true } },
                building: { select: { name: true } },
                unit: { select: { number: true } },
            },
        });

        // The pure rows (weekday in the company time zone)
        const math: UsageRow[] = rows.map((b) => ({
            facilityId: b.facilityId,
            facilityName: b.facility.name,
            buildingName: b.building.name,
            status: b.status,
            startsAt: b.startsAt,
            endsAt: b.endsAt,
            pax: b.pax,
            fee: toNum(b.fee),
            weekday: weekdayOf(localDay(b.startsAt, tz)),
        }));
        const total = usageFigures(math, now);
        const lines = perFacility(math, now);
        const notMarked = rows.filter((b) => b.status === "CONFIRMED" && isUsed(b, now));
        const clock = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
        const when = (b: (typeof rows)[number]) => `${localDay(b.startsAt, tz)} ${clock(b.startsAt)}–${clock(b.endsAt)}`;
        const hours = (b: (typeof rows)[number]) => Math.round(((b.endsAt.getTime() - b.startsAt.getTime()) / 3_600_000) * 10) / 10;

        return {
            key: USAGE_REPORT_KEY,
            title: TITLE,
            generatedAt: now.toISOString(),
            timeZone: tz,
            filters: await this.filterLabels(companyCode, actor, filter),
            kpis: [
                { label: "Bookings", value: total.booked, type: "number", hint: `${total.cancelled} cancelled · ${total.rejected} rejected` },
                { label: "Used", value: total.used, type: "number", hint: total.notMarked ? `${total.notMarked} not marked yet` : "Completed or over", tone: "success" },
                { label: "Hours used", value: total.hoursUsed, type: "hours", hint: `${total.hoursBooked} h booked`, tone: "indigo" },
                { label: "People", value: total.people, type: "number", hint: "Places used (1 + guests)", tone: "teal" },
                { label: "No-show rate", value: total.noShowRate, type: "percent", hint: `${total.noShows} no-show(s)`, tone: total.noShows ? "danger" : "success" },
                { label: "Waiting for approval", value: total.waiting, type: "number", hint: "Requested, not decided", tone: total.waiting ? "warning" : "primary" },
                { label: "Fees recorded", value: total.fees, type: "money", hint: "Used bookings — paid at the office", tone: "purple" },
            ],
            bars: [
                { title: "Bookings per facility", items: lines.map((l) => ({ label: l.facility, value: l.booked })) },
                { title: "Hours used per facility", type: "hours", items: lines.map((l) => ({ label: l.facility, value: l.hoursUsed })) },
                { title: "Bookings per weekday", items: byWeekday(math) },
                { title: "By building", items: countBy(math.filter((r) => r.status !== "CANCELLED" && r.status !== "REJECTED"), (r) => r.buildingName) },
                { title: "By status", items: countBy(rows, (b) => BOOKING_STATUS_LABEL[b.status]) },
            ],
            tables: [
                table(
                    "Per facility",
                    [
                        ["facility", "Facility", undefined, "href"], ["building", "Building"], ["booked", "Bookings", "number"], ["used", "Used", "number"], ["notMarked", "Not marked", "number"],
                        ["noShows", "No-shows", "number"], ["noShowRate", "No-show rate", "percent"], ["cancelled", "Cancelled", "number"], ["rejected", "Rejected", "number"],
                        ["hoursUsed", "Hours used", "hours"], ["people", "People", "number"], ["fees", "Fees recorded", "money"],
                    ],
                    lines.map((l) => ({ ...l, href: `/facilities/${l.facilityId}` })),
                ),
                table(
                    "Ended, outcome not marked",
                    [["code", "Booking", undefined, "href"], ["when", "When"], ["facility", "Facility"], ["unit", "Unit"], ["resident", "Resident"]],
                    notMarked.map((b) => ({ code: b.code, href: `/bookings/${b.id}`, when: when(b), facility: b.facility.name, unit: b.unit.number, resident: b.residentName })),
                    "Confirmed bookings that are over — mark them completed or no-show on the Bookings page",
                ),
                table(
                    "Bookings",
                    [["code", "Booking", undefined, "href"], ["when", "When"], ["facility", "Facility"], ["building", "Building"], ["unit", "Unit"], ["resident", "Resident"], ["status", "Status"], ["people", "People", "number"], ["hours", "Hours", "hours"]],
                    rows.map((b) => ({
                        code: b.code,
                        href: `/bookings/${b.id}`,
                        when: when(b),
                        facility: b.facility.name,
                        building: b.building.name,
                        unit: b.unit.number,
                        resident: b.residentName,
                        status: BOOKING_STATUS_LABEL[b.status],
                        people: b.pax,
                        hours: hours(b),
                    })),
                ),
            ],
        };
    }

    // The actor, who must also hold the module permission (the report lists residents and units)
    private async actor(userId: string, permission: "facilities.view" | "facilities.export") {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, permission)) throw new ForbiddenException(permission === "facilities.view" ? "You can't see facility bookings" : "You can't export facility bookings");
        return actor;
    }

    // Readable filters for the print header and the Excel summary
    private async filterLabels(companyCode: string, actor: Actor, filter: UsageFilterDto) {
        const labels = [{ label: "Period", value: `${filter.from} to ${filter.to}` }];
        const company = { company: { code: companyCode } };
        if (filter.buildingId) {
            const b = await this.prisma.building.findFirst({ where: { id: filter.buildingId, ...company }, select: { name: true } });
            if (b) labels.push({ label: "Building", value: b.name });
        }
        if (filter.facilityId) {
            const f = await this.prisma.facility.findFirst({ where: { id: filter.facilityId, ...company }, select: { name: true } });
            if (f) labels.push({ label: "Facility", value: f.name });
        }
        if (filter.status) labels.push({ label: "Status", value: BOOKING_STATUS_LABEL[filter.status] });
        if (actor.scope.kind !== "all") labels.push({ label: "Data scope", value: actor.scope.kind === "assigned" ? "My buildings" : "Bookings I made" });
        return labels;
    }
}

type Col = [string, string, ReportTable["columns"][number]["type"]?, string?];

// A report table (first 1,000 rows; totalRows tells there were more)
function table(title: string, columns: Col[], rows: object[], description?: string): ReportTable {
    return {
        title,
        description,
        columns: columns.map(([key, label, type, hrefKey]) => ({ key, label, ...(type ? { type } : {}), ...(hrefKey ? { hrefKey } : {}) })),
        rows: rows.slice(0, MAX_TABLE_ROWS) as Record<string, ReportCell>[],
        ...(rows.length > MAX_TABLE_ROWS ? { totalRows: rows.length } : {}),
    };
}
