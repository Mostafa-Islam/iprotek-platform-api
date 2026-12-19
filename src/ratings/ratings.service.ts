/**
 * File: src/ratings/ratings.service.ts
 * Purpose: Ratings of finished jobs (CORE, Step 43, #21). The rules are rating-rules.ts; the jobs come from RatingRegistry.
 *          - residents (ratings.create): their jobs still to rate, and rate one — only the requester, once, within 14 days. The
 *            database keeps "once" too (unique source + id). Staff, vendor, category and service are copied on the rating
 *          - 1–2 stars: waits for the office (handledAt null) and, with the setting "ratings", an email goes to the building's
 *            office. The rating is saved also when email is off
 *          - the office (ratings.view / .edit, scope: assigned = my buildings, own = jobs I did): list, handle with a note, or open a
 *            new work request through ModuleLinks (maintenance) — the resident stays its requester. Handled once (409)
 *          - summary: averages per technician / vendor for the staff and vendor lists
 */
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { actorCan, DataScopeService, scopeWhere, type Actor, type DataScope } from "../auth/data-scope.js";
import { withCodeRetry } from "../common/codes.js";
import { withUniqueCheck } from "../common/prisma-errors.js";
import { EmailService } from "../email/email.service.js";
import { lowRatingEmail } from "../email/templates/low-rating.js";
import type { Prisma } from "../generated/prisma/client.js";
import { ModuleLinks } from "../module-links/module-links.js";
import { NotificationService } from "../notifications/notification.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { RatingRegistry, type RateableJob, type RatingJobs } from "./rating-registry.js";
import { averages, isLow, LOW_STARS, ratingDeadline, ratingProblem, RATING_WINDOW_DAYS } from "./rating-rules.js";
import type { FollowUpDto, HandleDto, RateDto, RatingFilterDto, RatingSummaryDto } from "./rating.schema.js";

type Tx = Prisma.TransactionClient;

const LIST_LIMIT = 500;
const MINE_LIMIT = 50;

const ROW_SELECT = {
    id: true,
    sourceType: true,
    sourceId: true,
    sourceCode: true,
    sourceTitle: true,
    residentName: true,
    stars: true,
    comment: true,
    vendorName: true,
    categoryName: true,
    serviceName: true,
    handledAt: true,
    handledByName: true,
    handleNote: true,
    followUpId: true,
    followUpCode: true,
    createdAt: true,
    building: { select: { id: true, name: true } },
    unit: { select: { number: true } },
    staff: { select: { staffName: true }, orderBy: { staffName: "asc" } },
} satisfies Prisma.RatingSelect;

const toRow = ({ building, unit, staff, ...r }: Prisma.RatingGetPayload<{ select: typeof ROW_SELECT }>) => ({
    ...r,
    buildingId: building.id,
    buildingName: building.name,
    unitNumber: unit?.number ?? null,
    staffNames: staff.map((s) => s.staffName),
    low: isLow(r.stars),
});

// assigned = my buildings · own = jobs I did myself
export const ratingScope = (scope: DataScope): Prisma.RatingWhereInput =>
    scopeWhere<Prisma.RatingWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ staffId }) => (staffId ? { staff: { some: { staffId } } } : { id: { in: [] } }),
    }) ?? {};

// ONE "where" for the list, the counts, the report and the dashboard
export function ratingListWhere(filter: Partial<RatingFilterDto>): Prisma.RatingWhereInput[] {
    const text = filter.search ? { contains: filter.search, mode: "insensitive" as const } : null;
    return [
        filter.view ? { stars: { lte: LOW_STARS } } : {},
        filter.view === "low-open" ? { handledAt: null } : {},
        filter.source ? { sourceType: filter.source } : {},
        filter.buildingId ? { buildingId: filter.buildingId } : {},
        filter.staffId ? { staff: { some: { staffId: filter.staffId } } } : {},
        filter.vendorId ? { vendorId: filter.vendorId } : {},
        text ? { OR: [{ sourceCode: text }, { sourceTitle: text }, { residentName: text }, { comment: text }] } : {},
    ];
}

