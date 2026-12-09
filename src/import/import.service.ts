/**
 * File: src/import/import.service.ts
 * Purpose: Bulk import (core): templates, preview, commit and history.
 *          - Permission = the entity's own create permission (units.create, staff.create…), checked here
 *            because the route's :entity decides which one; the data scope applies inside the importers.
 *          - Preview: the file's rows go through the SAME service creates as the forms, inside a transaction
 *            that is always rolled back (import-engine.ts) → nothing saved. The parsed rows are kept in an
 *            ImportJob (PREVIEW, 1 hour), so the commit uses exactly what was previewed (no re-upload).
 *          - Commit: "all" (only when no row has errors) or "valid-only" (skips the error rows); one
 *            transaction; the job is claimed first (updateMany where status = PREVIEW) → a second commit is 409.
 *            A row that passed the preview but fails now → nothing imported, job FAILED, 409.
 *          - Rows (personal data) are removed from the job once it is IMPORTED / FAILED / EXPIRED.
 *          - A module's entities (assets, vendors, parts → "maintenance") need the module in the company's
 *            subscription: hidden from the lists, 403 on the routes.
 *          - Audit: a committed file writes one IMPORT row (file name, job id, codes) next to the CREATE rows of
 *            the records; the preview's rows are rolled back with it, so a preview leaves no audit row.
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, type ImportEntity, type ImportJob } from "../generated/prisma/client.js";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../auth/data-scope.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { moduleLabel } from "../subscriptions/module-list.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { commitRows, ImportRowError, rehearseRows } from "./import-engine.js";
import { ImportRegistry } from "./import-registry.js";
import type { ImportContext, ImportEntityKey, Importer, RowIssue, StoredRow } from "./import.types.js";
import { buildTemplate, readUpload } from "./xlsx.js";

// A preview can be imported during 1 hour
const PREVIEW_MINUTES = 60;
// Big files take a while (2,000 rows × the service checks): longer than Prisma's 5 s default
const TX_OPTIONS = { timeout: 180_000, maxWait: 10_000 };
// History shown on the page
const HISTORY_SIZE = 20;

// The uploaded file (multer, kept in memory)
export type UploadedSheet = { originalname: string; size: number; buffer: Buffer };

// One problem as stored in the job
type StoredIssue = RowIssue & { row: number };

// Thrown inside the preview transaction to roll it back, carrying the results out
class Rehearsal extends Error {
    constructor(readonly issues: StoredIssue[]) {
        super("rehearsal");
    }
}

// Messages for a job that can't be committed any more
const FINAL_MESSAGE: Record<Exclude<ImportJob["status"], "PREVIEW">, string> = {
    IMPORTED: "This file was already imported",
    FAILED: "This import failed — upload the file again",
    EXPIRED: "This preview expired (1 hour) — upload the file again",
};

// URL key ↔ database enum
const toEnum = (key: ImportEntityKey) => key.toUpperCase() as ImportEntity;
const toKey = (entity: ImportEntity) => entity.toLowerCase() as ImportEntityKey;

// Browsers send UTF-8 file names that multer reads as latin1 → fix Arabic / accented names; keep it short
function cleanFileName(name: string) {
    const utf8 = Buffer.from(name, "latin1").toString("utf8");
    const fixed = utf8.includes("�") ? name : utf8;
    return (fixed.split(/[\\/]/).pop() ?? "file.xlsx").slice(0, 120);
}

@Injectable()
export class ImportService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly registry: ImportRegistry,
        private readonly scopes: DataScopeService, // core: permissions + data scope + name
        private readonly subscriptions: SubscriptionsService, // core: the company's modules
        private readonly audit: AuditService, // core audit log (one IMPORT row per committed file)
    ) { }

    // ---------- Read ----------

    // Entities this user can import (their create permission), with the columns for the wizard
    async entities(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        return (await this.usable(companyCode, actor)).map((i) => ({
                key: i.key,
                label: i.label,
                permission: i.permission,
                columns: i.columns.map((c) => ({ key: c.key, header: c.header, required: !!c.required, help: c.help })),
            }));
    }

    // The template file of one entity, with THIS company's codes in the dropdowns
    async template(companyCode: string, userId: string, key: ImportEntityKey) {
        const { importer, companyId, actor } = await this.allowed(companyCode, userId, key);
        const buffer = await buildTemplate(importer.label, importer.columns, await importer.lists(companyId, actor));
        return { buffer, fileName: `iprotek-${key}-import-template.xlsx` };
    }

    // Last jobs of the entities this user can import (no rows)
    async list(companyCode: string, userId: string) {
        const companyId = await this.companyId(companyCode);
        const actor = await this.scopes.actor(userId);
        await this.expireOld(companyId);
        const entities = (await this.usable(companyCode, actor)).map((i) => toEnum(i.key));
        const jobs = await this.prisma.importJob.findMany({
            where: { companyId, entity: { in: entities } },
            orderBy: { createdAt: "desc" },
            take: HISTORY_SIZE,
        });
        return jobs.map((j) => this.summary(j));
    }

    // One job with its rows and problems (rows only while PREVIEW)
    async findOne(companyCode: string, userId: string, id: string) {
        const companyId = await this.companyId(companyCode);
        await this.expireOld(companyId);
        const job = await this.findJob(companyId, id);
        await this.allowed(companyCode, userId, toKey(job.entity));
        return this.detail(job);
    }

    // ---------- Preview ----------

    // Reads the file, checks every row by rehearsing the import (rolled back), and keeps the rows in a job
    async preview(companyCode: string, userId: string, key: ImportEntityKey, file: UploadedSheet | undefined) {
        const { importer, companyId, actor } = await this.allowed(companyCode, userId, key);
        if (!file) throw new BadRequestException('Choose an .xlsx file (form field "file")');
        const rows = await readUpload(file.buffer, importer.columns);

        // Rehearsal: the real creates in a transaction that is always rolled back
        let issues: StoredIssue[] = [];
        try {
            await this.prisma.$transaction(async (tx) => {
                const outcomes = await rehearseRows(importer, rows, { companyCode, companyId, actor, tx });
                throw new Rehearsal(outcomes.flatMap((o) => o.issues.map((i) => ({ row: o.row, ...i }))));
            }, TX_OPTIONS);
        } catch (e) {
            if (!(e instanceof Rehearsal)) throw e;
            issues = e.issues;
        }

        const errorRows = new Set(issues.map((i) => i.row)).size;
        const job = await this.prisma.importJob.create({
            data: {
                companyId,
                entity: toEnum(key),
                fileName: cleanFileName(file.originalname),
                rows: rows as unknown as Prisma.InputJsonValue,
                rowErrors: issues as unknown as Prisma.InputJsonValue,
                totalRows: rows.length,
                validRows: rows.length - errorRows,
                errorRows,
                createdById: actor.userId,
                createdByName: actor.name,
                expiresAt: new Date(Date.now() + PREVIEW_MINUTES * 60_000),
            },
        });
        return this.detail(job);
    }

    // ---------- Commit ----------

    // Imports a previewed job: "all" (no errors allowed) or "valid-only" (error rows skipped)
    async commit(companyCode: string, userId: string, id: string, mode: "all" | "valid-only") {
        const companyId = await this.companyId(companyCode);
        await this.expireOld(companyId);
        const job = await this.findJob(companyId, id);
        const { importer, actor } = await this.allowed(companyCode, userId, toKey(job.entity));

        if (job.status !== "PREVIEW") throw new ConflictException(FINAL_MESSAGE[job.status]);
        if (mode === "all" && job.errorRows > 0) {
            throw new BadRequestException(`${job.errorRows} row(s) have errors — fix them and upload again, or import the valid rows only`);
        }
        if (job.validRows === 0) throw new BadRequestException("There are no valid rows to import");

        const rows = (job.rows ?? []) as unknown as StoredRow[];
        const skip = new Set(((job.rowErrors ?? []) as unknown as StoredIssue[]).map((i) => i.row));

        try {
            await this.prisma.$transaction(async (tx) => {
                // Claim the job first: a second commit (double click, two tabs) waits here, then finds it taken
                const claimed = await tx.importJob.updateMany({ where: { id, status: "PREVIEW" }, data: { status: "IMPORTED" } });
                if (claimed.count === 0) throw new ConflictException(FINAL_MESSAGE.IMPORTED);

                const ctx: ImportContext = { companyCode, companyId, actor, tx };
                const codes = await commitRows(importer, rows, ctx, skip);
                await tx.importJob.update({
                    where: { id },
                    data: { createdCount: codes.length, skippedCount: skip.size, createdCodes: codes, committedAt: new Date(), rows: Prisma.DbNull },
                });
                // One summary row (each record also got its own CREATE row from the service's create)
                await this.audit.log(tx, {
                    companyId,
                    action: "IMPORT",
                    entityType: AUDIT_ENTITY.import,
                    entityId: id,
                    entityCode: job.fileName,
                    summary: `Imported ${codes.length} ${importer.label.toLowerCase()} row(s) from "${job.fileName}"${skip.size ? ` (${skip.size} row(s) with errors skipped)` : ""} — import job ${id}`,
                    changes: { createdCodes: { from: null, to: codes.length > 50 ? [...codes.slice(0, 50), `… ${codes.length - 50} more`] : codes } },
                });
            }, TX_OPTIONS);
        } catch (e) {
            // A row fails now (data changed since the preview) → nothing imported; the job ends as FAILED
            if (e instanceof ImportRowError) {
                await this.prisma.importJob.updateMany({
                    where: { id, status: "PREVIEW" },
                    data: { status: "FAILED", failureMessage: e.message, rows: Prisma.DbNull },
                });
                throw new ConflictException(e.message);
            }
            throw e;
        }

        return this.detail(await this.findJob(companyId, id));
    }

    // ---------- Private helpers ----------

    // Importer + the user's create permission for it (403) + its module in the subscription (403)
    // + company id + actor
    private async allowed(companyCode: string, userId: string, key: ImportEntityKey): Promise<{ importer: Importer; companyId: string; actor: Actor }> {
        const importer = this.registry.get(key);
        const actor = await this.scopes.actor(userId);
        if (importer.module && !(await this.subscriptions.hasModule(companyCode, importer.module))) {
            throw new ForbiddenException(`Your company's subscription doesn't include ${moduleLabel(importer.module)}`);
        }
        if (!actorCan(actor, importer.permission)) throw new ForbiddenException(`You don't have permission: ${importer.permission}`);
        return { importer, companyId: await this.companyId(companyCode), actor };
    }

    // Importers this user may use: their create permission + the module in the company's subscription
    private async usable(companyCode: string, actor: Actor): Promise<Importer[]> {
        const modules = await this.subscriptions.allActive(companyCode);
        return this.registry.all().filter((i) => actorCan(actor, i.permission) && (!i.module || modules.includes(i.module)));
    }

    private async companyId(companyCode: string) {
        const company = await this.prisma.company.findUnique({ where: { code: companyCode }, select: { id: true } });
        if (!company) throw new NotFoundException("Company not found");
        return company.id;
    }

    // Job of this company by id (from the URL) → 404
    private async findJob(companyId: string, id: string) {
        const job = await this.prisma.importJob.findFirst({ where: { id, companyId } });
        if (!job) throw new NotFoundException("Import not found");
        return job;
    }

    // Previews older than 1 hour → EXPIRED, and their rows (personal data) are removed
    private async expireOld(companyId: string) {
        await this.prisma.importJob.updateMany({
            where: { companyId, status: "PREVIEW", expiresAt: { lt: new Date() } },
            data: { status: "EXPIRED", rows: Prisma.DbNull },
        });
    }

    // History row (no rows / problems)
    private summary(job: ImportJob) {
        const importer = this.registry.all().find((i) => i.key === toKey(job.entity));
        return {
            id: job.id,
            entity: toKey(job.entity),
            label: importer?.label ?? job.entity,
            fileName: job.fileName,
            status: job.status,
            totalRows: job.totalRows,
            validRows: job.validRows,
            errorRows: job.errorRows,
            createdCount: job.createdCount,
            skippedCount: job.skippedCount,
            createdByName: job.createdByName,
            createdAt: job.createdAt,
            expiresAt: job.expiresAt,
            committedAt: job.committedAt,
        };
    }

    // Review screen: columns, every row with its problems (only while PREVIEW), and the result codes
    private detail(job: ImportJob) {
        const importer = this.registry.get(toKey(job.entity));
        const issues = (job.rowErrors ?? []) as unknown as StoredIssue[];
        const rows = ((job.rows ?? []) as unknown as StoredRow[]).map((r) => ({
            row: r.row,
            cells: r.cells,
            issues: issues.filter((i) => i.row === r.row).map(({ column, message }) => ({ column, message })),
        }));
        return {
            ...this.summary(job),
            createdCodes: job.createdCodes,
            failureMessage: job.failureMessage,
            columns: importer.columns.map((c) => ({ key: c.key, header: c.header, required: !!c.required })),
            rows,
            // Problems stay readable after the rows are removed (history detail)
            issues: job.status === "PREVIEW" ? [] : issues,
        };
    }
}
