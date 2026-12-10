/**
 * File: src/maintenance/parts/parts.service.ts
 * Purpose: Spare parts (Maintenance module) — the catalog, stock per store, and the stock actions
 *          receive / adjust / transfer (all through StockService.move, one transaction each).
 *          Parts, stores and vendors belong to the whole company (like categories): the role's data
 *          scope does NOT filter them. Work orders shown next to a part DO follow the scope.
 *          Rules:
 *          - part code PRT-00001 generated here (withCodeRetry)
 *          - category of type PART (400); default vendor and compatible assets of the company (400)
 *          - quantities: whole numbers for pcs / box / set (400); the unit can't change after stock movements (400)
 *          - stock status from the TOTAL of all stores: Out = 0, Low = above 0 and ≤ reorder level
 *            (same rule for the stats, the list badge and the filter — stock-math.ts)
 *          - receiving sets the part's unit cost to the latest price; every movement keeps its own cost
 *          - an INACTIVE part can't be received or issued (400)
 *          - a part with stock movements can't be deleted (409 → deactivate)
 *          create takes an optional `db` (a caller's transaction, used by bulk import); openingStock() = the
 *          import's "Opening stock" receipt (a RECEIVE movement through StockService, like a normal receipt).
 *          Create / edit / status / delete write an audit row (AuditService); stock movements are audited once,
 *          in StockService.move().
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { withNameLabel } from "../../audit/audit-labels.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { inTransaction, isTransaction, type Db } from "../../common/db.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { workOrderScopeFilter } from "../work-orders/work-orders.service.js";
import type { AdjustDto, PartDto, PartFilterDto, ReceiveDto, TransferDto } from "./part.schema.js";
import { formatQuantity, quantityError, round2, stockStatus, type PartUnit } from "./stock-math.js";
import { StockService, type StockActor } from "./stock.service.js";

// Names and stock read back with every part
const PART_INCLUDE = {
    category: { select: { name: true, color: true } },
    defaultVendor: { select: { id: true, vendorCode: true, name: true, status: true } },
    stock: { orderBy: { store: { name: "asc" } }, select: { storeId: true, quantity: true, store: { select: { name: true, status: true } } } },
    compatibleAssets: { orderBy: { assetCode: "asc" }, select: { id: true, assetCode: true, name: true } },
} satisfies Prisma.PartInclude;
type PartRow = Prisma.PartGetPayload<{ include: typeof PART_INCLUDE }>;

// The part fields the stock actions need
const STOCK_SELECT = { id: true, companyId: true, partCode: true, name: true, unit: true, unitCost: true, status: true } satisfies Prisma.PartSelect;

@Injectable()
export class PartsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: actor name + work-order scope
        private readonly stock: StockService, // same module: the only way stock changes
        private readonly audit: AuditService, // core audit log
    ) { }

    // ---------- Read ----------

    // Parts with filters + the 4 stats (always over ALL parts of the company)
    async findAll(companyCode: string, filter: PartFilterDto) {
        const rows = await this.prisma.part.findMany({ where: { company: { code: companyCode } }, orderBy: { partCode: "asc" }, include: PART_INCLUDE });
        const parts = rows.map(flatten);
        const search = filter.search?.toLowerCase();

        const stats = {
            total: parts.length,
            inactive: parts.filter((p) => p.status === "INACTIVE").length,
            low: parts.filter((p) => p.stockStatus === "LOW").length,
            out: parts.filter((p) => p.stockStatus === "OUT").length,
            stockValue: round2(parts.reduce((sum, p) => sum + p.stockValue, 0)),
        };

        const filtered = parts.filter(
            (p) =>
                (!filter.categoryId || p.categoryId === filter.categoryId) &&
                (!filter.storeId || p.stock.some((s) => s.storeId === filter.storeId && s.quantity > 0)) &&
                (!filter.stock || filter.stock.includes(p.stockStatus)) &&
                (!filter.status || p.status === filter.status) &&
                (!filter.assetId || p.compatibleAssets.some((a) => a.id === filter.assetId)) &&
                (!search || [p.partCode, p.name, p.partNumber ?? "", p.brand ?? ""].some((t) => t.toLowerCase().includes(search))),
        );
        return { stats, parts: filtered };
    }

    // One part + its movements and the work orders it was issued to (those follow the data scope); 404 otherwise
    async findOne(companyCode: string, userId: string, id: string) {
        const row = await this.prisma.part.findFirst({ where: { id, company: { code: companyCode } }, include: PART_INCLUDE });
        if (!row) throw new NotFoundException("Part not found");
        const actor = await this.scopes.actor(userId);

        const [movements, lines] = await Promise.all([
            this.prisma.partMovement.findMany({
                where: { partId: id },
                orderBy: { createdAt: "desc" },
                take: 200,
                select: {
                    id: true,
                    type: true,
                    quantity: true,
                    balanceAfter: true,
                    unitCost: true,
                    reference: true,
                    note: true,
                    actorName: true,
                    createdAt: true,
                    store: { select: { name: true } },
                    toStore: { select: { name: true } },
                    vendor: { select: { id: true, name: true } },
                    workOrder: { select: { id: true, woNumber: true } },
                },
            }),
            this.prisma.workOrderPart.findMany({
                where: { partId: id, workOrder: workOrderScopeFilter(actor.scope) },
                orderBy: { issuedAt: "desc" },
                select: LINE_SELECT,
            }),
        ]);

        return {
            ...flatten(row),
            movements: movements.map(({ store, toStore, vendor, workOrder, ...m }) => ({
                ...m,
                quantity: Number(m.quantity),
                balanceAfter: Number(m.balanceAfter),
                unitCost: m.unitCost === null ? null : Number(m.unitCost),
                storeName: store.name,
                toStoreName: toStore?.name ?? null,
                vendor,
                workOrder,
            })),
            workOrderLines: lines.map(toLine),
        };
    }

    // Asset page: parts used on the asset's work orders (its own and SINGLE-mode PPM ones) inside the scope
    async usage(companyCode: string, userId: string, assetId: string) {
        const actor = await this.scopes.actor(userId);
        const lines = await this.prisma.workOrderPart.findMany({
            where: {
                company: { code: companyCode },
                workOrder: { AND: [workOrderScopeFilter(actor.scope), { OR: [{ assetId }, { ppmAssets: { some: { id: assetId } } }] }] },
            },
            orderBy: { issuedAt: "desc" },
            select: LINE_SELECT,
        });
        return lines.map(toLine);
    }

    // Lists for the part form and the stock dialogs
    // TODO: replace the asset list with a search endpoint (async picker) for big companies
    async formOptions(companyCode: string) {
        const company = { company: { code: companyCode } };
        const [categories, vendors, stores, assets] = await Promise.all([
            this.prisma.category.findMany({ where: { ...company, type: "PART" }, orderBy: { name: "asc" }, select: { id: true, name: true, color: true } }),
            this.prisma.vendor.findMany({ where: company, orderBy: { name: "asc" }, select: { id: true, vendorCode: true, name: true, status: true } }),
            this.prisma.store.findMany({ where: company, orderBy: { name: "asc" }, select: { id: true, name: true, status: true } }),
            this.prisma.asset.findMany({
                where: { ...company, status: { not: "DISPOSED" } },
                orderBy: { assetCode: "asc" },
                select: { id: true, assetCode: true, name: true, building: { select: { name: true } } },
            }),
        ]);
        return { categories, vendors, stores, assets: assets.map(({ building, ...a }) => ({ ...a, buildingName: building.name })) };
    }

    // ---------- Write: catalog ----------

    // New part (ACTIVE, no stock yet) with the next PRT code
    // db = a caller's transaction (bulk import); default = the shared client
    async create(companyCode: string, dto: PartDto, db: Db = this.prisma) {
        const companyId = await this.assertRelations(companyCode, dto, undefined, db);
        return withCodeRetry(async () => {
            const used = await db.part.findMany({ where: { companyId }, select: { partCode: true } });
            return inTransaction(db, async (tx) => {
                const part = await tx.part.create({
                    data: {
                        ...toData(dto),
                        companyId,
                        partCode: nextCode("PRT-", 5, used.map((p) => p.partCode)),
                        compatibleAssets: { connect: dto.compatibleAssetIds.map((id) => ({ id })) },
                    },
                    select: { id: true, partCode: true },
                });
                await this.audit.log(tx, { companyId, action: "CREATE", entityType: AUDIT_ENTITY.part, entityId: part.id, entityCode: part.partCode, summary: `Added part ${dto.name} (${part.partCode})` });
                return part;
            });
        }, undefined, !isTransaction(db));
    }

    // Edits a part (code never changes; the unit only while there is no stock history)
    async update(companyCode: string, id: string, dto: PartDto) {
        const part = await this.findInCompany(companyCode, id);
        await this.assertRelations(companyCode, dto, part.defaultVendorId);
        if (dto.unit !== part.unit) {
            const moves = await this.prisma.partMovement.count({ where: { partId: id } });
            if (moves > 0) throw new BadRequestException("The unit can't change once the part has stock movements");
        }
        // What changed (category / default vendor by name; compatible assets by count)
        const before = await this.prisma.part.findUniqueOrThrow({ where: { id }, include: { compatibleAssets: { select: { id: true } } } });
        const changes = diffChanges(before, toData(dto));
        await withNameLabel(changes, "categoryId", "category", async (cid) => (await this.prisma.category.findUnique({ where: { id: cid }, select: { name: true } }))?.name);
        await withNameLabel(changes, "defaultVendorId", "defaultVendor", async (vid) => (await this.prisma.vendor.findUnique({ where: { id: vid }, select: { name: true } }))?.name);
        const oldAssets = before.compatibleAssets.map((a) => a.id).sort().join();
        if (oldAssets !== [...new Set(dto.compatibleAssetIds)].sort().join()) {
            changes.compatibleAssets = { from: `${before.compatibleAssets.length} asset(s)`, to: `${new Set(dto.compatibleAssetIds).size} asset(s)` };
        }

        await this.prisma.$transaction(async (tx) => {
            await tx.part.update({
                where: { id },
                data: { ...toData(dto), compatibleAssets: { set: dto.compatibleAssetIds.map((a) => ({ id: a })) } },
            });
            if (Object.keys(changes).length) {
                await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.part, entityId: id, entityCode: part.partCode, summary: `Edited part ${dto.name}`, changes });
            }
        });
        return { ok: true };
    }

    // Activate / deactivate (inactive = no receipts or issues; the stock stays)
    async setStatus(companyCode: string, id: string, status: "ACTIVE" | "INACTIVE") {
        const part = await this.findInCompany(companyCode, id);
        await this.prisma.$transaction(async (tx) => {
            await tx.part.update({ where: { id }, data: { status } });
            await this.audit.log(tx, {
                action: "STATUS_CHANGE",
                entityType: AUDIT_ENTITY.part,
                entityId: id,
                entityCode: part.partCode,
                summary: `${status === "ACTIVE" ? "Activated" : "Deactivated"} part ${part.name}`,
                changes: { status: { from: part.status, to: status } },
            });
        });
        return { ok: true };
    }

    // Only a part that never moved (its history and work-order costs point at it)
    async remove(companyCode: string, id: string) {
        const part = await this.findInCompany(companyCode, id);
        const moves = await this.prisma.partMovement.count({ where: { partId: id } });
        if (moves > 0) throw new ConflictException(`${part.partCode} has ${moves} stock movement(s) — deactivate it instead of deleting`);
        await this.prisma.$transaction(async (tx) => {
            await tx.part.delete({ where: { id } }); // stock rows (all 0) go with it
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.part, entityId: id, entityCode: part.partCode, summary: `Deleted part ${part.name}` });
        });
        return { ok: true };
    }

    // ---------- Write: stock ----------

    // Stock in from a vendor; the part's unit cost becomes the price paid
    async receive(companyCode: string, userId: string, id: string, dto: ReceiveDto) {
        const part = await this.findForStock(companyCode, id);
        if (part.status !== "ACTIVE") throw new BadRequestException(`${part.partCode} is inactive — activate it before receiving stock`);
        this.assertQuantity(dto.quantity, part.unit);
        if (dto.vendorId) {
            const vendor = await this.prisma.vendor.findFirst({ where: { id: dto.vendorId, companyId: part.companyId }, select: { status: true, name: true } });
            if (!vendor) throw new BadRequestException("Vendor not found in your company");
            if (vendor.status !== "ACTIVE") throw new BadRequestException(`${vendor.name} is inactive`);
        }
        const actor = await this.actorOf(userId);

        return this.prisma.$transaction(async (tx) => {
            const result = await this.stock.move(tx, {
                companyId: part.companyId,
                part,
                move: { type: "RECEIVE", storeId: dto.storeId, quantity: dto.quantity },
                unitCost: dto.unitCost,
                vendorId: dto.vendorId,
                reference: dto.reference,
                note: dto.note,
                actor,
            });
            await tx.part.update({ where: { id }, data: { unitCost: dto.unitCost } }); // latest price
            return { ok: true, message: `Received ${formatQuantity(dto.quantity, part.unit)} into ${result.storeName}` };
        });
    }

    // Count correction in one store (reason required); the movement keeps the signed difference
    async adjust(companyCode: string, userId: string, id: string, dto: AdjustDto) {
        const part = await this.findForStock(companyCode, id);
        this.assertQuantity(dto.newQuantity, part.unit, true);
        const actor = await this.actorOf(userId);
        return this.prisma.$transaction(async (tx) => {
            const result = await this.stock.move(tx, {
                companyId: part.companyId,
                part,
                move: { type: "ADJUST", storeId: dto.storeId, newQuantity: dto.newQuantity },
                unitCost: Number(part.unitCost),
                note: dto.reason,
                actor,
            });
            return { ok: true, message: `${result.storeName} now has ${formatQuantity(dto.newQuantity, part.unit)}` };
        });
    }

    // Store to store (never below 0 in the "from" store)
    async transfer(companyCode: string, userId: string, id: string, dto: TransferDto) {
        const part = await this.findForStock(companyCode, id);
        this.assertQuantity(dto.quantity, part.unit);
        const actor = await this.actorOf(userId);
        return this.prisma.$transaction(async (tx) => {
            const result = await this.stock.move(tx, {
                companyId: part.companyId,
                part,
                move: { type: "TRANSFER", storeId: dto.fromStoreId, toStoreId: dto.toStoreId, quantity: dto.quantity },
                unitCost: Number(part.unitCost),
                note: dto.note,
                actor,
            });
            return { ok: true, message: `Moved ${formatQuantity(dto.quantity, part.unit)} from ${result.storeName} to ${result.toStoreName}` };
        });
    }

    // Bulk import: "Opening stock" of a part just created in the import's transaction = a RECEIVE into one
    // store at the part's unit cost (same rules as a receipt: ACTIVE store, quantity fits the unit)
    async openingStock(tx: Prisma.TransactionClient, partId: string, storeId: string, quantity: number, actor: StockActor) {
        const part = await tx.part.findUniqueOrThrow({ where: { id: partId }, select: STOCK_SELECT });
        this.assertQuantity(quantity, part.unit);
        await this.stock.move(tx, {
            companyId: part.companyId,
            part,
            move: { type: "RECEIVE", storeId, quantity },
            unitCost: Number(part.unitCost),
            reference: "Opening stock",
            note: "Bulk import",
            actor,
        });
    }

    // ---------- Private helpers ----------

    // Part of this company by id (from the URL) → 404
    private async findInCompany(companyCode: string, id: string) {
        const part = await this.prisma.part.findFirst({
            where: { id, company: { code: companyCode } },
            select: { id: true, partCode: true, name: true, status: true, unit: true, defaultVendorId: true },
        });
        if (!part) throw new NotFoundException("Part not found");
        return part;
    }

    // Part with what the stock actions need → 404
    private async findForStock(companyCode: string, id: string) {
        const part = await this.prisma.part.findFirst({ where: { id, company: { code: companyCode } }, select: STOCK_SELECT });
        if (!part) throw new NotFoundException("Part not found");
        return part;
    }

    // Login name for the movement history
    private async actorOf(userId: string) {
        const actor = await this.scopes.actor(userId);
        return { userId: actor.userId, name: actor.name };
    }

    // Quantity rule for the part's unit → 400
    private assertQuantity(quantity: number, unit: PartUnit, allowZero = false) {
        const error = quantityError(quantity, unit, { allowZero });
        if (error) throw new BadRequestException(error);
    }

    // Ids from the BODY: category (PART), default vendor (ACTIVE when newly chosen), compatible assets → 400.
    // Returns the company id.
    private async assertRelations(companyCode: string, dto: PartDto, currentVendorId?: string | null, db: Db = this.prisma) {
        const company = await db.company.findUnique({ where: { code: companyCode }, select: { id: true } });
        if (!company) throw new NotFoundException("Company not found");

        const category = await db.category.findFirst({ where: { id: dto.categoryId, companyId: company.id }, select: { type: true } });
        if (!category || category.type !== "PART") throw new BadRequestException("Select a part category");

        if (dto.defaultVendorId) {
            const vendor = await db.vendor.findFirst({ where: { id: dto.defaultVendorId, companyId: company.id }, select: { status: true, name: true } });
            if (!vendor) throw new BadRequestException("Vendor not found in your company");
            if (vendor.status !== "ACTIVE" && dto.defaultVendorId !== currentVendorId) throw new BadRequestException(`${vendor.name} is inactive`);
        }

        const assetIds = [...new Set(dto.compatibleAssetIds)];
        if (assetIds.length) {
            const found = await db.asset.count({ where: { id: { in: assetIds }, companyId: company.id } });
            if (found !== assetIds.length) throw new BadRequestException("One or more assets are not in your company");
        }

        // The reorder level follows the unit's rule too (no 2.5 boxes)
        this.assertQuantity(dto.minQuantity, dto.unit, true);
        return company.id;
    }
}

// Work-order line fields (part page + asset page)
const LINE_SELECT = {
    id: true,
    quantity: true,
    returnedQuantity: true,
    unitCost: true,
    issuedAt: true,
    issuedByName: true,
    part: { select: { id: true, partCode: true, name: true, unit: true } },
    store: { select: { name: true } },
    workOrder: { select: { id: true, woNumber: true, title: true, status: true } },
} satisfies Prisma.WorkOrderPartSelect;

// Decimal → number, + the cost still used (issued − returned) × the frozen unit cost
function toLine({ store, ...l }: Prisma.WorkOrderPartGetPayload<{ select: typeof LINE_SELECT }>) {
    const quantity = Number(l.quantity);
    const returnedQuantity = Number(l.returnedQuantity);
    const unitCost = Number(l.unitCost);
    return { ...l, quantity, returnedQuantity, unitCost, storeName: store.name, cost: round2((quantity - returnedQuantity) * unitCost) };
}

// Body → database fields (empty → null)
function toData(dto: PartDto) {
    return {
        name: dto.name,
        categoryId: dto.categoryId,
        partNumber: dto.partNumber || null,
        brand: dto.brand || null,
        unit: dto.unit,
        unitCost: dto.unitCost,
        defaultVendorId: dto.defaultVendorId || null,
        minQuantity: dto.minQuantity,
        notes: dto.notes || null,
    };
}

// Flat shape for the front end: numbers instead of Decimals, total on hand, status and value
function flatten({ category, defaultVendor, stock, ...p }: PartRow) {
    const unitCost = Number(p.unitCost);
    const minQuantity = Number(p.minQuantity);
    const rows = stock.map((s) => ({ storeId: s.storeId, storeName: s.store.name, storeStatus: s.store.status, quantity: Number(s.quantity) }));
    const onHand = round2(rows.reduce((sum, s) => sum + s.quantity, 0));
    return {
        ...p,
        unitCost,
        minQuantity,
        categoryName: category.name,
        categoryColor: category.color,
        defaultVendor,
        stock: rows,
        onHand,
        stockStatus: stockStatus(onHand, minQuantity),
        stockValue: round2(onHand * unitCost),
    };
}
