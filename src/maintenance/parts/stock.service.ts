/**
 * File: src/maintenance/parts/stock.service.ts
 * Purpose: The ONE place where part stock changes (Maintenance module). Every receive / issue / return /
 *          adjust / transfer goes through move(), inside the caller's transaction:
 *          - the rules come from stock-math.ts (same code as the unit tests)
 *          - decreases are conditional updates ("… where quantity >= n"): two clicks at the same moment can't
 *            both pass, and stock never goes below 0 → 409 "Only 3 pcs left in Main Store"
 *          - ADJUST only applies when the quantity is still the one that was read (409 otherwise)
 *          - an INACTIVE store can't receive, issue or get transfers (it can still be counted / emptied)
 *          - writes one PartMovement row with its own unit cost and the balance left in the store
 */
import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { formatQuantity, round2, stockChanges, StockShortError, type PartUnit, type StockMove } from "./stock-math.js";

// Who made the movement (null user = "System", e.g. returns when a work order is cancelled)
export type StockActor = { userId: string | null; name: string };

// One movement to record
export type StockMoveInput = {
    companyId: string;
    part: { id: string; unit: PartUnit };
    move: StockMove;
    unitCost?: number | null; // RECEIVE: the price paid; ISSUE / RETURN: the line's frozen cost
    vendorId?: string | null;
    workOrderId?: string | null;
    workOrderPartId?: string | null;
    reference?: string | null;
    note?: string | null;
    actor: StockActor;
};

// Moves that need an ACTIVE store to put stock in / take stock from
const NEEDS_ACTIVE: Record<StockMove["type"], "from" | "to" | null> = {
    RECEIVE: "from", // the receiving store ("storeId")
    ISSUE: "from",
    RETURN: null, // always goes back where it came from
    ADJUST: null, // counting is always allowed
    TRANSFER: "to",
};

@Injectable()
export class StockService {
    // Applies one movement inside "tx" and records it. Returns the quantity left in move.storeId.
    async move(tx: Prisma.TransactionClient, input: StockMoveInput) {
        const { move, part } = input;
        const storeIds = move.type === "TRANSFER" ? [move.storeId, move.toStoreId] : [move.storeId];

        // Stores must be this company's
        const stores = await tx.store.findMany({ where: { id: { in: storeIds }, companyId: input.companyId }, select: { id: true, name: true, status: true } });
        if (stores.length !== new Set(storeIds).size) throw new BadRequestException("Store not found in your company");
        const storeName = (id: string) => stores.find((s) => s.id === id)?.name ?? "the store";
        const check = NEEDS_ACTIVE[move.type];
        const mustBeActive = check === "from" ? [move.storeId] : check === "to" && move.type === "TRANSFER" ? [move.toStoreId] : [];
        for (const id of mustBeActive) {
            if (stores.find((s) => s.id === id)?.status !== "ACTIVE") throw new BadRequestException(`${storeName(id)} is inactive — activate it in Settings → Stores first`);
        }

        // Current quantities → the changes (StockShortError when a store would go below 0)
        const rows = await tx.partStock.findMany({ where: { partId: part.id, storeId: { in: storeIds } }, select: { storeId: true, quantity: true } });
        const levels = Object.fromEntries(rows.map((r) => [r.storeId, Number(r.quantity)]));
        const short = (storeId: string, available: number) =>
            new ConflictException(available > 0 ? `Only ${formatQuantity(available, part.unit)} left in ${storeName(storeId)}` : `None left in ${storeName(storeId)}`);
        let changes;
        try {
            changes = stockChanges(move, levels);
        } catch (e) {
            if (e instanceof StockShortError) throw short(e.storeId, e.available);
            throw new BadRequestException((e as Error).message);
        }

        // Apply each change to the database (conditional → safe against a second click)
        for (const c of changes) {
            if (move.type === "ADJUST") {
                await this.setCounted(tx, input.companyId, part.id, c.storeId, levels[c.storeId], move.newQuantity);
            } else if (c.delta < 0) {
                const done = await tx.partStock.updateMany({
                    where: { partId: part.id, storeId: c.storeId, quantity: { gte: -c.delta } },
                    data: { quantity: { decrement: -c.delta } },
                });
                if (done.count === 0) {
                    const now = await tx.partStock.findUnique({ where: { partId_storeId: { partId: part.id, storeId: c.storeId } }, select: { quantity: true } });
                    throw short(c.storeId, Number(now?.quantity ?? 0));
                }
            } else if (c.delta > 0) {
                await tx.partStock.upsert({
                    where: { partId_storeId: { partId: part.id, storeId: c.storeId } },
                    create: { companyId: input.companyId, partId: part.id, storeId: c.storeId, quantity: c.delta },
                    update: { quantity: { increment: c.delta } },
                });
            }
        }

        // Balance left in the main store of the movement (history column)
        const after = await tx.partStock.findUnique({ where: { partId_storeId: { partId: part.id, storeId: move.storeId } }, select: { quantity: true } });
        const balanceAfter = Number(after?.quantity ?? 0);
        const quantity = move.type === "ADJUST" ? round2(move.newQuantity - (levels[move.storeId] ?? 0)) : move.quantity;

        await tx.partMovement.create({
            data: {
                companyId: input.companyId,
                type: move.type,
                partId: part.id,
                storeId: move.storeId,
                toStoreId: move.type === "TRANSFER" ? move.toStoreId : null,
                quantity,
                balanceAfter,
                unitCost: input.unitCost ?? null,
                vendorId: input.vendorId ?? null,
                workOrderId: input.workOrderId ?? null,
                workOrderPartId: input.workOrderPartId ?? null,
                reference: input.reference || null,
                note: input.note || null,
                userId: input.actor.userId,
                actorName: input.actor.name,
            },
        });
        return { balanceAfter, storeName: storeName(move.storeId), toStoreName: move.type === "TRANSFER" ? storeName(move.toStoreId) : null };
    }

    // ADJUST: sets the counted quantity only if nobody changed the stock since it was read
    private async setCounted(tx: Prisma.TransactionClient, companyId: string, partId: string, storeId: string, wasRead: number | undefined, counted: number) {
        if (wasRead === undefined) {
            // No row yet (never stocked here) → create it; a parallel create hits the unique index → 409
            try {
                await tx.partStock.create({ data: { companyId, partId, storeId, quantity: counted } });
            } catch {
                throw new ConflictException("The stock changed while you were counting — reload and try again");
            }
            return;
        }
        const done = await tx.partStock.updateMany({ where: { partId, storeId, quantity: wasRead }, data: { quantity: counted } });
        if (done.count === 0) throw new ConflictException("The stock changed while you were counting — reload and try again");
    }
}
