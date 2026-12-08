/**
 * File: src/import/lookups.ts
 * Purpose: Readable codes in a file → ids, for every importer (core and modules may use them):
 *          building code (and the user's data scope), level code, unit number, category code of a type.
 *          They read through the import's transaction, so records made by earlier rows are found too.
 *          Problems are added to the row's RowReader (per column); null = not found.
 */
import type { CategoryType } from "../generated/prisma/client.js";
import { allowsBuilding, type Actor } from "../auth/data-scope.js";
import { normalizeLevelCode } from "../locations/levels/level-code.js";
import type { ImportContext } from "./import.types.js";
import type { RowReader } from "./row-helpers.js";

// Exact text, any case
const anyCase = (value: string) => ({ equals: value, mode: "insensitive" as const });

// Building codes the user may import into (template dropdown): all, or "assigned" buildings only
export async function buildingCodes(ctx: Pick<ImportContext, "tx">, companyId: string, actor: Actor) {
    const buildings = await ctx.tx.building.findMany({ where: { companyId }, select: { id: true, code: true }, orderBy: { code: "asc" } });
    return buildings.filter((b) => allowsBuilding(actor.scope, b.id)).map((b) => b.code);
}

// Category codes of one type (template dropdown)
export async function categoryCodes(ctx: Pick<ImportContext, "tx">, companyId: string, type: CategoryType) {
    const rows = await ctx.tx.category.findMany({ where: { companyId, type }, select: { code: true }, orderBy: { code: "asc" } });
    return rows.map((c) => c.code);
}

// Building by code → also inside the user's data scope ("assigned" admins: their buildings only)
export async function findBuilding(ctx: ImportContext, r: RowReader, column: string, code = r.text(column)) {
    if (!code) return null;
    const building = await ctx.tx.building.findFirst({ where: { companyId: ctx.companyId, code: anyCase(code) }, select: { id: true, code: true } });
    if (!building) {
        r.add(column, `Building "${code}" not found`);
        return null;
    }
    if (!allowsBuilding(ctx.actor.scope, building.id)) {
        r.add(column, `Building ${building.code} is not one of your buildings`);
        return null;
    }
    return building;
}

// Level by code in a building ("3" = "03"); wrong format / not found → issue
export async function findLevel(ctx: ImportContext, r: RowReader, column: string, buildingId: string, buildingCode: string) {
    const text = r.text(column);
    if (!text) return null;
    const code = normalizeLevelCode(text);
    if (!code) {
        r.add(column, `"${text}" is not a level code — use B1, G, 01, 02 … or R`);
        return null;
    }
    const level = await ctx.tx.level.findFirst({ where: { buildingId, code }, select: { id: true, code: true } });
    if (!level) r.add(column, `Level ${code} not found in ${buildingCode}`);
    return level;
}

// Unit (or common area) by number in a building
export async function findUnit(ctx: ImportContext, r: RowReader, column: string, buildingId: string, buildingCode: string) {
    const number = r.text(column);
    if (!number) return null;
    const unit = await ctx.tx.unit.findFirst({
        where: { buildingId, number: anyCase(number) },
        select: { id: true, number: true, levelId: true, category: true },
    });
    if (!unit) r.add(column, `Unit ${number} not found in ${buildingCode}`);
    return unit;
}

// Category by code (or name) of one type
export async function findCategory(ctx: ImportContext, r: RowReader, column: string, type: CategoryType, kind: string, code = r.text(column)) {
    if (!code) return null;
    const category = await ctx.tx.category.findFirst({
        where: { companyId: ctx.companyId, type, OR: [{ code: anyCase(code) }, { name: anyCase(code) }] },
        select: { id: true, code: true },
    });
    if (!category) r.add(column, `No ${kind} category with code "${code}" — see Settings → Categories`);
    return category;
}
