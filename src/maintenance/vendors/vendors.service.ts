/**
 * File: src/maintenance/vendors/vendors.service.ts
 * Purpose: Vendors = external contractors / suppliers (Maintenance module). They sell parts (receipts)
 *          and can be assigned to work orders (setting "vendor" in Settings → Work Orders).
 *          Rules:
 *          - vendor code VEN-0001 generated here (withCodeRetry)
 *          - name (any case) and email unique per company (409)
 *          - services = WORK_ORDER categories of the company (400)
 *          - INACTIVE = not offered for new work orders, receipts or as a default vendor
 *          - a vendor used by parts, stock receipts or work orders can't be deleted (409 → deactivate)
 *          Vendors belong to the whole company (no data scope), like categories.
 *          create takes an optional `db` (a caller's transaction, used by bulk import).
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { isTransaction, type Db } from "../../common/db.js";
import { withUniqueCheck } from "../../common/prisma-errors.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { VendorDto, VendorFilterDto } from "./vendor.schema.js";

// Services and usage counts read back with every vendor
const LIST_INCLUDE = {
    services: { orderBy: { name: "asc" }, select: { id: true, name: true, color: true } },
    _count: { select: { parts: true, movements: true, workOrders: true } },
} satisfies Prisma.VendorInclude;

@Injectable()
export class VendorsService {
    constructor(private readonly prisma: PrismaService) { }

    // Vendors of the company with optional filters
    async findAll(companyCode: string, filter: VendorFilterDto) {
        const search = filter.search;
        const rows = await this.prisma.vendor.findMany({
            where: {
                company: { code: companyCode },
                ...(filter.serviceId ? { services: { some: { id: filter.serviceId } } } : {}),
                ...(filter.status ? { status: filter.status } : {}),
                ...(search
                    ? {
                          OR: [
                              { name: { contains: search, mode: "insensitive" } },
                              { vendorCode: { contains: search, mode: "insensitive" } },
                              { contactPerson: { contains: search, mode: "insensitive" } },
                          ],
                      }
                    : {}),
            },
            orderBy: { vendorCode: "asc" },
            include: LIST_INCLUDE,
        });
        return rows.map(flatten);
    }

    // One vendor; 404 if missing or another company's
    async findOne(companyCode: string, id: string) {
        const row = await this.prisma.vendor.findFirst({ where: { id, company: { code: companyCode } }, include: LIST_INCLUDE });
        if (!row) throw new NotFoundException("Vendor not found");
        return flatten(row);
    }

    // Services offered in the form = the company's WORK_ORDER categories (a vendor admin may not have categories.view)
    async formOptions(companyCode: string) {
        const services = await this.prisma.category.findMany({
            where: { company: { code: companyCode }, type: "WORK_ORDER" },
            orderBy: { name: "asc" },
            select: { id: true, name: true, color: true },
        });
        return { services };
    }

    // New vendor (ACTIVE) with the next VEN code
    // db = a caller's transaction (bulk import); default = the shared client
    async create(companyCode: string, dto: VendorDto, db: Db = this.prisma) {
        const companyId = await this.assertServices(companyCode, dto.serviceIds, db);
        await this.assertFree(companyId, dto, undefined, db);
        return withCodeRetry(async () => {
            const used = await db.vendor.findMany({ where: { companyId }, select: { vendorCode: true } });
            return db.vendor.create({
                data: {
                    ...toData(dto),
                    companyId,
                    vendorCode: nextCode("VEN-", 4, used.map((v) => v.vendorCode)),
                    services: { connect: dto.serviceIds.map((id) => ({ id })) },
                },
                select: { id: true, vendorCode: true, name: true },
            });
        }, undefined, !isTransaction(db));
    }

    // Edits a vendor (the code never changes); "set" replaces the services
    async update(companyCode: string, id: string, dto: VendorDto) {
        await this.findInCompany(companyCode, id);
        const companyId = await this.assertServices(companyCode, dto.serviceIds);
        await this.assertFree(companyId, dto, id);
        await withUniqueCheck(
            () => this.prisma.vendor.update({ where: { id }, data: { ...toData(dto), services: { set: dto.serviceIds.map((s) => ({ id: s })) } } }),
            "Another vendor already uses this name or email",
        );
        return { ok: true };
    }

    // Activate / deactivate (inactive vendors stay on old work orders and receipts)
    async setStatus(companyCode: string, id: string, status: "ACTIVE" | "INACTIVE") {
        await this.findInCompany(companyCode, id);
        await this.prisma.vendor.update({ where: { id }, data: { status } });
        return { ok: true };
    }

    // Not while parts, receipts or work orders point at it
    async remove(companyCode: string, id: string) {
        const vendor = await this.findInCompany(companyCode, id);
        const [parts, receipts, workOrders] = await Promise.all([
            this.prisma.part.count({ where: { defaultVendorId: id } }),
            this.prisma.partMovement.count({ where: { vendorId: id } }),
            this.prisma.workOrder.count({ where: { vendorId: id } }),
        ]);
        const used = [parts && `${parts} part(s)`, receipts && `${receipts} stock receipt(s)`, workOrders && `${workOrders} work order(s)`].filter(Boolean);
        if (used.length) throw new ConflictException(`${vendor.name} is used by ${used.join(", ")} — deactivate instead of deleting`);
        await this.prisma.vendor.delete({ where: { id } });
        return { ok: true };
    }

    // ---------- Private helpers ----------

    // Vendor of this company by id (from the URL) → 404
    private async findInCompany(companyCode: string, id: string) {
        const vendor = await this.prisma.vendor.findFirst({ where: { id, company: { code: companyCode } }, select: { id: true, name: true } });
        if (!vendor) throw new NotFoundException("Vendor not found");
        return vendor;
    }

    // Services from the BODY must be WORK_ORDER categories of this company → 400. Returns the company id.
    private async assertServices(companyCode: string, serviceIds: string[], db: Db = this.prisma) {
        const company = await db.company.findUnique({ where: { code: companyCode }, select: { id: true } });
        if (!company) throw new NotFoundException("Company not found");
        const ids = [...new Set(serviceIds)];
        if (ids.length) {
            const found = await db.category.count({ where: { id: { in: ids }, companyId: company.id, type: "WORK_ORDER" } });
            if (found !== ids.length) throw new BadRequestException("Services must be work-order categories of your company");
        }
        return company.id;
    }

    // Name (any case) and email unique per company (except this vendor when editing) → 409
    private async assertFree(companyId: string, dto: VendorDto, exceptId?: string, db: Db = this.prisma) {
        const notMe = exceptId ? { id: { not: exceptId } } : {};
        const name = await db.vendor.findFirst({ where: { companyId, name: { equals: dto.name, mode: "insensitive" }, ...notMe }, select: { id: true } });
        if (name) throw new ConflictException(`A vendor named "${dto.name}" already exists`);
        if (dto.email) {
            const email = await db.vendor.findFirst({ where: { companyId, email: dto.email.toLowerCase(), ...notMe }, select: { id: true } });
            if (email) throw new ConflictException(`Email "${dto.email}" is already used by another vendor`);
        }
    }
}

// Body → database fields (empty → null, email lower-case)
function toData(dto: VendorDto) {
    return {
        name: dto.name,
        contactPerson: dto.contactPerson || null,
        phone: dto.phone,
        email: dto.email ? dto.email.toLowerCase() : null,
        crNumber: dto.crNumber || null,
        address: dto.address || null,
        notes: dto.notes || null,
    };
}

// Flat shape for the front end: usage counts next to the fields
function flatten({ _count, ...v }: Prisma.VendorGetPayload<{ include: typeof LIST_INCLUDE }>) {
    return { ...v, partCount: _count.parts, receiptCount: _count.movements, workOrderCount: _count.workOrders };
}
