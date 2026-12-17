/**
 * File: src/ratings/ratings-report.service.ts
 * Purpose: The Ratings report (CORE, Step 43): ratings GIVEN in the period (company time zone) inside the user's scope — average per
 *          technician, vendor, category and service, how many stars, the low ones. It shows whatever was rated (work orders, service
 *          requests). Same ReportResult shape as every report; numbers from rating-rules.ts. Needs ratings.view too (403).
 */
import { ForbiddenException, Injectable } from "@nestjs/common";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../auth/data-scope.js";
import { zonedDayRange } from "../common/time-zone.js";
import { PrismaService } from "../prisma/prisma.service.js";
import type { ReportCell, ReportResult, ReportTable } from "../reports/report.types.js";
import { buildReportWorkbook } from "../reports/reports-xlsx.js";
import { SettingsService } from "../settings/settings.service.js";
import { averageOf, averages, isLow, type Average } from "./rating-rules.js";
import type { RatingReportDto } from "./rating.schema.js";
import { ratingListWhere, RatingsService } from "./ratings.service.js";

const KEY = "ratings";
const TITLE = "Ratings";
const MAX_TABLE_ROWS = 1_000;
const SOURCE_LABEL = { WORK_ORDER: "Work orders", SERVICE_REQUEST: "Service requests" } as const;

