/**
 * File: src/maintenance/defects/defects.service.ts
 * Purpose: Defects after handover (Step 36, DLP tracking, Maintenance module). Every read and write goes through the
 *          defect data scope (defect-scope.ts: all / assigned buildings / own = recorded or reported by me → 404 outside).
 *          Rules:
 *          - number DEF-000001 (withCodeRetry); place via UnitsService.assertPlace (+ "assigned" buildings, 400); category
 *            of type DEFECT (400); reporter: STAFF (a staff record of the company, default = mine), RESIDENT (a resident of
 *            the company, 400) or INSPECTION (a typed name); reported date not in the future (400)
 *          - eligibility (defect-rules.ts, THE rule) is computed on create / edit and shown live; the office decides
 *            (assess, defects.approve): a decision against the rule — or a period the rule didn't match — needs a reason
 *            of ≥ 10 characters (400) and is written in the audit row ("override")
 *          - flow from defect-status.ts; every status change is conditional (status + updatedAt → 409)
 *          - send (ELIGIBLE → SENT): contractor = the period's vendor, target date = given (not in the past) or today +
 *            the severity's days (setting "defects")
 *          - joint inspection (SENT / INSPECTED / REOPENED): RECTIFY → INSPECTED (+ new target date), NOT_LIABLE →
 *            NOT_ELIGIBLE (needs defects.approve, 403)
 *          - rectified (setting: a joint inspection first, 400) → verify & close / reopen (new target date)
 *          - convert (defects.approve + work-orders.create, 403): NOT_ELIGIBLE, or a back-charge from SENT / INSPECTED /
 *            REOPENED (reason ≥ 10, 400); WorkOrdersService.create in ONE transaction with the link (a second convert → 409)
 *          - details / place / reported date change only before sending (409); place / date only while REPORTED (409)
 *          - photos: at most 20, 5 MB, JPG / PNG / WebP by the bytes (core uploads.ts); not on a final defect (409);
 *            a defect from a work request also shows the request's photos (read-only)
 *          - delete only REPORTED / CANCELLED and not from a request (409); stored photos removed after the commit
 *          - timeline (DefectActivity) + ONE audit row per change, same transaction, places = building / level / unit
 *          TODO (Email step): send the defect notice to the contractor; reminders before the target date.
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { DefectActivityType, DefectPhotoKind, DefectStatus, Prisma } from "../../generated/prisma/client.js";
import { withNameLabel, withPlaceLabel, type PlaceIds } from "../../audit/audit-labels.js";
import { diffChanges, type AuditChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { dayText } from "../dlp-periods/dlp-rules.js";
import { DlpPeriodsService } from "../dlp-periods/dlp-periods.service.js";
import { WorkOrdersService } from "../work-orders/work-orders.service.js";
import { defaultTargetDate, eligibility, isDefectOverdue, type EligibilityResult } from "./defect-rules.js";
import { defectListWhere, defectScopeFilter } from "./defect-scope.js";
import {
    hasReason,
    MAX_DEFECT_PHOTO_BYTES,
    MAX_DEFECT_PHOTOS,
    type AssessDto,
    type CancelDto,
    type ConvertDefectDto,
    type DefectCommentDto,
    type DefectDto,
    type DefectFilterDto,
    type DefectFromRequestDto,
    type EligibilityQueryDto,
    type InspectionDto,
    type OptionalNoteDto,
    type ReopenDto,
    type SendDto,
} from "./defect.schema.js";
import { ASSESSMENT_STATUSES, canMoveDefect, CONTRACTOR_STATUSES, DEFECT_STATUS_LABEL, defectMoveError, FINAL_DEFECT_STATUSES, isBackCharge } from "./defect-status.js";

// Names read back for list and detail
const LIST_INCLUDE = {
    category: { select: { name: true, color: true } },
    building: { select: { code: true, name: true } },
    level: { select: { code: true, name: true } },
    unit: { select: { number: true } },
    vendor: { select: { id: true, vendorCode: true, name: true } },
    dlpPeriod: { select: { id: true, code: true, endDate: true, vendor: { select: { name: true } } } },
    workOrder: { select: { id: true, woNumber: true, status: true } },
    request: { select: { id: true, requestNumber: true } },
    _count: { select: { photos: true, inspections: true } },
} satisfies Prisma.DefectInclude;

// Photos on the detail page (the file itself comes from GET /defects/:id/photos/:photoId)
const PHOTO_SELECT = { id: true, kind: true, inspectionId: true, fileName: true, mimeType: true, size: true, uploadedById: true, uploadedByName: true, createdAt: true } satisfies Prisma.DefectPhotoSelect;

// The defect as it is now (rules, messages, conditional updates) — no relations: one query, safe anywhere
const CURRENT_SELECT = {
    id: true,
    companyId: true,
    defectNumber: true,
    title: true,
    description: true,
    categoryId: true,
    severity: true,
    status: true,
    buildingId: true,
    levelId: true,
    unitId: true,
    source: true,
    reporterStaffId: true,
    reporterResidentId: true,
    reporterName: true,
    reportedOn: true,
    eligible: true,
    dlpPeriodId: true,
    vendorId: true,
    targetDate: true,
    workOrderId: true,
    updatedAt: true,
} satisfies Prisma.DefectSelect;
type CurrentDefect = Prisma.DefectGetPayload<{ select: typeof CURRENT_SELECT }>;

// A new defect as the create needs it (from the form or from a work request)
type NewDefect = DefectFromRequestDto & {
    source: "STAFF" | "RESIDENT" | "INSPECTION";
    reporterStaffId: string | null;
    reporterResidentId: string | null;
    reporterName: string;
    reportedOn: Date;
};

// Runs inside the create's transaction (WorkRequestsService: link + mark the request CONVERTED)
export type AfterDefectCreate = (tx: Prisma.TransactionClient, created: { id: string; defectNumber: string }) => Promise<void>;

const toDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
// The record's place (fits both the audit "places" and the eligibility rule)
const placeOf = (d: { buildingId: string; levelId: string | null; unitId: string | null }): PlaceIds & { buildingId: string } => ({ buildingId: d.buildingId, levelId: d.levelId, unitId: d.unitId });

@Injectable()
export class DefectsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core: place rules
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: company today + "defects" setting
        private readonly storage: StorageService, // core: photo files
        private readonly audit: AuditService, // core audit log
        private readonly periods: DlpPeriodsService, // same module: the building's periods (eligibility)
        private readonly workOrders: WorkOrdersService, // same module: convert
    ) { }

    // ---------- Read ----------

    async findAll(companyCode: string, userId: string, filter: DefectFilterDto) {
        const actor = await this.scopes.actor(userId);
        const today = await this.settings.companyToday(companyCode);
        const rows = await this.prisma.defect.findMany({
            where: { AND: [{ company: { code: companyCode } }, defectScopeFilter(actor.scope), ...defectListWhere(filter, today)] },
            orderBy: { defectNumber: "desc" },
            include: LIST_INCLUDE,
        });
        return rows.map((r) => flatten(r, today));
    }

    // One defect with inspections, photos, timeline and — before sending — the rule's live answer + the building's periods
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const today = await this.settings.companyToday(companyCode);
        const row = await this.prisma.defect.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, defectScopeFilter(actor.scope)] },
            include: {
                ...LIST_INCLUDE,
                photos: { orderBy: { createdAt: "asc" }, select: PHOTO_SELECT },
                inspections: { orderBy: [{ inspectedOn: "asc" }, { createdAt: "asc" }] },
                activity: { orderBy: { createdAt: "asc" }, select: { id: true, type: true, message: true, actorName: true, createdAt: true } },
                // From a work request → its photos too (read-only, "From request")
                request: { select: { id: true, requestNumber: true, requesterName: true, photos: { orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } } } },
            },
        });
        if (!row) throw new NotFoundException("Defect not found");

        // Before sending: what the rule says now, and every period of the building (the office may pick one)
        let check: { eligible: boolean; reason: string; matchingIds: string[]; periods: unknown[] } | null = null;
        if (ASSESSMENT_STATUSES.includes(row.status)) {
            const candidates = await this.periods.candidatesFor(this.prisma, row.companyId, row.buildingId);
            const rule = eligibility(placeOf(row), row.reportedOn, candidates);
            check = {
                eligible: rule.eligible,
                reason: rule.reason,
                matchingIds: rule.periods.map((p) => p.id),
                periods: candidates.map((p) => ({ id: p.id, code: p.code, vendorName: p.vendorName, handoverDate: p.handoverDate, endDate: p.endDate, status: p.status })),
            };
        }
        const { photos, inspections, activity, ...rest } = row;
        return {
            ...flatten(rest, today),
            photos,
            inspections: inspections.map((i) => ({ ...i, photoIds: photos.filter((p) => p.inspectionId === i.id).map((p) => p.id) })),
            activity,
            requestPhotos: row.request?.photos ?? [],
            eligibilityCheck: check,
        };
    }

    // Lists for the form: places in reach, DEFECT categories, staff + residents (reporter), the "defects" setting
    // TODO: replace big lists in form-options with search endpoints (async pickers)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const allowed = await this.allowedBuildingIds(actor);
        const company = { company: { code: companyCode } };
        const inBuildings = allowed ? { buildingId: { in: allowed } } : {};
        const [buildings, levels, units, categories, staff, residents, setting] = await Promise.all([
            this.prisma.building.findMany({ where: { ...company, ...(allowed ? { id: { in: allowed } } : {}) }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
            this.prisma.level.findMany({ where: { ...company, ...inBuildings }, orderBy: { sortOrder: "desc" }, select: { id: true, buildingId: true, code: true, name: true, sortOrder: true } }),
            this.prisma.unit.findMany({ where: { ...company, ...inBuildings }, orderBy: { number: "asc" }, select: { id: true, buildingId: true, levelId: true, number: true, category: true, type: true } }),
            this.prisma.category.findMany({ where: { ...company, type: "DEFECT" }, orderBy: { name: "asc" }, select: { id: true, name: true, color: true } }),
            this.prisma.staff.findMany({ where: { ...company, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, name: true, employeeId: true } }),
            this.prisma.resident.findMany({ where: { ...company, ...inBuildings, status: { in: ["ACTIVE", "PENDING"] } }, orderBy: { name: "asc" }, select: { id: true, name: true, buildingId: true, unitId: true } }),
            this.settings.getSetting(companyCode, "defects"),
        ]);
        return { buildings, levels, units, categories, staff, residents, myStaffId: actor.staffId, targetDays: setting.targetDays, requireInspectionBeforeRectified: setting.requireInspectionBeforeRectified };
    }

    // The rule's answer for the form (place + reported date)
    async eligibilityPreview(companyCode: string, userId: string, q: EligibilityQueryDto) {
        const actor = await this.scopes.actor(userId);
        const place = await this.assertPlace(companyCode, actor, q);
        const rule = await this.ruleFor(place.companyId, place, toDate(q.reportedOn));
        return { eligible: rule.eligible, reason: rule.reason, periods: rule.periods.map((p) => ({ id: p.id, code: p.code, vendorName: p.vendorName, endDate: p.endDate })) };
    }

    // The rule for a place on a date (also used by WorkRequestsService: "Convert to defect" when covered)
    async ruleFor(companyId: string, place: { buildingId: string; levelId?: string | null; unitId?: string | null }, reportedOn: Date): Promise<EligibilityResult> {
        return eligibility(place, reportedOn, await this.periods.candidatesFor(this.prisma, companyId, place.buildingId));
    }

    // The company's calendar day of an instant (time zone of the General settings) — e.g. the day a request was sent
    companyDay(companyCode: string, at: Date): Promise<Date> {
        return this.settings.companyToday(companyCode, at);
    }

    // ---------- Create / edit ----------

    // New defect (REPORTED) from the form
    async create(companyCode: string, userId: string, dto: DefectDto) {
        const actor = await this.scopes.actor(userId);
        const reporter = await this.resolveReporter(companyCode, actor, dto);
        return this.createDefect(companyCode, actor, { ...dto, ...reporter, source: dto.source, reportedOn: toDate(dto.reportedOn) });
    }

    // New defect from a work request (WorkRequestsService.convertToDefect): reporter and date come from the request
    async createFromRequest(companyCode: string, userId: string, dto: DefectFromRequestDto, from: Omit<NewDefect, keyof DefectFromRequestDto>, afterCreate: AfterDefectCreate) {
        const actor = await this.scopes.actor(userId);
        return this.createDefect(companyCode, actor, { ...dto, ...from }, afterCreate);
    }

    // Edits the details before it is sent; place and reported date only while REPORTED (they decide eligibility)
    async update(companyCode: string, userId: string, id: string, dto: DefectDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (!ASSESSMENT_STATUSES.includes(current.status)) throw new ConflictException(`${current.defectNumber} can only be edited before it is sent to the contractor`);
        const place = await this.assertPlace(companyCode, actor, dto);
        const reportedOn = toDate(dto.reportedOn);
        const placeChanged = place.buildingId !== current.buildingId || place.levelId !== current.levelId || place.unitId !== current.unitId;
        if (current.status !== "REPORTED" && (placeChanged || iso(reportedOn) !== iso(current.reportedOn))) {
            throw new ConflictException(`${current.defectNumber} is already assessed — its place and reported date can't change`);
        }
        await this.assertNotFuture(companyCode, reportedOn);
        await this.assertCategory(companyCode, dto.categoryId);
        const reporter = await this.resolveReporter(companyCode, actor, dto);
        const rule = current.status === "REPORTED" ? await this.ruleFor(current.companyId, place, reportedOn) : null;

        const data = { title: dto.title, description: dto.description, categoryId: dto.categoryId || null, severity: dto.severity, source: dto.source, ...reporter };
        const changes = diffChanges(
            { ...current, reportedOn: iso(current.reportedOn) },
            { ...data, buildingId: place.buildingId, levelId: place.levelId, unitId: place.unitId, reportedOn: iso(reportedOn) },
            ["title", "description", "categoryId", "severity", "source", "reporterName", "buildingId", "levelId", "unitId", "reportedOn"],
        );
        await withPlaceLabel(this.prisma, changes, placeOf(current), place);
        await withNameLabel(changes, "categoryId", "category", async (cid) => (await this.prisma.category.findUnique({ where: { id: cid }, select: { name: true } }))?.name);
        if (!Object.keys(changes).length) return { ok: true };

        await this.prisma.$transaction(async (tx) => {
            const changed = await tx.defect.updateMany({
                where: { id, status: current.status, updatedAt: current.updatedAt },
                data: { ...data, buildingId: place.buildingId, levelId: place.levelId, unitId: place.unitId, reportedOn, ...(rule ? { ruleEligible: rule.eligible, ruleReason: rule.reason } : {}) },
            });
            if (changed.count !== 1) throw new ConflictException(`${current.defectNumber} was just changed by someone else — reload and try again`);
            await this.log(tx, current, actor, "UPDATED", `Edited: ${Object.keys(changes).join(", ")}`);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.defect,
                entityId: id,
                entityCode: current.defectNumber,
                summary: `Edited defect ${current.defectNumber}`,
                changes,
                places: [placeOf(current), place], // a move shows on both places
            });
        });
        return { ok: true };
    }

    // ---------- Flow ----------

    // The office's decision (defects.approve). Against the rule → reason required + "override" in the audit row.
    async assess(companyCode: string, userId: string, id: string, dto: AssessDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const to: DefectStatus = dto.eligible ? "ELIGIBLE" : "NOT_ELIGIBLE";
        this.assertMove(current, to);

        const candidates = await this.periods.candidatesFor(this.prisma, current.companyId, current.buildingId);
        const rule = eligibility(placeOf(current), current.reportedOn, candidates);
        let period: (typeof candidates)[number] | null = null;
        if (dto.eligible) {
            if (dto.dlpPeriodId) {
                period = candidates.find((p) => p.id === dto.dlpPeriodId) ?? null;
                if (!period) throw new BadRequestException("Choose a DLP period of this building");
            } else if (rule.periods.length === 1) {
                period = rule.periods[0];
            } else {
                throw new BadRequestException("Choose the DLP period it is claimed under");
            }
        }
        // Override = the decision differs from the rule, or the chosen period isn't one the rule matched
        const overridden = period ? !rule.periods.some((p) => p.id === period.id) : rule.eligible;
        if (overridden && !hasReason(dto.reason)) throw new BadRequestException("Give the reason for the override (at least 10 characters)");

        const decision = period ? `eligible under ${period.code} (${period.vendorName})` : `not eligible — ${dto.reason || rule.reason}`;
        const override = overridden ? ` — override of the rule ("${rule.reason}"): ${dto.reason}` : "";
        await this.moveStatus(current, actor, to, {
            data: {
                eligible: dto.eligible,
                eligibilityOverridden: overridden,
                eligibilityReason: dto.reason || (dto.eligible ? null : rule.reason),
                dlpPeriodId: period?.id ?? null,
                ruleEligible: rule.eligible,
                ruleReason: rule.reason,
                assessedAt: new Date(),
                assessedByName: actor.name,
            },
            message: `Assessed: ${decision}${overridden ? " (override)" : ""}`,
            summary: `Assessed defect ${current.defectNumber}: ${decision}${override}`,
            changes: {
                eligible: { from: current.eligible, to: dto.eligible },
                ...(period ? { dlpPeriod: { from: null, to: period.code } } : {}),
                ...(overridden ? { override: { from: null, to: dto.reason ?? null } } : {}),
            },
        });
        return { ok: true };
    }

    // ELIGIBLE → SENT: to the period's contractor with a target date
    async send(companyCode: string, userId: string, id: string, dto: SendDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "SENT");
        const period = current.dlpPeriodId
            ? await this.prisma.dlpPeriod.findUnique({ where: { id: current.dlpPeriodId }, select: { code: true, vendorId: true, vendor: { select: { name: true } } } })
            : null;
        if (!period) throw new ConflictException(`${current.defectNumber} has no DLP period — assess it again`);

        const today = await this.settings.companyToday(companyCode);
        const { targetDays } = await this.settings.getSetting(companyCode, "defects");
        const targetDate = dto.targetDate ? toDate(dto.targetDate) : defaultTargetDate(today, current.severity, targetDays);
        if (targetDate < today) throw new BadRequestException("The target date can't be in the past");

        await this.moveStatus(current, actor, "SENT", {
            data: { vendorId: period.vendorId, sentAt: new Date(), targetDate },
            message: `Sent to ${period.vendor.name} (${period.code}) — fix by ${dayText(targetDate)}${dto.note ? ` · ${dto.note}` : ""}`,
            summary: `Sent defect ${current.defectNumber} to ${period.vendor.name} — fix by ${dayText(targetDate)}`,
            changes: { contractor: { from: null, to: period.vendor.name }, targetDate: { from: iso(current.targetDate), to: iso(targetDate) } },
        });
        // TODO (Email step): send the defect notice to the contractor
        return { ok: true };
    }

    // One joint inspection: RECTIFY → INSPECTED (+ new target date) · NOT_LIABLE → NOT_ELIGIBLE (defects.approve)
    async addInspection(companyCode: string, userId: string, id: string, dto: InspectionDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const to: DefectStatus = dto.agreedAction === "RECTIFY" ? "INSPECTED" : "NOT_ELIGIBLE";
        if (!CONTRACTOR_STATUSES.includes(current.status)) throw new ConflictException(`Joint inspections are recorded while ${current.defectNumber} is with the contractor`);
        this.assertMove(current, to);
        if (to === "NOT_ELIGIBLE" && !actorCan(actor, "defects.approve")) throw new ForbiddenException("Agreeing that it is not the contractor's liability needs the defects.approve permission");

        const today = await this.settings.companyToday(companyCode);
        const inspectedOn = toDate(dto.inspectedOn);
        if (inspectedOn > today) throw new BadRequestException("The inspection date can't be in the future");
        const targetDate = dto.targetDate ? toDate(dto.targetDate) : null;
        if (targetDate && targetDate < today) throw new BadRequestException("The target date can't be in the past");

        const day = dayText(inspectedOn);
        const outcome = to === "INSPECTED" ? `contractor to rectify${targetDate ? ` by ${dayText(targetDate)}` : ""}` : "not the contractor's liability";
        let inspectionId = "";
        await this.moveStatus(current, actor, to, {
            data: to === "INSPECTED" ? (targetDate ? { targetDate } : {}) : { eligible: false, eligibilityOverridden: false, eligibilityReason: `Joint inspection ${day}: ${dto.findings}` },
            activityType: "INSPECTION",
            message: `Joint inspection on ${day} (${dto.attendees.join(", ")}${dto.contractorRep ? `; contractor: ${dto.contractorRep}` : ""}) — ${outcome}. ${dto.findings}`,
            summary: `Joint inspection of defect ${current.defectNumber} on ${day}: ${outcome}`,
            changes: targetDate ? { targetDate: { from: iso(current.targetDate), to: iso(targetDate) } } : {},
            before: async (tx) => {
                const row = await tx.defectInspection.create({
                    data: {
                        companyId: current.companyId,
                        defectId: id,
                        inspectedOn,
                        attendees: dto.attendees,
                        contractorRep: dto.contractorRep || null,
                        findings: dto.findings,
                        agreedAction: dto.agreedAction,
                        targetDate,
                        recordedById: actor.userId,
                        recordedByName: actor.name,
                    },
                    select: { id: true },
                });
                inspectionId = row.id;
            },
        });
        return { ok: true, inspectionId };
    }

    // The contractor says it is fixed → RECTIFIED (setting: a joint inspection first)
    async rectify(companyCode: string, userId: string, id: string, dto: OptionalNoteDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "RECTIFIED");
        const { requireInspectionBeforeRectified } = await this.settings.getSetting(companyCode, "defects");
        if (requireInspectionBeforeRectified && (await this.prisma.defectInspection.count({ where: { defectId: id } })) === 0) {
            throw new BadRequestException("Record a joint inspection before marking it rectified (company setting)");
        }
        await this.moveStatus(current, actor, "RECTIFIED", {
            data: { rectifiedAt: new Date(), rectificationNote: dto.note || null },
            message: `Rectified by the contractor${dto.note ? ` — ${dto.note}` : ""}`,
            summary: `Defect ${current.defectNumber} rectified by the contractor`,
        });
        return { ok: true };
    }

    // Verified → CLOSED (defects.approve)
    async close(companyCode: string, userId: string, id: string, dto: OptionalNoteDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "CLOSED");
        await this.moveStatus(current, actor, "CLOSED", {
            data: { closedAt: new Date(), closedByName: actor.name },
            message: `Verified and closed${dto.note ? ` — ${dto.note}` : ""}`,
            summary: `Verified and closed defect ${current.defectNumber}`,
        });
        return { ok: true };
    }

    // Not fixed properly → REOPENED with a new target date (defects.approve)
    async reopen(companyCode: string, userId: string, id: string, dto: ReopenDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "REOPENED");
        const today = await this.settings.companyToday(companyCode);
        const targetDate = toDate(dto.targetDate);
        if (targetDate < today) throw new BadRequestException("The target date can't be in the past");
        await this.moveStatus(current, actor, "REOPENED", {
            data: { reopenCount: { increment: 1 }, rectifiedAt: null, targetDate },
            message: `Reopened — ${dto.reason} · fix by ${dayText(targetDate)}`,
            summary: `Reopened defect ${current.defectNumber} — ${dto.reason}`,
            changes: { targetDate: { from: iso(current.targetDate), to: iso(targetDate) } },
        });
        return { ok: true };
    }

    // Before sending only (defects.approve)
    async cancel(companyCode: string, userId: string, id: string, dto: CancelDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "CANCELLED");
        await this.moveStatus(current, actor, "CANCELLED", {
            data: { cancelReason: dto.reason },
            message: `Cancelled — ${dto.reason}`,
            summary: `Cancelled defect ${current.defectNumber} — ${dto.reason}`,
        });
        return { ok: true };
    }

    // The company fixes it: a work order (all work-order rules + settings) + the link, in ONE transaction.
    // From the contractor's statuses = a back-charge (reason required). A second convert → 409.
    async convert(companyCode: string, userId: string, id: string, dto: ConvertDefectDto) {
        const actor = await this.scopes.actor(userId);
        if (!actorCan(actor, "work-orders.create")) throw new ForbiddenException("Converting a defect needs the work-orders.create permission");
        const current = await this.findVisible(companyCode, actor, id);
        this.assertMove(current, "CONVERTED");
        const backCharge = isBackCharge(current.status);
        if (backCharge && !hasReason(dto.backChargeReason)) throw new BadRequestException("Give the reason for the back-charge (at least 10 characters)");
        const vendor = backCharge && current.vendorId ? await this.prisma.vendor.findUnique({ where: { id: current.vendorId }, select: { name: true } }) : null;
        const charge = backCharge ? ` — back-charge to ${vendor?.name ?? "the contractor"}: ${dto.backChargeReason}` : "";

        const { backChargeReason: _reason, ...workOrder } = dto;
        const created = await this.workOrders.create(companyCode, userId, workOrder, async (tx, wo, log) => {
            const linked = await tx.defect.updateMany({
                where: { id, status: current.status, updatedAt: current.updatedAt, workOrderId: null },
                data: { status: "CONVERTED", workOrderId: wo.id, backCharge },
            });
            if (linked.count !== 1) throw new ConflictException(`${current.defectNumber} was just changed or converted by someone else — reload and try again`);
            await log(`Created from defect ${current.defectNumber}${charge}`);
            await this.log(tx, current, actor, "STATUS_CHANGED", `Converted to work order ${wo.woNumber}${charge}`);
            await this.audit.log(tx, {
                action: "CONVERT",
                entityType: AUDIT_ENTITY.defect,
                entityId: id,
                entityCode: current.defectNumber,
                summary: `Converted defect ${current.defectNumber} to work order ${wo.woNumber}${charge}`,
                changes: { status: { from: current.status, to: "CONVERTED" }, workOrder: { from: null, to: wo.woNumber }, ...(backCharge ? { backCharge: { from: false, to: true } } : {}) },
                places: [placeOf(current)],
            });
        });
        return { workOrderId: created.id, woNumber: created.woNumber };
    }

    // A comment on the timeline (defects.view, like work-order comments)
    async addComment(companyCode: string, userId: string, id: string, dto: DefectCommentDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        await this.log(this.prisma, current, actor, "COMMENT", dto.message);
        return { ok: true };
    }

    // ---------- Photos ----------

    // Adds photos of one kind (optionally of one inspection). All files are checked first (400 / 413).
    async addPhotos(companyCode: string, userId: string, id: string, kind: DefectPhotoKind, inspectionId: string | undefined, files: UploadedFile[]) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        this.assertNotFinal(current, "Photos can't be added to");
        if (inspectionId && !(await this.prisma.defectInspection.count({ where: { id: inspectionId, defectId: id } }))) {
            throw new BadRequestException("Inspection not found on this defect");
        }
        const existing = await this.prisma.defectPhoto.count({ where: { defectId: id } });
        const checked = checkUploads(files, { accepted: ["image"], maxBytes: { image: MAX_DEFECT_PHOTO_BYTES }, maxCount: MAX_DEFECT_PHOTOS, existing, noun: "photo", countLabel: "photos per defect" });
        const what = `${checked.length} ${kind.toLowerCase()} photo(s)`;

        await withSavedUploads(this.storage, `defects/${current.companyId}`, checked, (storedNames) =>
            this.prisma.$transaction(async (tx) => {
                await tx.defectPhoto.createMany({
                    data: checked.map(({ file, type, fileName }, i) => ({
                        companyId: current.companyId,
                        defectId: id,
                        inspectionId: inspectionId ?? null,
                        kind,
                        fileName,
                        storedName: storedNames[i],
                        mimeType: type.mime, // from the bytes, not from the browser
                        size: file.size,
                        uploadedById: actor.userId,
                        uploadedByName: actor.name,
                    })),
                });
                await this.log(tx, current, actor, "PHOTO", `Added ${what}`);
                await this.audit.log(tx, {
                    action: "UPDATE",
                    entityType: AUDIT_ENTITY.defect,
                    entityId: id,
                    entityCode: current.defectNumber,
                    summary: `${current.defectNumber}: added ${what}`,
                    changes: { photos: { from: null, to: checked.map((c) => c.fileName).join(", ") } },
                    places: [placeOf(current)],
                });
            }),
        );
        return { ok: true, count: checked.length };
    }

    // Removes one photo (defects.edit, checked by the route) while the defect is not final; the file goes after the commit
    async removePhoto(companyCode: string, userId: string, id: string, photoId: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        const photo = await this.prisma.defectPhoto.findFirst({ where: { id: photoId, defectId: id }, select: { id: true, fileName: true, storedName: true } });
        if (!photo) throw new NotFoundException("Photo not found");
        this.assertNotFinal(current, "Photos can't be removed from");
        await this.prisma.$transaction(async (tx) => {
            await tx.defectPhoto.delete({ where: { id: photo.id } });
            await this.log(tx, current, actor, "PHOTO", `Removed a photo (${photo.fileName})`);
            await this.audit.log(tx, {
                action: "UPDATE",
                entityType: AUDIT_ENTITY.defect,
                entityId: id,
                entityCode: current.defectNumber,
                summary: `${current.defectNumber}: removed photo ${photo.fileName}`,
                changes: { photos: { from: photo.fileName, to: null } },
                places: [placeOf(current)],
            });
        });
        await this.storage.removeQuietly([photo.storedName]);
        return { ok: true };
    }

    // The image of a defect photo, or of a photo of the request it came from (anyone who sees the defect)
    async readPhoto(companyCode: string, userId: string, id: string, photoId: string) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        const photo =
            (await this.prisma.defectPhoto.findFirst({ where: { id: photoId, defectId: id }, select: { storedName: true, mimeType: true, fileName: true } })) ??
            (await this.prisma.workRequestPhoto.findFirst({ where: { id: photoId, workRequest: { defectId: id } }, select: { storedName: true, mimeType: true, fileName: true } }));
        if (!photo) throw new NotFoundException("Photo not found");
        return { bytes: await this.storage.read(photo.storedName), mimeType: photo.mimeType, fileName: photo.fileName };
    }

    // ---------- Delete ----------

    // Only REPORTED / CANCELLED, never one that came from a request (the requester follows it)
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (current.status !== "REPORTED" && current.status !== "CANCELLED") {
            throw new ConflictException(`Only reported or cancelled defects can be deleted — ${current.defectNumber} is ${DEFECT_STATUS_LABEL[current.status].toLowerCase()}`);
        }
        const request = await this.prisma.workRequest.findUnique({ where: { defectId: id }, select: { requestNumber: true } });
        if (request) throw new ConflictException(`${current.defectNumber} came from request ${request.requestNumber} — cancel it instead of deleting`);
        const photos = await this.prisma.defectPhoto.findMany({ where: { defectId: id }, select: { storedName: true } });
        await this.prisma.$transaction(async (tx) => {
            await tx.defect.delete({ where: { id } }); // inspections, photos, timeline go with it (cascade)
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.defect, entityId: id, entityCode: current.defectNumber, summary: `Deleted defect ${current.defectNumber}: ${current.title}`, places: [placeOf(current)] });
        });
        await this.storage.removeQuietly(photos.map((p) => p.storedName));
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // The create itself: checks, rule, number, timeline, audit (+ the caller's step in the same transaction)
    private async createDefect(companyCode: string, actor: Actor, input: NewDefect, afterCreate?: AfterDefectCreate) {
        const place = await this.assertPlace(companyCode, actor, input);
        await this.assertNotFuture(companyCode, input.reportedOn);
        await this.assertCategory(companyCode, input.categoryId);
        const rule = await this.ruleFor(place.companyId, place, input.reportedOn);

        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const used = await tx.defect.findMany({ where: { companyId: place.companyId }, select: { defectNumber: true } });
                const created = await tx.defect.create({
                    data: {
                        companyId: place.companyId,
                        defectNumber: nextCode("DEF-", 6, used.map((d) => d.defectNumber)),
                        title: input.title,
                        description: input.description,
                        categoryId: input.categoryId || null,
                        severity: input.severity,
                        buildingId: place.buildingId,
                        levelId: place.levelId,
                        unitId: place.unitId,
                        source: input.source,
                        reporterStaffId: input.reporterStaffId,
                        reporterResidentId: input.reporterResidentId,
                        reporterName: input.reporterName,
                        reportedOn: input.reportedOn,
                        reportedById: actor.userId,
                        ruleEligible: rule.eligible,
                        ruleReason: rule.reason,
                    },
                    select: { id: true, defectNumber: true, companyId: true },
                });
                await this.log(tx, created, actor, "CREATED", `Reported by ${input.reporterName} on ${dayText(input.reportedOn)} — DLP check: ${rule.reason}`);
                await this.audit.log(tx, {
                    companyId: place.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.defect,
                    entityId: created.id,
                    entityCode: created.defectNumber,
                    summary: `Reported defect ${created.defectNumber}: ${input.title} (${rule.eligible ? "DLP covered" : "not covered by DLP"})`,
                    places: [place],
                });
                if (afterCreate) await afterCreate(tx, created);
                return { id: created.id, defectNumber: created.defectNumber };
            }),
        );
    }

    // One status change along the flow: conditional update (status + updatedAt → 409), timeline, ONE audit row
    private async moveStatus(
        current: CurrentDefect,
        actor: Actor,
        to: DefectStatus,
        step: {
            data: Prisma.DefectUncheckedUpdateManyInput;
            message: string;
            summary: string;
            changes?: AuditChanges;
            activityType?: DefectActivityType;
            before?: (tx: Prisma.TransactionClient) => Promise<void>; // extra rows in the same transaction (inspection)
        },
    ) {
        await this.prisma.$transaction(async (tx) => {
            const changed = await tx.defect.updateMany({ where: { id: current.id, status: current.status, updatedAt: current.updatedAt }, data: { ...step.data, status: to } });
            if (changed.count !== 1) throw new ConflictException(`${current.defectNumber} was just changed by someone else — reload and try again`);
            if (step.before) await step.before(tx);
            await this.log(tx, current, actor, step.activityType ?? "STATUS_CHANGED", step.message);
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.defect,
                entityId: current.id,
                entityCode: current.defectNumber,
                summary: step.summary,
                changes: { status: { from: current.status, to }, ...step.changes },
                places: [placeOf(current)],
            });
        });
    }

    // Defect of this company inside the scope → 404
    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<CurrentDefect> {
        const row = await this.prisma.defect.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, defectScopeFilter(actor.scope)] }, select: CURRENT_SELECT });
        if (!row) throw new NotFoundException("Defect not found");
        return row;
    }

    // A move the flow doesn't allow → 409 (state conflict, like work requests)
    private assertMove(current: CurrentDefect, to: DefectStatus) {
        if (!canMoveDefect(current.status, to)) throw new ConflictException(defectMoveError(current.defectNumber, current.status, to));
    }

    // Photos change only while the defect is not final → 409
    private assertNotFinal(current: CurrentDefect, what: string) {
        if (FINAL_DEFECT_STATUSES.includes(current.status)) throw new ConflictException(`${what} a ${DEFECT_STATUS_LABEL[current.status].toLowerCase()} defect`);
    }

    // Place from the BODY: a real place of the company (assertPlace) inside an "assigned" scope → 400
    private async assertPlace(companyCode: string, actor: Actor, place: { buildingId: string; levelId?: string | null; unitId?: string | null }) {
        const checked = await this.units.assertPlace(companyCode, place);
        if (!allowsBuilding(actor.scope, checked.buildingId)) throw new BadRequestException("You can only use your own buildings");
        return checked;
    }

    // Category from the BODY must be a DEFECT category of the company → 400
    private async assertCategory(companyCode: string, categoryId?: string | null) {
        if (!categoryId) return;
        const category = await this.prisma.category.findFirst({ where: { id: categoryId, company: { code: companyCode } }, select: { type: true } });
        if (category?.type !== "DEFECT") throw new BadRequestException("Select a defect category");
    }

    // The reported date decides eligibility → never in the future (company today)
    private async assertNotFuture(companyCode: string, reportedOn: Date) {
        if (reportedOn > (await this.settings.companyToday(companyCode))) throw new BadRequestException("The reported date can't be in the future");
    }

    // Who found it (400 when the staff / resident isn't the company's); STAFF without a pick = me
    private async resolveReporter(companyCode: string, actor: Actor, dto: DefectDto) {
        const company = { company: { code: companyCode } };
        if (dto.source === "RESIDENT") {
            const resident = await this.prisma.resident.findFirst({ where: { id: dto.reporterResidentId ?? "", ...company }, select: { id: true, name: true } });
            if (!resident) throw new BadRequestException("Resident not found in your company");
            return { reporterStaffId: null, reporterResidentId: resident.id, reporterName: resident.name };
        }
        if (dto.source === "STAFF") {
            const staffId = dto.reporterStaffId ?? actor.staffId;
            if (staffId) {
                const staff = await this.prisma.staff.findFirst({ where: { id: staffId, ...company }, select: { id: true, name: true } });
                if (!staff) throw new BadRequestException("Staff member not found in your company");
                return { reporterStaffId: staff.id, reporterResidentId: null, reporterName: staff.name };
            }
        }
        return { reporterStaffId: null, reporterResidentId: null, reporterName: dto.reporterName || actor.name };
    }

    // Buildings the form offers (null = any): assigned → my buildings; own with a staff record → the staff buildings
    private async allowedBuildingIds(actor: Actor): Promise<string[] | null> {
        if (actor.scope.kind === "assigned") return actor.scope.buildingIds;
        if (actor.scope.kind === "own" && actor.staffId) {
            const staff = await this.prisma.staff.findUnique({ where: { id: actor.staffId }, select: { buildings: { select: { id: true } } } });
            const ids = staff?.buildings.map((b) => b.id) ?? [];
            return ids.length ? ids : null;
        }
        return null;
    }

    // One timeline row
    private log(db: Prisma.TransactionClient | PrismaService, defect: { id: string; companyId: string }, actor: Actor, type: DefectActivityType, message: string) {
        return db.defectActivity.create({ data: { companyId: defect.companyId, defectId: defect.id, type, message, userId: actor.userId, actorName: actor.name } });
    }
}

// Flat shape for the front end: names next to the fields, + overdue
function flatten<T extends Prisma.DefectGetPayload<{ include: typeof LIST_INCLUDE }>>(row: T, today: Date) {
    const { category, building, level, unit, vendor, dlpPeriod, workOrder, request, _count, ...d } = row;
    return {
        ...d,
        categoryName: category?.name ?? null,
        categoryColor: category?.color ?? null,
        buildingCode: building.code,
        buildingName: building.name,
        levelCode: level?.code ?? null,
        levelName: level?.name ?? null,
        unitNumber: unit?.number ?? null,
        vendorName: vendor?.name ?? null,
        dlpPeriod: dlpPeriod ? { id: dlpPeriod.id, code: dlpPeriod.code, endDate: dlpPeriod.endDate, vendorName: dlpPeriod.vendor.name } : null,
        workOrder,
        request: request ? { id: request.id, requestNumber: request.requestNumber } : null,
        photoCount: _count.photos,
        inspectionCount: _count.inspections,
        overdue: isDefectOverdue(d.status, d.targetDate, today),
    };
}
