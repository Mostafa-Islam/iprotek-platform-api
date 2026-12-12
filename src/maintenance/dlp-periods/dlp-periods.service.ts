/**
 * File: src/maintenance/dlp-periods/dlp-periods.service.ts
 * Purpose: DLP periods (Step 36, Maintenance module): the time after handover in which a contractor must fix defects,
 *          per building (optionally only some levels / units). Data scope: all / assigned buildings / own → none (404).
 *          Rules:
 *          - code DLP-0001 (withCodeRetry); building of the company and inside the scope (400); chosen levels / units must
 *            be in that building (400); the contractor = an ACTIVE vendor of the company (a current one may stay inactive)
 *          - end date: given (after the handover, 400) or handover + the "defects" setting's months (default 12)
 *          - CLOSED periods can't be edited (409); the building can't change once defects are linked (409)
 *          - close (final certificate / retention released): not while its defects are still open (409); activate again
 *          - delete only without defects (409 → close it instead)
 *          - state / alert (ending ≤ 60 days, ended) from dlp-rules.ts — sent with every period; ?alert= filters by it
 *          - candidatesFor(): the building's periods as the eligibility rule needs them (DefectsService)
 *          - audit log (same transaction): create, edit (changed fields), close / activate, delete — place = the building
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { withNameLabel } from "../../audit/audit-labels.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import type { Db } from "../../common/db.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { isDefectOverdue, type PeriodCandidate } from "../defects/defect-rules.js";
import { defectScopeFilter, dlpPeriodScopeFilter } from "../defects/defect-scope.js";
import { OPEN_DEFECT_STATUSES } from "../defects/defect-status.js";
import type { ClosePeriodDto, DlpPeriodDto, DlpPeriodFilterDto } from "./dlp-period.schema.js";
import { dayText, defaultEndDate, dlpInfo } from "./dlp-rules.js";

// Names read back for list and detail
const LIST_INCLUDE = {
    building: { select: { code: true, name: true } },
    vendor: { select: { id: true, vendorCode: true, name: true, status: true } },
    levels: { select: { id: true, code: true, name: true }, orderBy: { sortOrder: "desc" } },
    units: { select: { id: true, number: true }, orderBy: { number: "asc" } },
    _count: { select: { defects: true } },
} satisfies Prisma.DlpPeriodInclude;

type PeriodRow = Prisma.DlpPeriodGetPayload<{ include: typeof LIST_INCLUDE }>;

const toDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

@Injectable()
export class DlpPeriodsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core: building rules
        private readonly scopes: DataScopeService, // core: data scope
        private readonly settings: SettingsService, // core: company today + "defects" setting
        private readonly audit: AuditService, // core audit log
    ) { }

    // ---------- Read ----------

    // Periods with their state / alert and open defect counts
    async findAll(companyCode: string, userId: string, filter: DlpPeriodFilterDto) {
        const actor = await this.scopes.actor(userId);
        const today = await this.settings.companyToday(companyCode);
        const contains = filter.search ? { contains: filter.search, mode: "insensitive" as const } : undefined;
        const rows = await this.prisma.dlpPeriod.findMany({
            where: {
                AND: [
                    { company: { code: companyCode } },
                    dlpPeriodScopeFilter(actor.scope),
                    filter.buildingId ? { buildingId: filter.buildingId } : {},
                    filter.vendorId ? { vendorId: filter.vendorId } : {},
                    filter.status ? { status: filter.status } : {},
                    contains ? { OR: [{ code: contains }, { contractRef: contains }, { building: { name: contains } }, { vendor: { name: contains } }] } : {},
                ],
            },
            orderBy: [{ endDate: "asc" }, { code: "asc" }],
            include: LIST_INCLUDE,
        });
        const open = await this.openDefectCounts(rows.map((r) => r.id));
        return rows.map((r) => flatten(r, today, open.get(r.id) ?? 0)).filter((r) => !filter.alert || r.dlpAlert === filter.alert);
    }

    // One period + its defects (inside the defect scope); 404 outside the scope
    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const today = await this.settings.companyToday(companyCode);
        const row = await this.prisma.dlpPeriod.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, dlpPeriodScopeFilter(actor.scope)] },
            include: LIST_INCLUDE,
        });
        if (!row) throw new NotFoundException("DLP period not found");
        const defects = await this.prisma.defect.findMany({
            where: { AND: [{ dlpPeriodId: id }, defectScopeFilter(actor.scope)] },
            orderBy: { defectNumber: "desc" },
            select: { id: true, defectNumber: true, title: true, status: true, severity: true, targetDate: true, reportedOn: true, unit: { select: { number: true } } },
        });
        const open = defects.filter((d) => OPEN_DEFECT_STATUSES.includes(d.status)).length;
        return {
            ...flatten(row, today, open),
            defects: defects.map(({ unit, ...d }) => ({ ...d, unitNumber: unit?.number ?? null, overdue: isDefectOverdue(d.status, d.targetDate, today) })),
        };
    }

    // Lists for the form: buildings in scope, their levels and units, ACTIVE contractors, the default length
    // TODO: replace big lists in form-options with search endpoints (async pickers)
    async formOptions(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const company = { company: { code: companyCode } };
        const allowed = actor.scope.kind === "assigned" ? actor.scope.buildingIds : null;
        const inBuildings = allowed ? { buildingId: { in: allowed } } : {};
        const [buildings, levels, units, vendors, setting] = await Promise.all([
            this.prisma.building.findMany({ where: { ...company, ...(allowed ? { id: { in: allowed } } : {}) }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
            this.prisma.level.findMany({ where: { ...company, ...inBuildings }, orderBy: { sortOrder: "desc" }, select: { id: true, buildingId: true, code: true, name: true } }),
            this.prisma.unit.findMany({ where: { ...company, ...inBuildings }, orderBy: { number: "asc" }, select: { id: true, buildingId: true, levelId: true, number: true, category: true } }),
            this.prisma.vendor.findMany({ where: { ...company, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, vendorCode: true, name: true } }),
            this.settings.getSetting(companyCode, "defects"),
        ]);
        return { buildings, levels, units, vendors, defaultDlpMonths: setting.defaultDlpMonths };
    }

    // ---------- Write ----------

    async create(companyCode: string, userId: string, dto: DlpPeriodDto) {
        const actor = await this.scopes.actor(userId);
        const building = await this.assertBuilding(companyCode, actor, dto.buildingId);
        await this.assertCoverage(building.id, dto.levelIds, dto.unitIds);
        const vendor = await this.assertVendor(companyCode, dto.vendorId);
        const data = await this.toData(companyCode, dto);

        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const used = await tx.dlpPeriod.findMany({ where: { companyId: building.companyId }, select: { code: true } });
                const period = await tx.dlpPeriod.create({
                    data: {
                        ...data,
                        companyId: building.companyId,
                        code: nextCode("DLP-", 4, used.map((p) => p.code)),
                        buildingId: building.id,
                        vendorId: vendor.id,
                        createdById: actor.userId,
                        levels: { connect: dto.levelIds.map((id) => ({ id })) },
                        units: { connect: dto.unitIds.map((id) => ({ id })) },
                    },
                    select: { id: true, code: true },
                });
                await this.audit.log(tx, {
                    companyId: building.companyId,
                    action: "CREATE",
                    entityType: AUDIT_ENTITY.dlpPeriod,
                    entityId: period.id,
                    entityCode: period.code,
                    summary: `Added DLP period ${period.code} for ${building.code} — ${vendor.name}, until ${dayText(data.endDate)}${coverageText(dto)}`,
                    places: [{ buildingId: building.id }],
                });
                return period;
            }),
        );
    }

    // Edits an ACTIVE period (the building stays once defects are linked)
    async update(companyCode: string, userId: string, id: string, dto: DlpPeriodDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (current.status === "CLOSED") throw new ConflictException(`${current.code} is closed — activate it again to change it`);
        if (dto.buildingId !== current.buildingId && current._count.defects > 0) {
            throw new ConflictException(`${current.code} has ${current._count.defects} defect(s) — its building can't change`);
        }
        const building = await this.assertBuilding(companyCode, actor, dto.buildingId);
        await this.assertCoverage(building.id, dto.levelIds, dto.unitIds);
        await this.assertVendor(companyCode, dto.vendorId, current.vendorId);
        const data = await this.toData(companyCode, dto);

        // What changed (dates as plain dates, coverage as codes / numbers)
        const before = { ...pick(current), coverage: coverageLabel(current.levels.map((l) => l.code), current.units.map((u) => u.number)) };
        const coverage = await this.coverageNames(dto);
        const after = { ...pick({ ...current, ...data, buildingId: building.id, vendorId: dto.vendorId }), coverage: coverageLabel(coverage.levels, coverage.units) };
        const changes = diffChanges(before, after);
        await withNameLabel(changes, "vendorId", "contractor", async (vid) => (await this.prisma.vendor.findUnique({ where: { id: vid }, select: { name: true } }))?.name);
        await withNameLabel(changes, "buildingId", "building", async (bid) => (await this.prisma.building.findUnique({ where: { id: bid }, select: { code: true } }))?.code);

        await this.prisma.$transaction(async (tx) => {
            await tx.dlpPeriod.update({
                where: { id },
                data: {
                    ...data,
                    buildingId: building.id,
                    vendorId: dto.vendorId,
                    levels: { set: dto.levelIds.map((lid) => ({ id: lid })) },
                    units: { set: dto.unitIds.map((uid) => ({ id: uid })) },
                },
            });
            if (Object.keys(changes).length) {
                await this.audit.log(tx, {
                    action: "UPDATE",
                    entityType: AUDIT_ENTITY.dlpPeriod,
                    entityId: id,
                    entityCode: current.code,
                    summary: `Edited DLP period ${current.code}`,
                    changes,
                    places: [{ buildingId: current.buildingId }, { buildingId: building.id }],
                });
            }
        });
        return { ok: true };
    }

    // Final certificate / retention released → CLOSED (not while its defects are still open)
    async close(companyCode: string, userId: string, id: string, dto: ClosePeriodDto) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (current.status === "CLOSED") throw new ConflictException(`${current.code} is already closed`);
        const open = await this.prisma.defect.findMany({ where: { dlpPeriodId: id, status: { in: OPEN_DEFECT_STATUSES } }, select: { defectNumber: true }, orderBy: { defectNumber: "asc" } });
        if (open.length) {
            const list = open.slice(0, 3).map((d) => d.defectNumber).join(", ") + (open.length > 3 ? "…" : "");
            throw new ConflictException(`${open.length} defect(s) under ${current.code} are still open (${list}) — close, convert or cancel them first`);
        }
        await this.prisma.$transaction(async (tx) => {
            const changed = await tx.dlpPeriod.updateMany({
                where: { id, status: "ACTIVE" },
                data: { status: "CLOSED", closedAt: new Date(), closedById: actor.userId, closedByName: actor.name, closeNote: dto.note || null },
            });
            if (changed.count !== 1) throw new ConflictException(`${current.code} was just changed by someone else — reload and try again`);
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.dlpPeriod,
                entityId: id,
                entityCode: current.code,
                summary: `Closed DLP period ${current.code} (${current.vendor.name})${dto.note ? ` — ${dto.note}` : ""}`,
                changes: { status: { from: "ACTIVE", to: "CLOSED" } },
                places: [{ buildingId: current.buildingId }],
            });
        });
        return { ok: true };
    }

    // Undo a close (closed by mistake)
    async activate(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (current.status === "ACTIVE") throw new ConflictException(`${current.code} is already active`);
        await this.prisma.$transaction(async (tx) => {
            const changed = await tx.dlpPeriod.updateMany({ where: { id, status: "CLOSED" }, data: { status: "ACTIVE", closedAt: null, closedById: null, closedByName: null, closeNote: null } });
            if (changed.count !== 1) throw new ConflictException(`${current.code} was just changed by someone else — reload and try again`);
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.dlpPeriod,
                entityId: id,
                entityCode: current.code,
                summary: `Activated DLP period ${current.code} again`,
                changes: { status: { from: "CLOSED", to: "ACTIVE" } },
                places: [{ buildingId: current.buildingId }],
            });
        });
        return { ok: true };
    }

    // Only a period without defects (Defect → DlpPeriod is NoAction)
    async remove(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const current = await this.findVisible(companyCode, actor, id);
        if (current._count.defects > 0) throw new ConflictException(`${current.code} has ${current._count.defects} defect(s) — close it instead of deleting`);
        await this.prisma.$transaction(async (tx) => {
            await tx.dlpPeriod.delete({ where: { id } });
            await this.audit.log(tx, {
                action: "DELETE",
                entityType: AUDIT_ENTITY.dlpPeriod,
                entityId: id,
                entityCode: current.code,
                summary: `Deleted DLP period ${current.code} (${current.building.code}, ${current.vendor.name})`,
                places: [{ buildingId: current.buildingId }],
            });
        });
        return { ok: true };
    }

    // ---------- Shared with DefectsService ----------

    // Every period of a building (any status) as the eligibility rule needs them. db = the caller's transaction or the client.
    async candidatesFor(db: Db | Prisma.TransactionClient, companyId: string, buildingId: string): Promise<PeriodCandidate[]> {
        const rows = await db.dlpPeriod.findMany({
            where: { companyId, buildingId },
            orderBy: { endDate: "asc" },
            select: { id: true, code: true, buildingId: true, vendorId: true, handoverDate: true, endDate: true, status: true },
        });
        // One read per relation (a single read of two relations runs parallel queries — not allowed on a transaction)
        const out: PeriodCandidate[] = [];
        for (const r of rows) {
            const levels = await db.level.findMany({ where: { dlpPeriods: { some: { id: r.id } } }, select: { id: true } });
            const units = await db.unit.findMany({ where: { dlpPeriods: { some: { id: r.id } } }, select: { id: true } });
            const vendor = await db.vendor.findUnique({ where: { id: r.vendorId }, select: { name: true } });
            out.push({ ...r, vendorName: vendor?.name ?? "", levelIds: levels.map((l) => l.id), unitIds: units.map((u) => u.id) });
        }
        return out;
    }

    // ---------- Private helpers ----------

    // Period of this company inside the scope → 404
    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<PeriodRow> {
        const row = await this.prisma.dlpPeriod.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, dlpPeriodScopeFilter(actor.scope)] },
            include: LIST_INCLUDE,
        });
        if (!row) throw new NotFoundException("DLP period not found");
        return row;
    }

    // Building from the BODY: the company's (400) and inside an "assigned" scope (400)
    private async assertBuilding(companyCode: string, actor: Actor, buildingId: string) {
        const building = await this.units.findBuilding(companyCode, buildingId);
        if (!allowsBuilding(actor.scope, building.id)) throw new BadRequestException("You can only use your own buildings");
        return building;
    }

    // Chosen levels / units must be in that building → 400
    private async assertCoverage(buildingId: string, levelIds: string[], unitIds: string[]) {
        const levels = [...new Set(levelIds)];
        const units = [...new Set(unitIds)];
        if (levels.length && (await this.prisma.level.count({ where: { id: { in: levels }, buildingId } })) !== levels.length) {
            throw new BadRequestException("Some chosen levels are not in this building");
        }
        if (units.length && (await this.prisma.unit.count({ where: { id: { in: units }, buildingId } })) !== units.length) {
            throw new BadRequestException("Some chosen units are not in this building");
        }
    }

    // Contractor from the BODY: a vendor of the company, ACTIVE when newly chosen → 400
    private async assertVendor(companyCode: string, vendorId: string, currentVendorId?: string) {
        const vendor = await this.prisma.vendor.findFirst({ where: { id: vendorId, company: { code: companyCode } }, select: { id: true, name: true, status: true } });
        if (!vendor) throw new BadRequestException("Contractor not found in your company");
        if (vendor.status !== "ACTIVE" && vendorId !== currentVendorId) throw new BadRequestException(`${vendor.name} is inactive`);
        return vendor;
    }

    // Body → database fields (end date: given or handover + the setting's months)
    private async toData(companyCode: string, dto: DlpPeriodDto) {
        const handoverDate = toDate(dto.handoverDate);
        const months = dto.endDate ? 0 : (await this.settings.getSetting(companyCode, "defects")).defaultDlpMonths;
        return {
            contractRef: dto.contractRef || null,
            handoverDate,
            endDate: dto.endDate ? toDate(dto.endDate) : defaultEndDate(handoverDate, months),
            retentionAmount: dto.retentionAmount ?? null,
            retentionNotes: dto.retentionNotes || null,
            notes: dto.notes || null,
        };
    }

    // Level codes / unit numbers of the body (audit)
    private async coverageNames(dto: DlpPeriodDto) {
        const levels = dto.levelIds.length ? await this.prisma.level.findMany({ where: { id: { in: dto.levelIds } }, select: { code: true } }) : [];
        const units = dto.unitIds.length ? await this.prisma.unit.findMany({ where: { id: { in: dto.unitIds } }, select: { number: true } }) : [];
        return { levels: levels.map((l) => l.code).sort(), units: units.map((u) => u.number).sort() };
    }

    // Open defects per period (one query)
    private async openDefectCounts(ids: string[]) {
        if (!ids.length) return new Map<string, number>();
        const groups = await this.prisma.defect.groupBy({ by: ["dlpPeriodId"], where: { dlpPeriodId: { in: ids }, status: { in: OPEN_DEFECT_STATUSES } }, _count: { _all: true } });
        return new Map(groups.map((g) => [g.dlpPeriodId ?? "", g._count._all]));
    }
}

// Fields compared for the audit diff (dates as "YYYY-MM-DD", money as a number)
function pick(p: { buildingId: string; vendorId: string; contractRef: string | null; handoverDate: Date; endDate: Date; retentionAmount: unknown; retentionNotes: string | null; notes: string | null }) {
    return {
        buildingId: p.buildingId,
        vendorId: p.vendorId,
        contractRef: p.contractRef,
        handoverDate: p.handoverDate.toISOString().slice(0, 10),
        endDate: p.endDate.toISOString().slice(0, 10),
        retentionAmount: p.retentionAmount === null || p.retentionAmount === undefined ? null : Number(p.retentionAmount),
        retentionNotes: p.retentionNotes,
        notes: p.notes,
    };
}

// "Whole building" / "Levels 01, 02 · Units U-0301"
function coverageLabel(levels: string[], units: string[]) {
    if (!levels.length && !units.length) return "Whole building";
    return [levels.length ? `Levels ${levels.join(", ")}` : "", units.length ? `Units ${units.join(", ")}` : ""].filter(Boolean).join(" · ");
}

// " (2 level(s), 1 unit(s))" in the create summary; "" for the whole building
function coverageText(dto: DlpPeriodDto) {
    if (!dto.levelIds.length && !dto.unitIds.length) return "";
    return ` (${[dto.levelIds.length ? `${dto.levelIds.length} level(s)` : "", dto.unitIds.length ? `${dto.unitIds.length} unit(s)` : ""].filter(Boolean).join(", ")})`;
}

// Flat shape for the front end: names, coverage, state / alert, open defects
function flatten(row: PeriodRow, today: Date, openDefects: number) {
    const { building, vendor, levels, units, _count, retentionAmount, ...p } = row;
    return {
        ...p,
        retentionAmount: retentionAmount === null ? null : Number(retentionAmount),
        buildingCode: building.code,
        buildingName: building.name,
        vendorCode: vendor.vendorCode,
        vendorName: vendor.name,
        vendorStatus: vendor.status,
        levels,
        units,
        wholeBuilding: !levels.length && !units.length,
        defectCount: _count.defects,
        openDefects,
        ...dlpInfo(row, today),
    };
}
