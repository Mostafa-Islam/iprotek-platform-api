/**
 * File: src/maintenance/categories/categories.service.ts
 * Purpose: Categories of the company for 5 types: ASSET, PART, WORK_ORDER, PM, DEFECT (Step 36)
 *          (managed in Settings → Categories).
 *          Rules: name (any case) and code unique per company AND type (409);
 *          type and code can't change; a category in use (assets, work orders, PPM plans, parts, vendor services, defects)
 *          can't be deleted (409).
 */
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { CategoryType } from "../../generated/prisma/client.js";
import { diffChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { CategoryDto, CategoryFilterDto, UpdateCategoryDto } from "./category.schema.js";

// Words used in messages
const TYPE_LABEL: Record<CategoryType, string> = { ASSET: "asset", PART: "part", WORK_ORDER: "work order", PM: "PM", DEFECT: "defect" };

@Injectable()
export class CategoriesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService, // core audit log
    ) { }

    // Categories (optionally of one type), with how many records use each one
    async findAll(companyCode: string, filter: CategoryFilterDto) {
        const rows = await this.prisma.category.findMany({
            where: { company: { code: companyCode }, ...(filter.type ? { type: filter.type } : {}) },
            orderBy: [{ type: "asc" }, { name: "asc" }],
            include: { _count: { select: { assets: true, workOrders: true, ppmPlans: true, ppmWorkPlans: true, parts: true, vendors: true, defects: true } } },
        });
        // Parts (type PART), vendors offering it as a service (type WORK_ORDER) and defects (type DEFECT) count too
        return rows.map(({ _count, ...c }) => ({
            ...c,
            usedBy: _count.assets + _count.workOrders + _count.ppmPlans + _count.ppmWorkPlans + _count.parts + _count.vendors + _count.defects,
        }));
    }

    async create(companyCode: string, dto: CategoryDto) {
        await this.assertNameFree(companyCode, dto.type, dto.name);
        await this.assertCodeFree(companyCode, dto.type, dto.code);
        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const category = await tx.category.create({
                        data: { ...dto, description: dto.description || null, company: { connect: { code: companyCode } } },
                    });
                    await this.audit.log(tx, {
                        action: "CREATE",
                        entityType: AUDIT_ENTITY.category,
                        entityId: category.id,
                        entityCode: category.code,
                        summary: `Added ${TYPE_LABEL[dto.type]} category ${category.name}`,
                    });
                    return category;
                }),
            `A ${TYPE_LABEL[dto.type]} category with this name or code already exists`,
        );
    }

    // Edits name, description, color (type and code never change)
    async update(companyCode: string, id: string, dto: UpdateCategoryDto) {
        const category = await this.findInCompany(companyCode, id);
        await this.assertNameFree(companyCode, category.type, dto.name, id);
        const data = { ...dto, description: dto.description || null };
        const changes = diffChanges(category, data);
        return withUniqueCheck(
            () =>
                this.prisma.$transaction(async (tx) => {
                    const updated = await tx.category.update({ where: { id }, data });
                    if (Object.keys(changes).length) {
                        await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.category, entityId: id, entityCode: category.code, summary: `Edited ${TYPE_LABEL[category.type]} category ${category.name}`, changes });
                    }
                    return updated;
                }),
            `A ${TYPE_LABEL[category.type]} category named "${dto.name}" already exists`,
        );
    }

    // Not while records use it (Asset → Category is NoAction)
    async remove(companyCode: string, id: string) {
        const category = await this.findInCompany(companyCode, id);
        const assets = await this.prisma.asset.count({ where: { categoryId: id } });
        if (assets > 0) {
            throw new ConflictException(`This category is used by ${assets} asset(s) — move them to another category first`);
        }
        const workOrders = await this.prisma.workOrder.count({ where: { categoryId: id } });
        if (workOrders > 0) {
            throw new ConflictException(`This category is used by ${workOrders} work order(s) — move them to another category first`);
        }
        // PM category of a plan, or the work-order category copied by a plan
        const plans = await this.prisma.ppmPlan.count({ where: { OR: [{ categoryId: id }, { workOrderCategoryId: id }] } });
        if (plans > 0) {
            throw new ConflictException(`This category is used by ${plans} PPM plan(s) — move them to another category first`);
        }
        const parts = await this.prisma.part.count({ where: { categoryId: id } });
        if (parts > 0) {
            throw new ConflictException(`This category is used by ${parts} part(s) — move them to another category first`);
        }
        // A vendor service: the link would just disappear → ask first, like the other uses
        const vendors = await this.prisma.vendor.count({ where: { services: { some: { id } } } });
        if (vendors > 0) {
            throw new ConflictException(`This category is a service of ${vendors} vendor(s) — remove it from them first`);
        }
        const defects = await this.prisma.defect.count({ where: { categoryId: id } });
        if (defects > 0) {
            throw new ConflictException(`This category is used by ${defects} defect(s) — move them to another category first`);
        }
        await this.prisma.$transaction(async (tx) => {
            await tx.category.delete({ where: { id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.category, entityId: id, entityCode: category.code, summary: `Deleted ${TYPE_LABEL[category.type]} category ${category.name}` });
        });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Category of this company by id (from the URL) → 404
    private async findInCompany(companyCode: string, id: string) {
        const category = await this.prisma.category.findFirst({ where: { id, company: { code: companyCode } } });
        if (!category) throw new NotFoundException("Category not found");
        return category;
    }

    // Name unique per company and type, ignoring upper / lower case (except this category when editing)
    private async assertNameFree(companyCode: string, type: CategoryType, name: string, exceptId?: string) {
        const taken = await this.prisma.category.findFirst({
            where: { company: { code: companyCode }, type, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        if (taken) throw new ConflictException(`A ${TYPE_LABEL[type]} category named "${name}" already exists`);
    }

    // Code unique per company and type (already upper-case from the schema)
    private async assertCodeFree(companyCode: string, type: CategoryType, code: string) {
        const taken = await this.prisma.category.findFirst({ where: { company: { code: companyCode }, type, code }, select: { id: true } });
        if (taken) throw new ConflictException(`The ${TYPE_LABEL[type]} category code "${code}" is already used`);
    }
}
