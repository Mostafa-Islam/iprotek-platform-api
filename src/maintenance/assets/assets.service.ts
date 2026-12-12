/**
 * File: src/maintenance/assets/assets.service.ts
 * Purpose: Assets (equipment) of the company.
 *          Rules:
 *          - asset code (AST-00001) generated here, unique per company (one automatic retry on a race)
 *          - category must be the company's AND of type ASSET (400)
 *          - location: building of the company, level in that building, unit on that level (400)
 *            → UnitsService.assertPlace (core rule, shared)
 *          - status ACTIVE / OUT_OF_SERVICE / DISPOSED is manual; UNDER_MAINTENANCE belongs to work orders:
 *            refreshStatus() sets it while a work order on the asset is IN_PROGRESS / ON_HOLD and clears it
 *            after; a manual change to or from UNDER_MAINTENANCE → 400
 *          - an asset with work orders can't be deleted (409) or moved to another building while a
 *            work order is still open (409)
 *          - PPM: an asset in any PPM plan can't be deleted or moved to another building (409); an asset in an
 *            ACTIVE plan can't be set to Disposed (409) — pause or edit the plan first
 *          create takes an optional `db` (a caller's transaction, used by bulk import).
 *          Warranty (days left, state, alert) is computed here with the company's "today" — asset-rules.ts is the only copy.
 *          Photos / documents: AssetFilesService (Step 29); list and detail return mainPhotoId (thumbnail);
 *          delete removes the stored files after the transaction commits.
 *          Create / edit / delete write an audit row with the same transaction (AuditService). The automatic
 *          Under Maintenance switch is not audited (the work order's timeline records it).
 *          QR labels (Step 30), same scope rule as the asset files (allowsBuilding: "assigned" = my buildings):
 *          - findByCode(): code → id for the /a/<code> scan link; unknown, another company's or outside the
 *            scope → the same 404 (nothing leaks)
 *          - labels(): rows for the print page; codes the user can't see are skipped (only their COUNT is returned)
 *          - costs(): purchase + maintenance cost (labor + parts of the asset's own work orders, cancelled left out)
 *            → only with work-orders.view AND scope all / assigned ("own" never sees company numbers), else { costs: null }
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { actorCan, allowsBuilding, DataScopeService } from "../../auth/data-scope.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { withNameLabel, withPlaceLabel } from "../../audit/audit-labels.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { inTransaction, isTransaction, type Db } from "../../common/db.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { UnitsService } from "../../locations/units/units.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { warrantyInfo } from "./asset-rules.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { normalizeAssetCode, type AssetDto, type AssetFilterDto } from "./asset.schema.js";
import { maintenanceCost } from "../reports/report-math.js";
import { workOrderScopeFilter } from "../work-orders/work-order-scope.js";

// Shown when someone tries to set / clear Under Maintenance by hand
const AUTO_STATUS_MESSAGE = "Under Maintenance is set automatically by work orders — it can't be changed by hand";

// "2026-03-01" → Date; empty → null
const toDate = (d?: string | null) => (d ? new Date(d) : null);

// Names read back for list and detail (category, building, level, unit)
const LIST_INCLUDE = {
    category: { select: { name: true, code: true, color: true } },
    building: { select: { name: true, code: true } },
    level: { select: { name: true } },
    unit: { select: { number: true } },
    files: { where: { isMain: true }, select: { id: true }, take: 1 }, // main photo → thumbnail (Step 29)
} satisfies Prisma.AssetInclude;

@Injectable()
export class AssetsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly units: UnitsService, // core location rules
        private readonly audit: AuditService, // core audit log
        private readonly settings: SettingsService, // core: company "today" (warranty)
        private readonly storage: StorageService, // core: files of a deleted asset
        private readonly scopes: DataScopeService, // core: data scope (QR lookup, labels, costs)
    ) { }

    // Assets of the company, with optional filters (?warranty= = the warranty alert, see asset-rules.ts)
    async findAll(companyCode: string, filter: AssetFilterDto) {
        const { warranty, ...where } = filter;
        const [rows, today] = await Promise.all([
            this.prisma.asset.findMany({ where: { company: { code: companyCode }, ...where }, orderBy: { assetCode: "asc" }, include: LIST_INCLUDE }),
            this.settings.companyToday(companyCode),
        ]);
        const assets = rows.map((r) => flatten(r, today));
        return warranty ? assets.filter((a) => a.warrantyAlert === warranty) : assets;
    }

    // One asset; 404 if missing or another company's
    async findOne(companyCode: string, id: string) {
        const row = await this.prisma.asset.findFirst({ where: { id, company: { code: companyCode } }, include: LIST_INCLUDE });
        if (!row) throw new NotFoundException("Asset not found");
        return flatten(row, await this.settings.companyToday(companyCode));
    }

    // ---------- QR labels (Step 30) ----------

    // Scan link /a/<code> → the asset's id. Unknown code, another company's, or a building outside the
    // user's scope → the SAME 404, so a scan never tells whether the code exists elsewhere
    async findByCode(companyCode: string, userId: string, rawCode: string) {
        const code = normalizeAssetCode(rawCode);
        const asset = code
            ? await this.prisma.asset.findFirst({ where: { assetCode: code, company: { code: companyCode } }, select: { id: true, buildingId: true } })
            : null;
        if (!asset || !allowsBuilding((await this.scopes.actor(userId)).scope, asset.buildingId)) throw new NotFoundException("Asset not found");
        return { id: asset.id };
    }

    // Label rows in the order asked (codes already checked: 1–200, upper-case, no duplicates).
    // Codes not found or outside the scope are left out; only how many is returned (never which ones).
    async labels(companyCode: string, userId: string, codes: string[]) {
        const [actor, rows] = await Promise.all([
            this.scopes.actor(userId),
            this.prisma.asset.findMany({
                where: { assetCode: { in: codes }, company: { code: companyCode } },
                select: { id: true, assetCode: true, name: true, buildingId: true, building: { select: { name: true } }, level: { select: { name: true } }, unit: { select: { number: true } } },
            }),
        ]);
        const byCode = new Map(rows.filter((r) => allowsBuilding(actor.scope, r.buildingId)).map((r) => [r.assetCode, r]));
        const labels = codes
            .map((c) => byCode.get(c))
            .filter((r) => r !== undefined)
            .map((r) => ({ id: r.id, assetCode: r.assetCode, name: r.name, buildingName: r.building.name, levelName: r.level?.name ?? null, unitNumber: r.unit?.number ?? null }));
        return { labels, skipped: codes.length - labels.length };
    }

    // Cost summary of one asset (asset page / scan view): purchase cost + maintenance cost of its own work orders
    // (labor + parts, issued − returned at the frozen cost — the report's partsCost()). Cancelled work orders are
    // left out (their parts went back to stock). SINGLE-mode PPM work orders listing several assets have no single
    // asset → not counted (same rule as the assets report).
    // { costs: null } = not for this user: needs work-orders.view, and scope "own" never sees company-wide numbers
    // (wrapped in an object: Nest sends an empty body for a bare null)
    async costs(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const asset = await this.prisma.asset.findFirst({ where: { id, company: { code: companyCode } }, select: { id: true, buildingId: true, purchaseCost: true } });
        if (!asset || !allowsBuilding(actor.scope, asset.buildingId)) throw new NotFoundException("Asset not found");
        if (!actorCan(actor, "work-orders.view") || actor.scope.kind === "own") return { costs: null };

        const orders = await this.prisma.workOrder.findMany({
            where: { AND: [{ assetId: asset.id, company: { code: companyCode }, status: { not: "CANCELLED" } }, workOrderScopeFilter(actor.scope)] },
            select: { status: true, laborCost: true, parts: { select: { quantity: true, returnedQuantity: true, unitCost: true } } },
        });
        // THE cost rule (report-math.ts), shared with the unit / building history
        const cost = maintenanceCost(orders);
        return {
            costs: {
                purchaseCost: asset.purchaseCost === null ? null : Number(asset.purchaseCost),
                laborCost: cost.laborCost,
                partsCost: cost.partsCost,
                maintenanceCost: cost.total,
                workOrders: cost.workOrders,
            },
        };
    }

    // Adds an asset with the next free asset code
    // db = a caller's transaction (bulk import); default = the shared client
    async create(companyCode: string, dto: AssetDto, db: Db = this.prisma) {
        if (dto.status === "UNDER_MAINTENANCE") throw new BadRequestException(AUTO_STATUS_MESSAGE);
        const place = await this.units.assertPlace(companyCode, dto, db);
        await this.assertCategory(companyCode, dto.categoryId, db);

        // The code is read again on the retry, so a double click gets the next code instead of an error
        return withCodeRetry(
            async () => {
                const used = await db.asset.findMany({ where: { companyId: place.companyId }, select: { assetCode: true } });
                return inTransaction(db, async (tx) => {
                    const asset = await tx.asset.create({
                        data: { ...toData(dto), ...place, assetCode: nextCode("AST-", 5, used.map((a) => a.assetCode)) },
                    });
                    await this.audit.log(tx, {
                        companyId: place.companyId,
                        action: "CREATE",
                        entityType: AUDIT_ENTITY.asset,
                        entityId: asset.id,
                        entityCode: asset.assetCode,
                        summary: `Added asset ${asset.name} (${asset.assetCode})`,
                        places: [place],
                    });
                    return asset;
                });
            },
            undefined,
            !isTransaction(db),
        );
    }

    // Edits an asset (the code never changes; it may move to another place)
    async update(companyCode: string, id: string, dto: AssetDto) {
        const current = await this.findInCompany(companyCode, id);

        // Under Maintenance is owned by work orders: no manual change to or from it
        if ((current.status === "UNDER_MAINTENANCE") !== (dto.status === "UNDER_MAINTENANCE")) {
            throw new BadRequestException(AUTO_STATUS_MESSAGE);
        }

        // Moving to another building would leave its open work orders (and its PPM plans) in the old one
        if (dto.buildingId !== current.buildingId) {
            const open = await this.prisma.workOrder.count({ where: { ...onAsset(id), status: { in: ["OPEN", "IN_PROGRESS", "ON_HOLD"] } } });
            if (open > 0) throw new ConflictException(`This asset has ${open} open work order(s) — finish or cancel them before moving it to another building`);
            await this.assertNoPlans(id, {}, "is in", "remove it from them before moving it to another building");
        }

        // Disposed while an ACTIVE PPM plan still plans work on it
        if (dto.status === "DISPOSED" && current.status !== "DISPOSED") {
            await this.assertNoPlans(id, { status: "ACTIVE" }, "is in", "pause or edit them before disposing of it", "active ");
        }

        const { companyId: _companyId, ...place } = await this.units.assertPlace(companyCode, dto);
        await this.assertCategory(companyCode, dto.categoryId);

        // What changed (category by name, place as "PRL / 03 / U-0301")
        const data = { ...toData(dto), ...place };
        const changes = diffChanges(current, data);
        await withPlaceLabel(this.prisma, changes, current, place);
        await withNameLabel(changes, "categoryId", "category", async (cid) => (await this.prisma.category.findUnique({ where: { id: cid }, select: { name: true } }))?.name);

        return this.prisma.$transaction(async (tx) => {
            const asset = await tx.asset.update({ where: { id }, data });
            if (Object.keys(changes).length) {
                await this.audit.log(tx, {
                    action: changes.status && Object.keys(changes).length === 1 ? "STATUS_CHANGE" : "UPDATE",
                    entityType: AUDIT_ENTITY.asset,
                    entityId: id,
                    entityCode: current.assetCode,
                    summary: changes.status && Object.keys(changes).length === 1 ? `Changed status of ${asset.name} to ${dto.status}` : `Edited asset ${asset.name}`,
                    changes,
                    places: [current, place], // a move shows on the old AND the new place's history
                });
            }
            return asset;
        });
    }

    // Deletes an asset
    async remove(companyCode: string, id: string) {
        const asset = await this.findInCompany(companyCode, id);
        const orders = await this.prisma.workOrder.count({ where: onAsset(id) });
        if (orders > 0) throw new ConflictException(`This asset has ${orders} work order(s) — set it to Disposed instead of deleting`);
        await this.assertNoPlans(id, {}, "is in", "remove it from them before deleting it");
        // Its photos / documents: the rows go with the asset (cascade), the stored files after the commit
        const files = await this.prisma.assetFile.findMany({ where: { assetId: id }, select: { storedName: true } });
        await this.prisma.$transaction(async (tx) => {
            await tx.asset.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.asset, entityId: id, entityCode: asset.assetCode, summary: `Deleted asset ${asset.name}`, places: [asset] });
        });
        await this.storage.removeQuietly(files.map((f) => f.storedName));
        return { ok: true };
    }

    // Work-order automation (called inside the work order's transaction), per asset:
    // a work order IN_PROGRESS / ON_HOLD → ACTIVE becomes UNDER_MAINTENANCE;
    // none left → UNDER_MAINTENANCE goes back to ACTIVE. OUT_OF_SERVICE / DISPOSED are never touched.
    // Returns the changes, so the work order can log them in its activity.
    async refreshStatus(tx: Prisma.TransactionClient, assetIds: (string | null | undefined)[]) {
        const changes: { assetCode: string; status: "ACTIVE" | "UNDER_MAINTENANCE" }[] = [];
        for (const assetId of new Set(assetIds.filter((a): a is string => !!a))) {
            const asset = await tx.asset.findUnique({ where: { id: assetId }, select: { status: true, assetCode: true } });
            if (!asset) continue;
            const busy = await tx.workOrder.count({ where: { ...onAsset(assetId), status: { in: ["IN_PROGRESS", "ON_HOLD"] } } });
            const next = busy > 0 && asset.status === "ACTIVE" ? "UNDER_MAINTENANCE" : busy === 0 && asset.status === "UNDER_MAINTENANCE" ? "ACTIVE" : null;
            if (next) {
                await tx.asset.update({ where: { id: assetId }, data: { status: next } });
                changes.push({ assetCode: asset.assetCode, status: next });
            }
        }
        return changes;
    }

    // ---------- Private helpers ----------

    // Asset of this company by id (from the URL) → 404
    private async findInCompany(companyCode: string, id: string) {
        const asset = await this.prisma.asset.findFirst({ where: { id, company: { code: companyCode } } });
        if (!asset) throw new NotFoundException("Asset not found");
        return asset;
    }

    // 409 when PPM plans use the asset, e.g. "This asset is in 2 active PPM plan(s) (PPM-0001, PPM-0004) — pause or edit them first"
    private async assertNoPlans(id: string, where: Prisma.PpmPlanWhereInput, verb: string, advice: string, kind = "") {
        const plans = await this.prisma.ppmPlan.findMany({ where: { ...where, assets: { some: { id } } }, select: { planNumber: true }, orderBy: { planNumber: "asc" } });
        if (plans.length > 0) {
            const list = plans.slice(0, 3).map((p) => p.planNumber).join(", ") + (plans.length > 3 ? "…" : "");
            throw new ConflictException(`This asset ${verb} ${plans.length} ${kind}PPM plan(s) (${list}) — ${advice}`);
        }
    }

    // Category from the BODY must be this company's (400) and an ASSET category (400)
    private async assertCategory(companyCode: string, categoryId: string, db: Db = this.prisma) {
        const category = await db.category.findFirst({ where: { id: categoryId, company: { code: companyCode } }, select: { type: true } });
        if (!category) throw new BadRequestException("Category not found in your company");
        if (category.type !== "ASSET") throw new BadRequestException("Select an asset category");
    }
}

// Work orders on an asset: its own, and SINGLE-mode PPM work orders listing it
const onAsset = (assetId: string): Prisma.WorkOrderWhereInput => ({ OR: [{ assetId }, { ppmAssets: { some: { id: assetId } } }] });

// Body → database fields (empty → null; location ids are added from assertPlace)
function toData(dto: AssetDto) {
    return {
        name: dto.name,
        categoryId: dto.categoryId,
        brand: dto.brand || null,
        model: dto.model || null,
        serialNumber: dto.serialNumber || null,
        supplier: dto.supplier || null,
        purchaseDate: toDate(dto.purchaseDate),
        purchaseCost: dto.purchaseCost ?? null,
        installDate: toDate(dto.installDate),
        warrantyExpiry: toDate(dto.warrantyExpiry),
        status: dto.status,
        criticality: dto.criticality,
        notes: dto.notes || null,
    };
}

// Flat shape for the front end: names next to the asset fields
// + warrantyDays / warrantyState / warrantyAlert from the company's "today"
function flatten({ category, building, level, unit, files, ...a }: Prisma.AssetGetPayload<{ include: typeof LIST_INCLUDE }>, today: Date) {
    return {
        ...a,
        mainPhotoId: files[0]?.id ?? null, // shown through /api/files/assets/<asset id>/<file id>
        ...warrantyInfo(a.warrantyExpiry, today, a.status),
        categoryName: category.name,
        categoryCode: category.code,
        categoryColor: category.color,
        buildingName: building.name,
        buildingCode: building.code,
        levelName: level?.name ?? null,
        unitNumber: unit?.number ?? null,
    };
}
