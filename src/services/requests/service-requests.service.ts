/**
 * File: src/services/requests/service-requests.service.ts
 * Purpose: Service requests (Step 43, #25). Rules: service-rules.ts + service-request-status.ts.
 *          - residents (my-services.*, a login linked to an ACTIVE resident with an open stay) order for THEIR unit: services offered in
 *            their building (else 404), see their own requests (no office notes), cancel before the service's cut-off
 *          - the office (service-requests.*, scope: assigned = my buildings, own = assigned to my staff record) orders for a resident,
 *            approves / rejects, assigns a staff member or a vendor (vendors through the core ModuleLinks), starts, finishes (photos
 *            optional), cancels with a reason, marks a paid one as charged
 *          - NO OVERBOOKING: the order locks the Service row (FOR UPDATE), then counts the slot → 409 when it is full
 *          - status changes are conditional (status + updatedAt → 409); each writes a timeline event + ONE audit row
 *          - the price is copied on the request; a price change later never changes it
 *          - a DONE request can be rated by its resident (core RatingRegistry)
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException, type OnModuleInit } from "@nestjs/common";
import type { AuditChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { cancelProblem, windowLabel } from "../../common/slots/slot-rules.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import type { Prisma, Service, ServiceActorType, ServiceRequestEventType, ServiceRequestStatus } from "../../generated/prisma/client.js";
import { UnitRestrictionsService } from "../../locations/restrictions/unit-restrictions.service.js";
import { ModuleLinks } from "../../module-links/module-links.js";
import { NotificationService, type NoticeText } from "../../notifications/notification.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { RatingRegistry, type RateableJob, type RatingJobs } from "../../ratings/rating-registry.js";
import { SettingsService } from "../../settings/settings.service.js";
import { CatalogueService } from "../catalogue/catalogue.service.js";
import { SERVICE_CATEGORY_LABEL, type SlotsDto } from "../catalogue/service.schema.js";
import { plain, requestListWhere, requestScope, requireHome, residentHome, serviceClock, serviceScope, toDateCol, toNum, type Home, type ServiceClock } from "../service-scope.js";
import { orderProblem, slotFull, visitWindow } from "./service-rules.js";
import { canMoveServiceRequest, OPEN_REQUEST_STATUSES, RESIDENT_CANCELS, serviceRequestMoveError, USES_SLOT } from "./service-request-status.js";
import { MAX_REQUEST_PHOTO_BYTES, MAX_REQUEST_PHOTOS, type AssignDto, type ChargeDto, type DoneDto, type MyOrderDto, type NotesDto, type OfficeOrderDto, type ReasonDto, type RequestFilterDto } from "./service-request.schema.js";

type Tx = Prisma.TransactionClient;
type By = { type: ServiceActorType; id: string; name: string };

const LIST_LIMIT = 500;
const RESIDENT_PAST_DAYS = 180;

const ROW_INCLUDE = {
    service: { select: { code: true, category: true, requiresApproval: true, cancelCutoffHours: true } },
    building: { select: { name: true } },
    unit: { select: { number: true } },
    _count: { select: { photos: true } },
} satisfies Prisma.ServiceRequestInclude;
type Row = Prisma.ServiceRequestGetPayload<{ include: typeof ROW_INCLUDE }>;

// Office shape (money as numbers)
const toRow = ({ service, building, unit, _count, price, day, companyId: _c, ...r }: Row) => ({
    ...r,
    day: plain(day)!,
    price: toNum(price),
    serviceCode: service.code,
    category: service.category,
    buildingName: building.name,
    unitNumber: unit.number,
    photoCount: _count.photos,
});

// What a resident sees of their own request
const toMine = (r: Row, now: Date) => ({
    id: r.id,
    code: r.code,
    serviceId: r.serviceId,
    serviceName: r.serviceName,
    category: r.service.category,
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    status: r.status,
    notes: r.notes,
    carPlate: r.carPlate,
    parkingSpot: r.parkingSpot,
    price: toNum(r.price),
    assigneeName: r.assigneeName,
    reason: r.reason,
    doneNotes: r.doneNotes,
    completedAt: r.completedAt,
    unitNumber: r.unit.number,
    cancelCutoffHours: r.service.cancelCutoffHours,
    canCancel: RESIDENT_CANCELS.includes(r.status) && cancelProblem(r.startsAt, r.service.cancelCutoffHours, now, "request") === null,
});

type Order = { service: Service; home: Omit<Home, "unitNumber" | "buildingName"> & { unitNumber: string }; dto: MyOrderDto; officeNotes: string | null; by: By; clock: ServiceClock };

// What the resident hears (Step 44); null = nothing (the work has started)
function stepText(service: string, to: ServiceRequestStatus, note: string | null): NoticeText | null {
    const why = note ? `: ${note}` : "";
    const same = (title: string, titleAr: string, body: string, bodyAr = body): NoticeText => ({ title, titleAr, body, bodyAr });
    if (to === "APPROVED") return same("Service approved", "تمت الموافقة على الخدمة", service);
    if (to === "REJECTED") return same("Service not approved", "لم تتم الموافقة على الخدمة", `${service}${why}`);
    if (to === "SCHEDULED") return same("Service planned", "تم تحديد موعد الخدمة", `${service} — ${note} will come`, `${service} — سيحضر ${note}`);
    if (to === "DONE") return same("Service done", "اكتملت الخدمة", `${service}. Please tell us how it was.`, `${service}. يسعدنا أن تخبرنا برأيك.`);
    if (to === "CANCELLED") return same("Service cancelled by the office", "ألغى المكتب الخدمة", `${service}${why}`);
    return null;
}

@Injectable()
export class ServiceRequestsService implements RatingJobs, OnModuleInit {
    readonly source = "SERVICE_REQUEST" as const;
    readonly module = "services";

    constructor(
        private readonly prisma: PrismaService,
        private readonly catalogue: CatalogueService, // same module
        private readonly scopes: DataScopeService,
        private readonly audit: AuditService,
        private readonly settings: SettingsService,
        private readonly storage: StorageService,
        private readonly restrictions: UnitRestrictionsService, // core: overdue rent
        private readonly links: ModuleLinks, // core: the vendors of Asset & Maintenance
        private readonly ratings: RatingRegistry, // core: this module's jobs can be rated
        private readonly notifications: NotificationService, // core: the resident hears about each step (Step 44)
    ) { }

    onModuleInit() {
        this.ratings.register(this);
    }

    // ---------- Office: read ----------

    async findAll(companyCode: string, userId: string, filter: RequestFilterDto) {
        const actor = await this.scopes.actor(userId);
        const clock = await serviceClock(this.settings, companyCode);
        const base: Prisma.ServiceRequestWhereInput[] = [{ company: { code: companyCode } }, requestScope(actor.scope)];
        const count = (f: Partial<RequestFilterDto>) => this.prisma.serviceRequest.count({ where: { AND: [...base, ...requestListWhere(f, clock)] } });
        const soonestFirst = !!filter.view || !!filter.from;
        const [rows, toApprove, toAssign, today, upcoming, toCharge] = await Promise.all([
            this.prisma.serviceRequest.findMany({ where: { AND: [...base, ...requestListWhere(filter, clock)] }, orderBy: [{ startsAt: soonestFirst ? "asc" : "desc" }, { code: "asc" }], take: LIST_LIMIT, include: ROW_INCLUDE }),
            count({ view: "to-approve" }),
            count({ view: "to-assign" }),
            count({ view: "today" }),
            count({ view: "upcoming" }),
            count({ charged: "no" }),
        ]);
        return { rows: rows.map(toRow), counts: { toApprove, toAssign, today, upcoming, toCharge }, today: clock.today, truncated: rows.length === LIST_LIMIT };
    }

    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const row = await this.prisma.serviceRequest.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, requestScope(actor.scope)] },
            include: {
                ...ROW_INCLUDE,
                photos: { orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, uploadedByName: true, createdAt: true } },
                events: { orderBy: { at: "asc" }, select: { id: true, type: true, note: true, actorType: true, actorName: true, at: true } },
            },
        });
        if (!row) throw new NotFoundException("Service request not found");
        const { photos, events, ...rest } = row;
        const rating = await this.prisma.rating.findUnique({ where: { sourceType_sourceId: { sourceType: "SERVICE_REQUEST", sourceId: id } }, select: { stars: true, comment: true, createdAt: true } });
        return { ...toRow(rest), photos, events, rating };
    }

    // Who can do the work, what can be ordered, for whom
    // TODO: replace the big resident list with a search endpoint (async picker)
    async formOptions(companyCode: string, userId: string) {
        const { scope } = await this.scopes.actor(userId);
        const company = { code: companyCode };
        const inScope = scope.kind === "assigned" ? { buildingId: { in: scope.buildingIds } } : {};
        const maintenance = await this.links.get("maintenance", companyCode);
        const [staff, vendors, services, stays] = await Promise.all([
            this.prisma.staff.findMany({ where: { company, status: "ACTIVE", ...(scope.kind === "assigned" ? { buildings: { some: { id: { in: scope.buildingIds } } } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true, jobTitle: true } }),
            maintenance ? maintenance.vendors(companyCode) : [],
            this.prisma.service.findMany({ where: { AND: [{ company, status: "ACTIVE" }, serviceScope(scope)] }, orderBy: { name: "asc" }, select: { id: true, name: true, category: true, price: true, buildings: { select: { id: true } } } }),
            this.prisma.residentStay.findMany({ where: { company, ...inScope, movedOutOn: null, resident: { is: { status: "ACTIVE" } } }, orderBy: [{ unit: { number: "asc" } }, { residentName: "asc" }], select: { residentId: true, residentName: true, buildingId: true, unit: { select: { number: true } } } }),
        ]);
        return {
            staff,
            vendors,
            services: services.map(({ buildings, price, ...s }) => ({ ...s, price: toNum(price), buildingIds: buildings.map((b) => b.id) })),
            residents: stays.map((s) => ({ id: s.residentId!, name: s.residentName, unitNumber: s.unit.number, buildingId: s.buildingId })),
        };
    }

    // ---------- Office: write ----------

    async createForResident(companyCode: string, userId: string, dto: OfficeOrderDto) {
        const actor = await this.scopes.actor(userId);
        const service = await this.prisma.service.findFirst({ where: { AND: [{ id: dto.serviceId, company: { code: companyCode } }, serviceScope(actor.scope)] }, include: { buildings: { select: { id: true } } } });
        if (!service) throw new BadRequestException("Choose a service of the list");
        const stay = await this.prisma.residentStay.findFirst({
            where: { residentId: dto.residentId, companyId: service.companyId, movedOutOn: null, resident: { is: { status: "ACTIVE" } }, ...(actor.scope.kind === "assigned" ? { buildingId: { in: actor.scope.buildingIds } } : {}) },
            select: { type: true, residentName: true, buildingId: true, unit: { select: { id: true, number: true } } },
        });
        if (!stay) throw new BadRequestException("This resident doesn't live in a unit now");
        const { buildings, ...row } = service;
        if (buildings.length && !buildings.some((b) => b.id === stay.buildingId)) throw new BadRequestException(`${service.name} isn't offered in this resident's building`);
        return this.order({
            service: row,
            home: { residentId: dto.residentId, name: stay.residentName, type: stay.type, companyId: service.companyId, unitId: stay.unit.id, unitNumber: stay.unit.number, buildingId: stay.buildingId },
            dto,
            officeNotes: dto.officeNotes || null,
            by: office(actor),
            clock: await serviceClock(this.settings, companyCode),
        });
    }

    approve(companyCode: string, userId: string, id: string) {
        return this.decide(companyCode, userId, id, "APPROVED", "APPROVED", null, {});
    }

    reject(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        return this.decide(companyCode, userId, id, "REJECTED", "REJECTED", dto.reason, { reason: dto.reason, closedAt: new Date() });
    }

    cancel(companyCode: string, userId: string, id: string, dto: ReasonDto) {
        return this.decide(companyCode, userId, id, "CANCELLED", "CANCELLED", dto.reason, { reason: dto.reason, closedAt: new Date() });
    }

    // A staff member or a vendor; again while SCHEDULED = someone else does it
    async assign(companyCode: string, userId: string, id: string, dto: AssignDto) {
        let who: { staffId: string | null; vendorId: string | null; assigneeName: string };
        if (dto.staffId) {
            const staff = await this.prisma.staff.findFirst({ where: { id: dto.staffId, company: { code: companyCode }, status: "ACTIVE" }, select: { id: true, name: true } });
            if (!staff) throw new BadRequestException("Choose an active staff member");
            who = { staffId: staff.id, vendorId: null, assigneeName: staff.name };
        } else {
            const vendors = (await (await this.links.get("maintenance", companyCode))?.vendors(companyCode)) ?? [];
            const vendor = vendors.find((v) => v.id === dto.vendorId);
            if (!vendor) throw new BadRequestException("Choose an active vendor");
            who = { staffId: null, vendorId: vendor.id, assigneeName: vendor.name };
        }
        return this.move(companyCode, userId, id, "SCHEDULED", "ASSIGNED", who.assigneeName, who, "ASSIGN");
    }

    start(companyCode: string, userId: string, id: string) {
        return this.move(companyCode, userId, id, "IN_PROGRESS", "STARTED", null, { startedAt: new Date() });
    }

    done(companyCode: string, userId: string, id: string, dto: DoneDto) {
        const now = new Date();
        return this.move(companyCode, userId, id, "DONE", "DONE", dto.notes || null, { completedAt: now, closedAt: now, doneNotes: dto.notes || null });
    }

    async updateNotes(companyCode: string, userId: string, id: string, dto: NotesDto) {
        const { current } = await this.load(companyCode, userId, id);
        const officeNotes = dto.officeNotes || null;
        if (current.officeNotes === officeNotes) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { officeNotes });
            await this.log(tx, current, "UPDATE", `${current.code}: office notes edited`, { officeNotes: { from: current.officeNotes, to: officeNotes } });
        });
        return { ok: true };
    }

    // "Charged" = the amount is on the resident's bill (recorded only — no payment in the platform yet)
    async charge(companyCode: string, userId: string, id: string, dto: ChargeDto) {
        const { actor, current } = await this.load(companyCode, userId, id);
        if (current.price === null) throw new BadRequestException("This is a free service");
        if (dto.charged && current.status !== "DONE") throw new ConflictException("Only a finished request can be charged");
        if (current.charged === dto.charged) return { ok: true };
        const price = `QAR ${toNum(current.price)!.toFixed(2)}`;
        const text = dto.charged ? `${price} charged` : `${price} not charged any more`;
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { charged: dto.charged, chargedAt: dto.charged ? new Date() : null, chargedByName: dto.charged ? actor.name : null });
            await this.event(tx, current, "CHARGED", office(actor), text);
            await this.log(tx, current, "UPDATE", `${current.code}: ${text}`, { charged: { from: current.charged, to: dto.charged } });
        });
        return { ok: true };
    }

    // ---------- Photos of the finished work ----------

    async addPhotos(companyCode: string, userId: string, id: string, files: UploadedFile[]) {
        const { actor, current } = await this.load(companyCode, userId, id);
        if (current.status !== "IN_PROGRESS" && current.status !== "DONE") throw new ConflictException("Photos can be added once the work has started");
        const existing = await this.prisma.serviceRequestPhoto.count({ where: { requestId: id } });
        const checked = checkUploads(files, { accepted: ["image"], maxBytes: { image: MAX_REQUEST_PHOTO_BYTES }, maxCount: MAX_REQUEST_PHOTOS, existing, noun: "photo", countLabel: "photos per request" });
        await withSavedUploads(this.storage, `service-requests/${current.companyId}`, checked, (stored) =>
            this.prisma.$transaction(async (tx) => {
                await tx.serviceRequestPhoto.createMany({
                    data: checked.map(({ file, type, fileName }, i) => ({ companyId: current.companyId, requestId: id, fileName, storedName: stored[i], mimeType: type.mime, size: file.size, uploadedById: actor.userId, uploadedByName: actor.name })),
                });
                await this.log(tx, current, "UPDATE", `${current.code}: added ${checked.length} photo(s)`, { photos: { from: null, to: checked.map((c) => c.fileName).join(", ") } });
            }),
        );
        return { ok: true, count: checked.length };
    }

    async removePhoto(companyCode: string, userId: string, id: string, photoId: string) {
        const { current } = await this.load(companyCode, userId, id);
        const photo = await this.photo(id, photoId);
        await this.prisma.$transaction(async (tx) => {
            await tx.serviceRequestPhoto.delete({ where: { id: photoId } });
            await this.log(tx, current, "UPDATE", `${current.code}: removed photo ${photo.fileName}`, { photos: { from: photo.fileName, to: null } });
        });
        await this.storage.removeQuietly([photo.storedName]);
        return { ok: true };
    }

    async readPhoto(companyCode: string, userId: string, id: string, photoId: string) {
        await this.load(companyCode, userId, id);
        const photo = await this.photo(id, photoId);
        return { bytes: await this.storage.read(photo.storedName), mimeType: photo.mimeType, fileName: photo.fileName };
    }

    // ---------- Resident (my-services.*) ----------

    // My requests: open ones + the last 180 days. Not a resident login → empty, not an error
    async mine(companyCode: string, userId: string) {
        const me = await residentHome(this.prisma, companyCode, userId);
        if (!me) return { resident: false, unitNumber: null, buildingName: null, blockedReason: null, requests: [] };
        const now = new Date();
        const [rows, blockedReason] = await Promise.all([
            this.prisma.serviceRequest.findMany({
                where: { companyId: me.companyId, residentId: me.residentId, OR: [{ closedAt: null }, { startsAt: { gte: new Date(now.getTime() - RESIDENT_PAST_DAYS * 86_400_000) } }] },
                orderBy: { startsAt: "desc" },
                include: ROW_INCLUDE,
            }),
            this.arrearsReason(companyCode, me.unitId),
        ]);
        return { resident: true, unitNumber: me.unitNumber, buildingName: me.buildingName, blockedReason, requests: rows.map((r) => toMine(r, now)) };
    }

    // ACTIVE services offered in my building
    async myCatalogue(companyCode: string, userId: string) {
        const me = await residentHome(this.prisma, companyCode, userId);
        if (!me) return { resident: false, services: [] };
        const rows = await this.prisma.service.findMany({ where: this.offered(me), orderBy: [{ category: "asc" }, { name: "asc" }] });
        return {
            resident: true,
            services: rows.map((s) => ({
                id: s.id,
                name: s.name,
                nameAr: s.nameAr,
                category: s.category,
                description: s.description,
                price: toNum(s.price),
                durationMinutes: s.durationMinutes,
                openingHours: s.openingHours,
                minNoticeHours: s.minNoticeHours,
                maxAdvanceDays: s.maxAdvanceDays,
                cancelCutoffHours: s.cancelCutoffHours,
                requiresApproval: s.requiresApproval,
                hasImage: !!s.imageStored,
                canOrder: s.allowedTypes.includes(me.type),
            })),
        };
    }

    async mySlots(companyCode: string, userId: string, serviceId: string, dto: SlotsDto) {
        const me = await requireHome(this.prisma, companyCode, userId);
        return this.catalogue.slotsOf(companyCode, await this.myService(me, serviceId), dto);
    }

    async myImage(companyCode: string, userId: string, serviceId: string) {
        const me = await requireHome(this.prisma, companyCode, userId);
        return this.catalogue.imageOf(await this.myService(me, serviceId));
    }

    async orderMine(companyCode: string, userId: string, dto: MyOrderDto) {
        const me = await requireHome(this.prisma, companyCode, userId);
        const service = await this.myService(me, dto.serviceId);
        return this.order({ service, home: me, dto, officeNotes: null, by: { type: "RESIDENT", id: userId, name: me.name }, clock: await serviceClock(this.settings, companyCode) });
    }

    async cancelMine(companyCode: string, userId: string, id: string) {
        const me = await requireHome(this.prisma, companyCode, userId);
        const current = await this.prisma.serviceRequest.findFirst({ where: { id, companyId: me.companyId, residentId: me.residentId }, include: ROW_INCLUDE });
        if (!current) throw new NotFoundException("Service request not found");
        if (!RESIDENT_CANCELS.includes(current.status)) throw new ConflictException(current.status === "IN_PROGRESS" ? "The work has already started — please call the office" : serviceRequestMoveError(current.code, current.status, "CANCELLED"));
        const problem = cancelProblem(current.startsAt, current.service.cancelCutoffHours, new Date(), "request");
        if (problem) throw new ConflictException(problem);
        const reason = "Cancelled by the resident";
        await this.prisma.$transaction(async (tx) => {
            const now = new Date();
            await this.claim(tx, current, { status: "CANCELLED", closedAt: now, reason, decidedById: userId, decidedByName: me.name, decidedAt: now });
            await this.event(tx, current, "CANCELLED", { type: "RESIDENT", id: userId, name: me.name }, null);
            await this.log(tx, current, "STATUS_CHANGE", `${current.code}: ${me.name} (resident) cancelled ${current.serviceName}`, { status: { from: current.status, to: "CANCELLED" } });
        });
        return { ok: true };
    }

    // ---------- Dashboard (the list's own views) ----------

    async dashboardList(companyCode: string, actor: Actor, view: "to-approve" | "to-assign" | "today", take: number) {
        const clock = await serviceClock(this.settings, companyCode);
        const where = { AND: [{ company: { code: companyCode } }, requestScope(actor.scope), ...requestListWhere({ view }, clock)] };
        const [total, rows] = await Promise.all([this.prisma.serviceRequest.count({ where }), this.prisma.serviceRequest.findMany({ where, orderBy: { startsAt: "asc" }, take, include: ROW_INCLUDE })]);
        return { total, rows: rows.map(toRow) };
    }

    async myNext(companyCode: string, userId: string, take: number) {
        const mine = await this.mine(companyCode, userId);
        if (!mine.resident) return undefined;
        const open = mine.requests.filter((r) => OPEN_REQUEST_STATUSES.includes(r.status)).reverse();
        return { total: open.length, rows: open.slice(0, take) };
    }

    // ---------- RatingRegistry ----------

    async find(companyId: string, id: string) {
        const r = await this.prisma.serviceRequest.findFirst({ where: { id, companyId }, include: JOB_INCLUDE });
        return r && toJob(r);
    }

    async doneSince(companyId: string, residentId: string, since: Date) {
        return (await this.prisma.serviceRequest.findMany({ where: { companyId, residentId, status: "DONE", completedAt: { gte: since } }, include: JOB_INCLUDE })).map(toJob);
    }

    // ---------- The one order writer ----------

    private async order({ service, home, dto, officeNotes, by, clock }: Order) {
        const window = visitWindow(service, dto, clock.tz);
        if ("error" in window) throw new BadRequestException(window.error);
        const carPlate = service.category === "CAR_WASH" ? dto.carPlate || null : null;
        const parkingSpot = service.category === "CAR_WASH" ? dto.parkingSpot || null : null;
        const companyCode = (await this.prisma.company.findUniqueOrThrow({ where: { id: home.companyId }, select: { code: true } })).code;
        const arrearsReason = await this.arrearsReason(companyCode, home.unitId);
        const problem = orderProblem({ service, window, residentType: home.type, arrearsReason, carPlate, parkingSpot, now: clock.now, today: clock.today });
        if (problem) throw new BadRequestException(problem);

        const status: ServiceRequestStatus = by.type === "RESIDENT" && service.requiresApproval ? "REQUESTED" : "APPROVED";
        const label = windowLabel(window, clock.tz);
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                // THE concurrency guard: orders of one service are checked one after the other
                await tx.$queryRaw`SELECT id FROM "Service" WHERE id = ${service.id} FOR UPDATE`;
                const taken = await tx.serviceRequest.findMany({ where: { serviceId: service.id, status: { in: USES_SLOT }, startsAt: { lt: window.endsAt }, endsAt: { gt: window.startsAt } }, select: { startsAt: true, endsAt: true } });
                if (slotFull(service.capacity, window, taken)) throw new ConflictException("This time is fully booked — choose another time");
                const [last] = await tx.$queryRaw<{ n: number | null }[]>`SELECT max(CAST(substring("code" from 5) AS integer)) AS n FROM "ServiceRequest" WHERE "companyId" = ${home.companyId}`;
                const created = await tx.serviceRequest.create({
                    data: {
                        companyId: home.companyId,
                        code: nextCode("SRV-", 6, last?.n ? [`SRV-${last.n}`] : []),
                        serviceId: service.id,
                        serviceName: service.name,
                        buildingId: home.buildingId,
                        unitId: home.unitId,
                        residentId: home.residentId,
                        residentName: home.name,
                        startsAt: window.startsAt,
                        endsAt: window.endsAt,
                        day: toDateCol(window.date),
                        status,
                        notes: dto.notes || null,
                        officeNotes,
                        carPlate,
                        parkingSpot,
                        price: service.price,
                        source: by.type,
                        createdById: by.id,
                        createdByName: by.name,
                    },
                });
                await this.event(tx, created, "CREATED", by, status === "REQUESTED" ? "Waiting for approval" : null);
                const who = by.type === "RESIDENT" ? `${by.name} (resident)` : `${by.name} for ${home.name}`;
                await this.log(tx, created, "CREATE", `${created.code}: ${who} ordered ${service.name} ${label} (${home.unitNumber})${status === "REQUESTED" ? " — waiting for approval" : ""}`, { status: { from: null, to: status }, time: { from: null, to: label } });
                return { ok: true, id: created.id, code: created.code, status };
            }),
        );
    }

    // ---------- Private ----------

    private decide(companyCode: string, userId: string, id: string, to: ServiceRequestStatus, type: ServiceRequestEventType, note: string | null, data: Prisma.ServiceRequestUncheckedUpdateManyInput) {
        return this.move(companyCode, userId, id, to, type, note, data, to === "REJECTED" ? "REJECT" : "STATUS_CHANGE", true);
    }

    // One step of the flow: conditional update + timeline + ONE audit row
    private async move(
        companyCode: string,
        userId: string,
        id: string,
        to: ServiceRequestStatus,
        type: ServiceRequestEventType,
        note: string | null,
        data: Prisma.ServiceRequestUncheckedUpdateManyInput,
        action: "STATUS_CHANGE" | "ASSIGN" | "REJECT" = "STATUS_CHANGE",
        decision = false,
    ) {
        const { actor, current } = await this.load(companyCode, userId, id);
        if (!canMoveServiceRequest(current.status, to)) throw new ConflictException(serviceRequestMoveError(current.code, current.status, to));
        const by = office(actor);
        const verb: Record<string, string> = { APPROVED: "approved", REJECTED: "rejected", SCHEDULED: "assigned to", IN_PROGRESS: "started", DONE: "done", CANCELLED: "cancelled" };
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, current, { ...data, status: to, ...(decision ? { decidedById: by.id, decidedByName: by.name, decidedAt: new Date() } : {}) });
            await this.event(tx, current, type, by, note);
            await this.log(tx, current, action, `${current.code}: ${verb[to]}${to === "SCHEDULED" ? ` ${note}` : ` — ${current.serviceName} of ${current.residentName}${note ? ` — ${note}` : ""}`}`, {
                status: { from: current.status, to },
                ...(to === "SCHEDULED" ? { assignee: { from: current.assigneeName, to: note } } : {}),
            });
            const text = stepText(current.serviceName, to, note);
            if (text && current.residentId) {
                // Assigned to somebody else = told again (the name is in the key)
                await this.notifications.notify(tx, { companyId: current.companyId, type: "service-status", to: { residentId: current.residentId }, text, href: "/my-services", related: { type: "ServiceRequest", id }, dedupeKey: `service:${id}:${to}${to === "SCHEDULED" ? `:${note}` : ""}` });
            }
        });
        return { ok: true };
    }

    private async load(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.prisma.serviceRequest.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, requestScope(actor.scope)] } });
        if (!current) throw new NotFoundException("Service request not found");
        return { actor, current };
    }

    private async photo(requestId: string, id: string) {
        const photo = await this.prisma.serviceRequestPhoto.findFirst({ where: { id, requestId } });
        if (!photo) throw new NotFoundException("Photo not found");
        return photo;
    }

    private offered = (me: Pick<Home, "companyId" | "buildingId">): Prisma.ServiceWhereInput => ({ companyId: me.companyId, status: "ACTIVE", OR: [{ buildings: { none: {} } }, { buildings: { some: { id: me.buildingId } } }] });

    private async myService(me: Home, id: string) {
        const s = await this.prisma.service.findFirst({ where: { AND: [{ id }, this.offered(me)] } });
        if (!s) throw new NotFoundException("Service not found");
        return s;
    }

    // Setting "services": units with overdue rent can't order (the core ARREARS rows; the text has no amounts)
    private async arrearsReason(companyCode: string, unitId: string) {
        const { blockOnArrears } = await this.settings.getSetting(companyCode, "services");
        return blockOnArrears ? this.restrictions.arrearsReason(unitId) : null;
    }

    private async claim(tx: Tx, current: { id: string; status: ServiceRequestStatus; updatedAt: Date }, data: Prisma.ServiceRequestUncheckedUpdateManyInput) {
        const done = await tx.serviceRequest.updateMany({ where: { id: current.id, status: current.status, updatedAt: current.updatedAt }, data });
        if (done.count === 0) throw new ConflictException("This request was changed meanwhile — reload the page");
    }

    private event(tx: Tx, r: { id: string; companyId: string }, type: ServiceRequestEventType, by: By, note: string | null) {
        return tx.serviceRequestEvent.create({ data: { companyId: r.companyId, requestId: r.id, type, note, actorType: by.type, actorId: by.id, actorName: by.name } });
    }

    private log(tx: Tx, r: { id: string; code: string; buildingId: string; unitId: string }, action: "CREATE" | "UPDATE" | "STATUS_CHANGE" | "ASSIGN" | "REJECT", summary: string, changes: AuditChanges) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.serviceRequest, entityId: r.id, entityCode: r.code, summary, changes, places: [{ buildingId: r.buildingId, unitId: r.unitId }] });
    }
}

const office = (actor: Actor): By => ({ type: "OFFICE", id: actor.userId, name: actor.name });

const JOB_INCLUDE = { service: { select: { category: true } }, staff: { select: { id: true, name: true } } } satisfies Prisma.ServiceRequestInclude;

const toJob = (r: Prisma.ServiceRequestGetPayload<{ include: typeof JOB_INCLUDE }>): RateableJob => ({
    id: r.id,
    code: r.code,
    title: r.serviceName,
    doneAt: r.status === "DONE" ? r.completedAt : null,
    buildingId: r.buildingId,
    unitId: r.unitId,
    residentId: r.residentId,
    staff: r.staff ? [r.staff] : [],
    vendor: r.vendorId ? { id: r.vendorId, name: r.assigneeName ?? "" } : null,
    category: { id: null, name: SERVICE_CATEGORY_LABEL[r.service.category] },
    service: { id: r.serviceId, name: r.serviceName },
});
