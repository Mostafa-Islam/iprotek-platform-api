/**
 * File: src/privileges/reports/privilege-reports.service.ts
 * Purpose: Reports of the Privileges module (Step 44), the shared ReportResult shape:
 *          - card-holders: current cards today per tier (the period = cards made and ended in it)
 *          - offer-redemptions: uses per partner and month, per offer
 *          - class-attendance: dates in the period, seats booked, attended, no-shows
 *          Scope: cards and redemptions by the card's building, classes by classScope(). Needs privileges.view / classes.view too (403).
 */
import { ForbiddenException, Injectable } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { zonedDayRange } from "../../common/time-zone.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { ReportResult } from "../../reports/report.types.js";
import { buildReportWorkbook } from "../../reports/reports-xlsx.js";
import { SettingsService } from "../../settings/settings.service.js";
import { cardScope, classScope, day, privilegeClock, toDay, type Clock } from "../privilege-context.js";
import type { PrivilegeReportDto, PrivilegeReportKey } from "../privilege.schema.js";
import { attendanceRate, countBy, monthsBetween, perMonth } from "./privilege-math.js";

const TITLES: Record<PrivilegeReportKey, string> = { "card-holders": "Privilege Card Holders", "offer-redemptions": "Offer Redemptions", "class-attendance": "Class Attendance" };
const MAX_ROWS = 1_000;

