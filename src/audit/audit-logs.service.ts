/**
 * File: src/audit/audit-logs.service.ts
 * Purpose: Reads the audit log of ONE company (CORE): the filtered, paged list, the filter lists (actors,
 *          entity types), the history of one record, and the Excel export (which logs an EXPORT row itself).
 *          Kept apart from AuditService (writes) because it needs SettingsService (company time zone), and
 *          SettingsService itself writes audit rows → no circular dependency.
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import ExcelJS from "exceljs";
import type { AuditActorType, Prisma } from "../generated/prisma/client.js";
import { zonedDayRange } from "../common/time-zone.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import type { AuditChanges } from "./audit-redact.js";
import type { AuditFilterDto } from "./audit.schema.js";
import { AuditService } from "./audit.service.js";
import { AUDIT_ENTITY } from "./audit.types.js";

// Actor type labels of the Excel file
// ⚠ Same labels as the front end (features/audit-log/labels.ts ACTOR_TYPE_LABEL) — change both
const ACTOR_TYPE_LABEL: Record<AuditActorType, string> = {
    ADMIN: "Admin",
    STAFF: "Staff",
    RESIDENT: "Resident",
    PLATFORM: "iProtek Admin portal",
    SUPPORT: "iProtek support visit",
    SYSTEM: "System",
};

// The stored name without the suffix the actor type already says ("Omar (iProtek support)" → "Omar")
export function displayActorName(name: string, type: AuditActorType): string {
    if (type === "SUPPORT") return name.replace(/\s*\(iProtek support\)$/, "");
    if (type === "PLATFORM") return name.replace(/\s*\(iProtek\)$/, "");
    return name;
}

// Most rows in one export file
export const MAX_EXPORT_ROWS = 10_000;

// Columns returned for one row
const ROW_SELECT = {
    id: true,
    createdAt: true,
    actorType: true,
    actorId: true,
    actorName: true,
    action: true,
    entityType: true,
    entityId: true,
    entityCode: true,
    summary: true,
    changes: true,
    ip: true,
    supportSession: { select: { id: true, mode: true, reason: true, startedAt: true } },
} satisfies Prisma.AuditLogSelect;

@Injectable()
export class AuditLogsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService, // company time zone for the date filters
        private readonly audit: AuditService,
    ) { }

    // GET /audit-logs → { rows, total, page, pageSize } (newest first)
    async list(companyCode: string, filter: AuditFilterDto) {
        const where = await this.where(companyCode, filter);
        const [rows, total] = await Promise.all([
            this.prisma.auditLog.findMany({
                where,
                select: ROW_SELECT,
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                skip: (filter.page - 1) * filter.pageSize,
                take: filter.pageSize,
            }),
            this.prisma.auditLog.count({ where }),
        ]);
        return { rows, total, page: filter.page, pageSize: filter.pageSize };
    }

    // GET /audit-logs/filters → people who appear in the log + the entity types used
    async filterOptions(companyCode: string) {
        const companyId = await this.companyId(companyCode);
        const [actors, types] = await Promise.all([
            this.prisma.auditLog.groupBy({ by: ["actorId", "actorName", "actorType"], where: { companyId, actorId: { not: null } }, orderBy: { actorName: "asc" }, take: 500 }),
            this.prisma.auditLog.groupBy({ by: ["entityType"], where: { companyId }, orderBy: { entityType: "asc" } }),
        ]);
        // One entry per user (the newest name wins when a name changed)
        const seen = new Map<string, { id: string; name: string; type: string }>();
        for (const a of actors) if (a.actorId && !seen.has(a.actorId)) seen.set(a.actorId, { id: a.actorId, name: a.actorName, type: a.actorType });
        return { actors: [...seen.values()], entityTypes: types.map((t) => t.entityType) };
    }

    // GET /audit-logs/entity/:type/:id → the last 200 rows of one record (History tab)
    async entityHistory(companyCode: string, entityType: string, entityId: string) {
        const companyId = await this.companyId(companyCode);
        return this.prisma.auditLog.findMany({
            where: { companyId, entityType, entityId },
            select: ROW_SELECT,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 200,
        });
    }

    // GET /audit-logs/export → .xlsx of the filtered rows (max MAX_EXPORT_ROWS) + one EXPORT row in the log
    async export(companyCode: string, filter: AuditFilterDto) {
        const companyId = await this.companyId(companyCode);
        const { timezone } = await this.settings.getSetting(companyCode, "general");
        const where = await this.where(companyCode, filter);
        const rows = await this.prisma.auditLog.findMany({ where, select: ROW_SELECT, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MAX_EXPORT_ROWS });

        // ---------- Workbook ----------
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet("Audit Log");
        sheet.columns = [
            { header: `Date / time (${timezone})`, key: "at", width: 20 },
            { header: "Who", key: "actor", width: 28 },
            { header: "Actor type", key: "actorType", width: 12 },
            { header: "Action", key: "action", width: 16 },
            { header: "Record type", key: "entityType", width: 16 },
            { header: "Code", key: "code", width: 16 },
            { header: "Summary", key: "summary", width: 60 },
            { header: "Changes", key: "changes", width: 60 },
            { header: "IP", key: "ip", width: 16 },
        ];
        sheet.getRow(1).font = { bold: true };
        const time = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
        for (const r of rows) {
            sheet.addRow({
                at: time.format(r.createdAt).replace(",", ""),
                actor: displayActorName(r.actorName, r.actorType),
                actorType: ACTOR_TYPE_LABEL[r.actorType],
                action: r.action,
                entityType: r.entityType,
                code: r.entityCode ?? "",
                summary: r.summary,
                changes: changesText(r.changes as AuditChanges | null),
                ip: r.ip ?? "",
            });
        }
        const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

        // The export itself is audited
        await this.audit.log(this.prisma, {
            companyId,
            action: "EXPORT",
            entityType: AUDIT_ENTITY.auditLog,
            summary: `Exported ${rows.length} audit log row(s) to Excel${filterText(filter)}`,
        });
        return { buffer, fileName: `audit-log-${new Date().toISOString().slice(0, 10)}.xlsx` };
    }

    // ---------- Helpers ----------

    // Filters → Prisma where (always this company)
    private async where(companyCode: string, f: AuditFilterDto): Promise<Prisma.AuditLogWhereInput> {
        const companyId = await this.companyId(companyCode);
        const range = f.from || f.to ? zonedDayRange(f.from, f.to, (await this.settings.getSetting(companyCode, "general")).timezone) : undefined;
        return {
            companyId,
            ...(range ? { createdAt: range } : {}),
            ...(f.actorType ? { actorType: f.actorType } : {}),
            ...(f.actorId ? { actorId: f.actorId } : {}),
            ...(f.entityType ? { entityType: f.entityType } : {}),
            ...(f.action || f.excludeActions ? { action: { ...(f.action ? { equals: f.action } : {}), ...(f.excludeActions ? { notIn: f.excludeActions } : {}) } } : {}),
            ...(f.q
                ? {
                      OR: [
                          { entityCode: { contains: f.q, mode: "insensitive" } },
                          { summary: { contains: f.q, mode: "insensitive" } },
                          { actorName: { contains: f.q, mode: "insensitive" } },
                      ],
                  }
                : {}),
        };
    }

    private async companyId(companyCode: string) {
        const company = await this.prisma.company.findUnique({ where: { code: companyCode }, select: { id: true } });
        if (!company) throw new NotFoundException("Company not found");
        return company.id;
    }
}

// "status: Open → In Progress; phone: … " for the Excel "Changes" column
function changesText(changes: AuditChanges | null): string {
    if (!changes) return "";
    const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v as string | number | boolean));
    return Object.entries(changes)
        .map(([field, c]) => (c === "changed" ? `${field}: changed` : `${field}: ${show(c.from)} → ${show(c.to)}`))
        .join("; ")
        .slice(0, 32_000); // Excel cell limit
}

// " (from 2026-12-01 to 2026-12-09, action UPDATE)" for the EXPORT summary
function filterText(f: AuditFilterDto): string {
    const parts = [
        f.from && `from ${f.from}`,
        f.to && `to ${f.to}`,
        f.action && `action ${f.action}`,
        f.excludeActions && `without ${f.excludeActions.join(" / ")}`,
        f.actorType && `actor type ${f.actorType}`,
        f.entityType && `type ${f.entityType}`,
        f.q && `search "${f.q}"`,
    ].filter(Boolean);
    return parts.length ? ` (${parts.join(", ")})` : "";
}