@Injectable()
export class RatingsReportService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly audit: AuditService,
        private readonly ratings: RatingsService, // same folder: the scope of the list
    ) { }

    // Filter bar: only what was rated (a services-only company has no maintenance lists)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.actor(userId);
        const rows = await this.prisma.rating.findMany({
            where: { AND: this.ratings.base(companyCode, actor) },
            select: { vendorId: true, vendorName: true, building: { select: { id: true, code: true, name: true } }, staff: { select: { staffId: true, staffName: true } } },
        });
        const unique = <T extends { id: string; name: string }>(list: T[]) => [...new Map(list.map((x) => [x.id, x])).values()].sort((a, b) => a.name.localeCompare(b.name));
        return {
            buildings: unique(rows.map((r) => r.building)),
            staff: unique(rows.flatMap((r) => r.staff.flatMap((s) => (s.staffId ? [{ id: s.staffId, name: s.staffName }] : [])))),
            vendors: unique(rows.flatMap((r) => (r.vendorId ? [{ id: r.vendorId, name: r.vendorName ?? "" }] : []))),
        };
    }

    async run(companyCode: string, userId: string, filter: RatingReportDto): Promise<ReportResult> {
        return this.build(companyCode, await this.actor(userId), filter);
    }

    async export(companyCode: string, userId: string, filter: RatingReportDto) {
        const buffer = await buildReportWorkbook(await this.build(companyCode, await this.actor(userId), filter));
        await this.audit.log(this.prisma, { action: "EXPORT", entityType: AUDIT_ENTITY.report, entityCode: KEY, summary: `Exported the ${TITLE} report (${filter.from} to ${filter.to}) to Excel` });
        return { buffer, fileName: `${KEY}-report-${filter.from}-to-${filter.to}.xlsx` };
    }

    // ---------- Private ----------

    private async build(companyCode: string, actor: Actor, filter: RatingReportDto): Promise<ReportResult> {
        const tz = (await this.settings.getSetting(companyCode, "general")).timezone;
        const { from, to, ...where } = filter;
        const rows = await this.prisma.rating.findMany({
            where: { AND: [...this.ratings.base(companyCode, actor), { createdAt: zonedDayRange(from, to, tz) }, ...ratingListWhere(where)] },
            orderBy: { createdAt: "desc" },
            include: { staff: true, building: { select: { name: true } }, unit: { select: { number: true } } },
        });

        const byStaff = averages(rows, (r) => r.staff.map((s) => ({ id: s.staffId, name: s.staffName })));
        const byVendor = averages(rows, (r) => (r.vendorName ? [{ id: r.vendorId, name: r.vendorName }] : []));
        const byCategory = averages(rows, (r) => (r.categoryName ? [{ id: r.categoryId, name: r.categoryName }] : []));
        const byService = averages(rows, (r) => (r.serviceName ? [{ id: r.serviceId, name: r.serviceName }] : []));
        const low = rows.filter((r) => isLow(r.stars));
        const open = low.filter((r) => !r.handledAt).length;
        const stars = rows.map((r) => r.stars);

        return {
            key: KEY,
            title: TITLE,
            generatedAt: new Date().toISOString(),
            timeZone: tz,
            filters: await this.filterLabels(companyCode, actor, filter),
            kpis: [
                { label: "Ratings", value: rows.length, type: "number", hint: `${rows.filter((r) => r.comment).length} with a comment` },
                { label: "Average", value: averageOf(stars), type: "number", hint: "Of 5 stars", tone: "success" },
                { label: "Low ratings", value: low.length, type: "number", hint: "1 or 2 stars", tone: low.length ? "danger" : "success" },
                { label: "Waiting for the office", value: open, type: "number", hint: "Low and not handled", tone: open ? "warning" : "success" },
            ],
            bars: [
                { title: "Stars", items: [5, 4, 3, 2, 1].map((n) => ({ label: `${n} star${n === 1 ? "" : "s"}`, value: stars.filter((s) => s === n).length })) },
                { title: "Ratings per job type", items: (["WORK_ORDER", "SERVICE_REQUEST"] as const).map((s) => ({ label: SOURCE_LABEL[s], value: rows.filter((r) => r.sourceType === s).length })) },
            ],
            tables: [
                averageTable("Per technician", "Technician", byStaff, "A job done by two technicians counts for both"),
                averageTable("Per vendor", "Vendor", byVendor),
                averageTable("Per category", "Category", byCategory),
                averageTable("Per service", "Service", byService),
                {
                    title: "Ratings",
                    columns: [
                        { key: "code", label: "Job", hrefKey: "href" },
                        { key: "title", label: "Title" },
                        { key: "at", label: "Rated", type: "date" },
                        { key: "stars", label: "Stars", type: "number" },
                        { key: "comment", label: "Comment" },
                        { key: "resident", label: "Resident" },
                        { key: "place", label: "Place" },
                        { key: "doneBy", label: "Done by" },
                        { key: "handled", label: "Low rating" },
                    ],
                    rows: rows.slice(0, MAX_TABLE_ROWS).map((r): Record<string, ReportCell> => ({
                        code: r.sourceCode,
                        href: r.sourceType === "WORK_ORDER" ? `/work-orders/${r.sourceId}` : `/service-requests/${r.sourceId}`,
                        title: r.sourceTitle,
                        at: r.createdAt.toISOString(),
                        stars: r.stars,
                        comment: r.comment,
                        resident: r.residentName,
                        place: [r.building.name, r.unit?.number].filter(Boolean).join(" · "),
                        doneBy: [...r.staff.map((s) => s.staffName), ...(r.vendorName ? [r.vendorName] : [])].join(", ") || null,
                        handled: !isLow(r.stars) ? null : r.handledAt ? (r.followUpCode ?? "Handled") : "Waiting",
                    })),
                    ...(rows.length > MAX_TABLE_ROWS ? { totalRows: rows.length } : {}),
                },
            ],
        };
    }

    private async actor(userId: string) {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, "ratings.view")) throw new ForbiddenException("You can't see ratings");
        return actor;
    }

    private async filterLabels(companyCode: string, actor: Actor, filter: RatingReportDto) {
        const labels = [{ label: "Period", value: `${filter.from} to ${filter.to}` }];
        const company = { code: companyCode };
        const add = (label: string, value?: string | null) => value && labels.push({ label, value });
        if (filter.buildingId) add("Building", (await this.prisma.building.findFirst({ where: { id: filter.buildingId, company }, select: { name: true } }))?.name);
        if (filter.staffId) add("Technician", (await this.prisma.staff.findFirst({ where: { id: filter.staffId, company }, select: { name: true } }))?.name);
        if (filter.vendorId) add("Vendor", (await this.prisma.rating.findFirst({ where: { vendorId: filter.vendorId, company }, select: { vendorName: true } }))?.vendorName);
        if (filter.source) add("Job type", SOURCE_LABEL[filter.source]);
        if (actor.scope.kind !== "all") add("Data scope", actor.scope.kind === "assigned" ? "My buildings" : "My jobs");
        return labels;
    }
}

const averageTable = (title: string, label: string, rows: Average[], description?: string): ReportTable => ({
    title,
    description,
    columns: [
        { key: "name", label },
        { key: "average", label: "Average", type: "number" },
        { key: "count", label: "Ratings", type: "number" },
        { key: "low", label: "Low (1–2)", type: "number" },
    ],
    rows: rows.map(({ name, average, count, low }) => ({ name, average, count, low })),
});