@Injectable()
export class PrivilegeReportsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly audit: AuditService,
    ) { }

    async formOptions(companyCode: string, userId: string) {
        const { scope } = await this.scopes.actor(userId);
        const company = { code: companyCode };
        const [buildings, partners] = await Promise.all([
            this.prisma.building.findMany({ where: { company, ...(scope.kind === "assigned" ? { id: { in: scope.buildingIds } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
            this.prisma.privilegePartner.findMany({ where: { company }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
        ]);
        return { buildings, partners };
    }

    async run(companyCode: string, userId: string, key: PrivilegeReportKey, f: PrivilegeReportDto): Promise<ReportResult> {
        const actor = await this.scopes.actor(userId);
        const needed = key === "class-attendance" ? "classes.view" : "privileges.view";
        if (!actorCan(actor, needed)) throw new ForbiddenException(`This report needs the ${needed} permission`);
        const clock = await privilegeClock(this.prisma, this.settings, companyCode);
        const filters = [{ label: "Period", value: `${f.from} to ${f.to}` }];
        if (f.buildingId) filters.push({ label: "Building", value: (await this.prisma.building.findFirst({ where: { id: f.buildingId, companyId: clock.companyId }, select: { name: true } }))?.name ?? "—" });
        if (f.partnerId && key === "offer-redemptions") filters.push({ label: "Partner", value: (await this.prisma.privilegePartner.findFirst({ where: { id: f.partnerId, companyId: clock.companyId }, select: { name: true } }))?.name ?? "—" });
        if (actor.scope.kind !== "all") filters.push({ label: "Data scope", value: "My buildings" });
        const part = key === "card-holders" ? await this.cardHolders(clock, actor, f) : key === "offer-redemptions" ? await this.redemptions(clock, actor, f) : await this.attendance(clock, actor, f);
        return { key, title: TITLES[key], generatedAt: new Date().toISOString(), timeZone: clock.tz, filters, ...part };
    }

    async export(companyCode: string, userId: string, key: PrivilegeReportKey, f: PrivilegeReportDto) {
        const buffer = await buildReportWorkbook(await this.run(companyCode, userId, key, f));
        await this.audit.log(this.prisma, { action: "EXPORT", entityType: AUDIT_ENTITY.report, entityCode: key, summary: `Exported the ${TITLES[key]} report (${f.from} to ${f.to}) to Excel` });
        return { buffer, fileName: `${key}-report-${f.from}-to-${f.to}.xlsx` };
    }

    // ---------- Private ----------

    private async cardHolders(clock: Clock, actor: Actor, f: PrivilegeReportDto): Promise<Pick<ReportResult, "kpis" | "bars" | "tables">> {
        const base = [{ companyId: clock.companyId }, cardScope(actor.scope), f.buildingId ? { buildingId: f.buildingId } : {}];
        const range = zonedDayRange(f.from, f.to, clock.tz);
        const current = await this.prisma.privilegeCard.findMany({ where: { AND: [...base, { endedAt: null }] }, orderBy: [{ tier: { rank: "desc" } }, { code: "asc" }], include: { tier: { select: { name: true } }, building: { select: { name: true } } } });
        const [made, ended, tiers] = await Promise.all([
            this.prisma.privilegeCard.count({ where: { AND: [...base, { createdAt: range }] } }),
            this.prisma.privilegeCard.count({ where: { AND: [...base, { endedAt: range }] } }),
            this.prisma.privilegeTier.findMany({ where: { companyId: clock.companyId }, orderBy: { rank: "desc" }, select: { name: true } }),
        ]);
        const valid = current.filter((c) => c.validUntil >= toDay(clock.today));
        const perTier = countBy(valid, (c) => c.tier.name);
        return {
            kpis: [
                { label: "Valid cards today", value: valid.length, tone: "success" },
                { label: "Expired, not renewed", value: current.length - valid.length, tone: current.length > valid.length ? "warning" : "success" },
                { label: "Cards made", value: made, hint: "In the period" },
                { label: "Cards ended", value: ended, hint: "In the period" },
            ],
            bars: [{ title: "Valid cards per tier", items: tiers.map((t) => ({ label: t.name, value: perTier.get(t.name) ?? 0 })) }],
            tables: [
                {
                    title: "Card holders",
                    columns: [{ key: "code", label: "Card" }, { key: "name", label: "Resident" }, { key: "tier", label: "Tier" }, { key: "building", label: "Building" }, { key: "unit", label: "Unit" }, { key: "given", label: "Given" }, { key: "until", label: "Valid until" }],
                    rows: current.slice(0, MAX_ROWS).map((c) => ({ code: c.code, name: c.residentName, tier: c.tier.name, building: c.building?.name ?? null, unit: c.unitNumber, given: c.source === "AUTO" ? "Automatic" : "By hand", until: day(c.validUntil) })),
                    ...(current.length > MAX_ROWS ? { totalRows: current.length } : {}),
                },
            ],
        };
    }

    private async redemptions(clock: Clock, actor: Actor, f: PrivilegeReportDto): Promise<Pick<ReportResult, "kpis" | "bars" | "tables">> {
        const rows = await this.prisma.offerRedemption.findMany({
            where: { companyId: clock.companyId, day: { gte: toDay(f.from), lte: toDay(f.to) }, card: { is: { AND: [cardScope(actor.scope), f.buildingId ? { buildingId: f.buildingId } : {}] } }, ...(f.partnerId ? { partnerId: f.partnerId } : {}) },
            orderBy: { createdAt: "desc" },
            select: { day: true, tierName: true, cardId: true, partner: { select: { name: true } }, offer: { select: { title: true, discountText: true } } },
        });
        const months = monthsBetween(f.from, f.to);
        const table = perMonth(rows.map((r) => ({ name: r.partner.name, month: day(r.day).slice(0, 7) })), months);
        const perOffer = countBy(rows, (r) => `${r.partner.name}\n${r.offer.title}\n${r.offer.discountText}`);
        return {
            kpis: [
                { label: "Offers used", value: rows.length },
                { label: "Cards that used one", value: new Set(rows.map((r) => r.cardId)).size },
                { label: "Partners visited", value: table.length },
            ],
            bars: [
                { title: "Per month", items: months.map((m) => ({ label: m, value: rows.filter((r) => day(r.day).startsWith(m)).length })) },
                { title: "Per tier", items: [...countBy(rows, (r) => r.tierName)].map(([label, value]) => ({ label, value })) },
            ],
            tables: [
                { title: "Per partner and month", columns: [{ key: "name", label: "Partner" }, ...months.map((m) => ({ key: m, label: m, type: "number" as const })), { key: "total", label: "Total", type: "number" }], rows: table },
                {
                    title: "Per offer",
                    columns: [{ key: "partner", label: "Partner" }, { key: "offer", label: "Offer" }, { key: "discount", label: "Discount" }, { key: "used", label: "Used", type: "number" }],
                    rows: [...perOffer].sort((a, b) => b[1] - a[1]).map(([k, used]) => {
                        const [partner, offer, discount] = k.split("\n");
                        return { partner, offer, discount, used };
                    }),
                },
            ],
        };
    }

    private async attendance(clock: Clock, actor: Actor, f: PrivilegeReportDto): Promise<Pick<ReportResult, "kpis" | "bars" | "tables">> {
        const sessions = await this.prisma.classSession.findMany({
            where: { companyId: clock.companyId, day: { gte: toDay(f.from), lte: toDay(f.to) }, class: { is: { AND: [classScope(actor.scope), f.buildingId ? { OR: [{ buildingId: f.buildingId }, { buildingId: null }] } : {}] } } },
            orderBy: { startsAt: "desc" },
            include: { class: { select: { id: true, code: true, title: true, instructor: true } }, bookings: { where: { status: { not: "CANCELLED" } }, select: { status: true, attended: true } } },
        });
        const rows = sessions.map((s) => ({
            id: s.class.id,
            code: s.class.code,
            title: s.class.title,
            instructor: s.class.instructor,
            at: s.startsAt.toISOString(),
            capacity: s.capacity,
            booked: s.bookings.filter((b) => b.status === "BOOKED").length,
            waiting: s.bookings.filter((b) => b.status === "WAITLISTED").length,
            attended: s.bookings.filter((b) => b.attended === true).length,
            missed: s.bookings.filter((b) => b.attended === false).length,
            state: s.cancelledAt ? "Cancelled" : null,
        }));
        const held = rows.filter((r) => !r.state);
        const sum = (pick: (r: (typeof rows)[number]) => number) => held.reduce((n, r) => n + pick(r), 0);
        return {
            kpis: [
                { label: "Dates held or planned", value: held.length, hint: `${rows.length - held.length} cancelled` },
                { label: "Seats booked", value: sum((r) => r.booked) },
                { label: "Attended", value: sum((r) => r.attended) },
                { label: "Attendance", value: attendanceRate(sum((r) => r.attended), sum((r) => r.missed)), type: "percent", hint: "Of the marked seats", tone: "success" },
            ],
            bars: [{ title: "Seats booked per class", items: [...new Map(held.map((r) => [r.title, 0])).keys()].map((label) => ({ label, value: held.filter((r) => r.title === label).reduce((n, r) => n + r.booked, 0) })) }],
            tables: [
                {
                    title: "Class dates",
                    columns: [{ key: "code", label: "Class", hrefKey: "href" }, { key: "title", label: "Title" }, { key: "instructor", label: "Instructor" }, { key: "at", label: "When", type: "date" }, { key: "capacity", label: "Seats", type: "number" }, { key: "booked", label: "Booked", type: "number" }, { key: "waiting", label: "Waiting", type: "number" }, { key: "attended", label: "Attended", type: "number" }, { key: "missed", label: "Didn't come", type: "number" }, { key: "state", label: "State" }],
                    rows: rows.slice(0, MAX_ROWS).map(({ id, ...r }) => ({ ...r, href: `/classes/${id}` })),
                    ...(rows.length > MAX_ROWS ? { totalRows: rows.length } : {}),
                },
            ],
        };
    }
}