// The alert is an email to an office address: no login, so no bell or push text
const NO_TEXT = { title: "", body: "", titleAr: "", bodyAr: "" };

@Injectable()
export class RatingsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly registry: RatingRegistry, // what the modules let residents rate
        private readonly links: ModuleLinks, // a new work request, when the company has maintenance
        private readonly email: EmailService, // is sending switched on?
        private readonly notifications: NotificationService, // the alert goes through it (Step 44; the email is the same)
    ) { }

    // ---------- Residents (ratings.create) ----------

    // My finished jobs still to rate (with the deadline) and my latest ratings. Not a resident login → empty
    async mine(companyCode: string, userId: string) {
        const me = await this.residentOf(companyCode, userId);
        if (!me) return { waiting: [], rated: [] };
        const since = new Date(Date.now() - RATING_WINDOW_DAYS * 86_400_000);
        const sources = await this.sources(companyCode);
        const jobs = (await Promise.all(sources.map(async (s) => (await s.doneSince(me.companyId, me.id, since)).map((job) => ({ source: s.source, job }))))).flat();
        const [rated, done] = await Promise.all([
            this.prisma.rating.findMany({
                where: { companyId: me.companyId, residentId: me.id },
                orderBy: { createdAt: "desc" },
                take: MINE_LIMIT,
                select: { sourceType: true, sourceId: true, sourceCode: true, sourceTitle: true, stars: true, comment: true, createdAt: true },
            }),
            this.prisma.rating.findMany({ where: { sourceId: { in: jobs.map((j) => j.job.id) } }, select: { sourceId: true } }),
        ]);
        const ratedIds = new Set(done.map((r) => r.sourceId));
        return {
            waiting: jobs
                .filter((j) => !ratedIds.has(j.job.id) && j.job.doneAt)
                .sort((a, b) => b.job.doneAt!.getTime() - a.job.doneAt!.getTime())
                .map(({ source, job }) => ({ source, id: job.id, code: job.code, title: job.title, doneAt: job.doneAt!, rateUntil: ratingDeadline(job.doneAt!) })),
            rated,
        };
    }

    async rate(companyCode: string, userId: string, dto: RateDto) {
        const me = await this.residentOf(companyCode, userId);
        if (!me) throw new ForbiddenException("Ratings are for residents with a portal login");
        const source = (await this.sources(companyCode)).find((s) => s.source === dto.source);
        const job = await source?.find(me.companyId, dto.id);
        // Someone else's job: the same answer as an unknown one (no hint that it exists)
        if (!job || job.residentId !== me.id) throw new NotFoundException("Job not found");
        const rated = (await this.prisma.rating.count({ where: { sourceType: dto.source, sourceId: dto.id } })) > 0;
        const problem = ratingProblem({ doneAt: job.doneAt, residentId: job.residentId, rated }, me.id, new Date());
        if (problem) throw problem.status === 403 ? new ForbiddenException(problem.message) : new ConflictException(problem.message);

        const alert = isLow(dto.stars) ? await this.alertFor(companyCode, job, dto, me.name) : null;
        const id = await withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const rating = await tx.rating.create({
                        data: {
                            companyId: me.companyId,
                            sourceType: dto.source,
                            sourceId: job.id,
                            sourceCode: job.code,
                            sourceTitle: job.title,
                            sourceDoneAt: job.doneAt!,
                            buildingId: job.buildingId,
                            unitId: job.unitId,
                            residentId: me.id,
                            residentName: me.name,
                            ratedByUserId: userId,
                            stars: dto.stars,
                            comment: dto.comment || null,
                            vendorId: job.vendor?.id,
                            vendorName: job.vendor?.name,
                            categoryId: job.category?.id,
                            categoryName: job.category?.name,
                            serviceId: job.service?.id,
                            serviceName: job.service?.name,
                        },
                        select: { id: true },
                    });
                    if (job.staff.length) await tx.ratingStaff.createMany({ data: job.staff.map((s) => ({ companyId: me.companyId, ratingId: rating.id, staffId: s.id, staffName: s.name })) });
                    if (alert) await this.notifications.notifyMany(tx, [{ companyId: me.companyId, type: "low-rating", to: null, text: NO_TEXT, email: { ...alert, companyId: me.companyId, related: { type: "rating", id: rating.id } } }]);
                    await this.audit.log(tx, {
                        action: "CREATE",
                        entityType: AUDIT_ENTITY.rating,
                        entityId: rating.id,
                        entityCode: job.code,
                        summary: `${me.name} rated ${job.code} ${dto.stars} of 5${alert ? " — email to the office queued" : ""}`,
                        places: [{ buildingId: job.buildingId, unitId: job.unitId }],
                    });
                    return rating.id;
                }),
            "You already rated this — thank you",
        );
        return { ok: true, id };
    }

    // ---------- Office ----------

    async findAll(companyCode: string, userId: string, filter: RatingFilterDto) {
        const actor = await this.scopes.actor(userId);
        const base = this.base(companyCode, actor);
        const [rows, total, low, lowOpen] = await Promise.all([
            this.prisma.rating.findMany({ where: { AND: [...base, ...ratingListWhere(filter)] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: LIST_LIMIT, select: ROW_SELECT }),
            this.prisma.rating.aggregate({ where: { AND: base }, _count: true, _avg: { stars: true } }),
            this.prisma.rating.count({ where: { AND: [...base, ...ratingListWhere({ view: "low" })] } }),
            this.prisma.rating.count({ where: { AND: [...base, ...ratingListWhere({ view: "low-open" })] } }),
        ]);
        const canFollowUp = actorCan(actor, "work-requests.create") && (await this.links.get("maintenance", companyCode)) !== null;
        return {
            rows: rows.map(toRow),
            counts: { all: total._count, low, lowOpen },
            average: total._avg.stars === null ? null : Math.round(total._avg.stars * 10) / 10,
            canFollowUp,
            truncated: rows.length === LIST_LIMIT,
        };
    }

    // Average per technician / vendor (all time), for the staff and vendor lists
    async summary(companyCode: string, userId: string, { by }: RatingSummaryDto) {
        const actor = await this.scopes.actor(userId);
        const rows = await this.prisma.rating.findMany({
            where: { AND: [...this.base(companyCode, actor), by === "staff" ? { staff: { some: { staffId: { not: null } } } } : { vendorId: { not: null } }] },
            select: { stars: true, vendorId: true, vendorName: true, staff: { select: { staffId: true, staffName: true } } },
        });
        return averages(rows, (r) => (by === "staff" ? r.staff.filter((s) => s.staffId).map((s) => ({ id: s.staffId, name: s.staffName })) : [{ id: r.vendorId, name: r.vendorName ?? "" }]));
    }

    async handle(companyCode: string, userId: string, id: string, dto: HandleDto) {
        const actor = await this.scopes.actor(userId);
        const rating = await this.findLow(companyCode, actor, id);
        await this.prisma.$transaction(async (tx) => {
            await this.close(tx, rating.id, actor, dto.note);
            await this.log(tx, rating, `Handled the ${rating.stars}-star rating of ${rating.sourceCode}: ${dto.note}`);
        });
        return { ok: true };
    }

    // "Reopen": a new work request for the same place, in the resident's name
    async followUp(companyCode: string, userId: string, id: string, dto: FollowUpDto) {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, "work-requests.create")) throw new ForbiddenException("Opening a work request needs the work-requests.create permission");
        const maintenance = await this.links.get("maintenance", companyCode);
        if (!maintenance) throw new ConflictException("Your company doesn't have Asset & Maintenance — write what was done instead");
        const rating = await this.findLow(companyCode, actor, id);
        const resident = rating.residentId ? await this.prisma.resident.findUnique({ where: { id: rating.residentId }, select: { id: true, name: true, userId: true } }) : null;
        const unit = rating.unitId ? await this.prisma.unit.findUnique({ where: { id: rating.unitId }, select: { levelId: true } }) : null;

        const created = await withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const request = await maintenance.createWorkRequest(tx, {
                    companyId: rating.companyId,
                    title: dto.title,
                    description: dto.description,
                    buildingId: rating.buildingId,
                    levelId: unit?.levelId ?? null,
                    unitId: rating.unitId,
                    resident,
                    requesterName: rating.residentName,
                });
                await this.close(tx, rating.id, actor, null, request);
                await this.log(tx, rating, `Opened ${request.code} after the ${rating.stars}-star rating of ${rating.sourceCode}`);
                return request;
            }),
        );
        return { ok: true, workRequestId: created.id, requestNumber: created.code };
    }

    // Low ratings waiting for the office (home dashboard = /ratings?view=low-open)
    async lowOpen(companyCode: string, actor: Actor, take: number) {
        const where = { AND: [...this.base(companyCode, actor), ...ratingListWhere({ view: "low-open" })] };
        const [total, rows] = await Promise.all([this.prisma.rating.count({ where }), this.prisma.rating.findMany({ where, orderBy: { createdAt: "asc" }, take, select: ROW_SELECT })]);
        return { total, rows: rows.map(toRow) };
    }

    // Company + scope
    base(companyCode: string, actor: Actor): Prisma.RatingWhereInput[] {
        return [{ company: { code: companyCode } }, ratingScope(actor.scope)];
    }

    // ---------- Private ----------

    private async sources(companyCode: string): Promise<RatingJobs[]> {
        return this.registry.forModules(await this.subscriptions.activeModules(companyCode));
    }

    private residentOf(companyCode: string, userId: string) {
        return this.prisma.resident.findFirst({ where: { userId, company: { code: companyCode }, status: "ACTIVE" }, select: { id: true, name: true, companyId: true } });
    }

    // The alert email, or null: switched off, no address, or sending is off on this server
    private async alertFor(companyCode: string, job: RateableJob, dto: RateDto, residentName: string) {
        const s = await this.settings.getSetting(companyCode, "ratings");
        const to = s.buildingEmails.find((b) => b.buildingId === job.buildingId)?.email || s.defaultEmail;
        if (!s.lowRatingEmail || !to || !this.email.enabled) return null;
        const [company, general, building, unit] = await Promise.all([
            this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { name: true, phone: true } }),
            this.settings.getSetting(companyCode, "general"),
            this.prisma.building.findUniqueOrThrow({ where: { id: job.buildingId }, select: { name: true } }),
            job.unitId ? this.prisma.unit.findUnique({ where: { id: job.unitId }, select: { number: true } }) : null,
        ]);
        const doneBy = [...job.staff.map((x) => x.name), ...(job.vendor ? [job.vendor.name] : [])].join(", ") || "—";
        const text = lowRatingEmail({
            company: general.companyDisplayName || company.name,
            phone: company.phone,
            code: job.code,
            title: job.title,
            stars: dto.stars,
            comment: dto.comment || null,
            residentName,
            place: [building.name, unit?.number].filter(Boolean).join(" · "),
            doneBy,
        });
        return { buildingId: job.buildingId, type: "low-rating" as const, to, ...text, createdBy: null };
    }

    private async findLow(companyCode: string, actor: Actor, id: string) {
        const rating = await this.prisma.rating.findFirst({ where: { AND: [{ id }, ...this.base(companyCode, actor)] } });
        if (!rating) throw new NotFoundException("Rating not found");
        if (!isLow(rating.stars)) throw new ConflictException("Only ratings of 1 or 2 stars need an answer");
        return rating;
    }

    // Once only: a second click (or a second person) gets 409
    private async close(tx: Tx, id: string, actor: Actor, note: string | null, followUp?: { id: string; code: string }) {
        const done = await tx.rating.updateMany({
            where: { id, handledAt: null },
            data: { handledAt: new Date(), handledById: actor.userId, handledByName: actor.name, handleNote: note, followUpId: followUp?.id, followUpCode: followUp?.code },
        });
        if (done.count === 0) throw new ConflictException("This rating was already handled — reload the page");
    }

    private log(tx: Tx, r: { id: string; sourceCode: string; buildingId: string; unitId: string | null }, summary: string) {
        return this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.rating, entityId: r.id, entityCode: r.sourceCode, summary, places: [{ buildingId: r.buildingId, unitId: r.unitId }] });
    }
}
