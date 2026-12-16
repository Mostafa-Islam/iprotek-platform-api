/**
 * File: src/email/email.service.ts
 * Purpose: The email outbox (CORE, Step 41). Every email is an EmailMessage row first; the job sends it (email-sender.service.ts).
 *          - queue(tx, …): THE only way to make an email — inside the caller's transaction, so a rolled-back change sends
 *            nothing. It writes the ONE audit row of the change (the address is personal data → not in the summary)
 *          - queueMany(tx, …): one send to many people (a newsletter, Step 42), spread out by bulkSlot(); a dedupeKey that exists
 *            is skipped. No audit row per email: the caller writes the ONE row of the send
 *          - list / resend: the Email log page (email-log.view / .edit). Scope: "assigned" = emails about my buildings, "own" =
 *            emails I made; a row without a building (company-wide, or several buildings) only for users who see everything
 *          - emailsOf(): the emails of each related record (owner reports, rent notices) for the module's own pages
 *          With EMAIL_ENABLED off nothing is queued (409), so no pile of old emails goes out when it is switched on.
 */
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PlaceIds } from "../audit/audit-labels.js";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY, SYSTEM_ACTOR } from "../audit/audit.types.js";
import { DataScopeService, scopeWhere, type DataScope } from "../auth/data-scope.js";
import { zonedDayRange } from "../common/time-zone.js";
import type { Prisma } from "../generated/prisma/client.js";
import { SmtpTransport } from "../integrations/smtp/smtp.transport.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { SettingsService } from "../settings/settings.service.js";
import { EmailRegistry } from "./email-registry.js";
import { bulkSlot, resendProblem } from "./email-rules.js";
import type { EmailAttachment, EmailType } from "./email-types.js";
import type { EmailFilterDto } from "./email.schema.js";

type Tx = Prisma.TransactionClient;

export type NewEmail = {
    companyId: string;
    buildingId: string | null; // null = company-wide, or more than one building
    type: EmailType;
    to: string;
    cc?: string[];
    subject: string;
    html: string;
    attachments?: EmailAttachment[];
    related?: { type: string; id: string };
    dedupeKey?: string;
    places?: PlaceIds[]; // for the audit row
    createdBy: { id: string; name: string } | null; // null = System (a job)
};

// Rows of one INSERT (the database limits the values of one statement)
const BULK_CHUNK = 200;

// The outbox row of a new email; at = the first try
const toData = (e: NewEmail, at: Date) => ({
    companyId: e.companyId,
    buildingId: e.buildingId,
    type: e.type,
    to: e.to,
    cc: e.cc ?? [],
    subject: e.subject,
    html: e.html,
    attachments: e.attachments ?? [],
    nextAttemptAt: at,
    relatedType: e.related?.type ?? null,
    relatedId: e.related?.id ?? null,
    dedupeKey: e.dedupeKey ?? null,
    createdById: e.createdBy?.id ?? null,
    createdByName: e.createdBy?.name ?? SYSTEM_ACTOR.name,
});

// What lists show: never the body or the attachments (they hold amounts and names)
const ROW_SELECT = {
    id: true,
    type: true,
    to: true,
    subject: true,
    status: true,
    attempts: true,
    nextAttemptAt: true,
    lastError: true,
    sentAt: true,
    relatedId: true,
    resendOfId: true,
    createdByName: true,
    createdAt: true,
} satisfies Prisma.EmailMessageSelect;

const toRow = (e: Prisma.EmailMessageGetPayload<{ select: typeof ROW_SELECT }>) => ({ ...e, canResend: resendProblem(e) === null });
export type EmailRow = ReturnType<typeof toRow>;

export const emailScope = (scope: DataScope): Prisma.EmailMessageWhereInput =>
    scopeWhere<Prisma.EmailMessageWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ userId }) => ({ createdById: userId, buildingId: { not: null } }),
    }) ?? {};

@Injectable()
export class EmailService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly settings: SettingsService, // company time zone (date filters)
        private readonly transport: SmtpTransport,
        private readonly registry: EmailRegistry,
    ) { }

    // Is sending switched on? (the jobs ask first; they queue nothing while it is off)
    get enabled(): boolean {
        return this.transport.enabled;
    }

    assertEnabled() {
        if (!this.enabled) throw new ConflictException("Email sending is switched off on this server");
    }

    // ---------- Outbox ----------

    async queue(tx: Tx, e: NewEmail): Promise<{ id: string }> {
        this.assertEnabled();
        // now = the API's clock, like the job that compares it
        const row = await tx.emailMessage.create({ data: toData(e, new Date()), select: { id: true } });
        await this.audit.log(tx, {
            companyId: e.companyId,
            action: "CREATE",
            entityType: AUDIT_ENTITY.email,
            entityId: row.id,
            summary: `Queued email "${e.subject}"`,
            places: e.places ?? [{ buildingId: e.buildingId }],
            ...(e.createdBy ? {} : { actor: SYSTEM_ACTOR }),
        });
        return row;
    }

    // Returns how many were queued (an email whose dedupeKey exists is skipped). The CALLER logs the audit row
    async queueMany(tx: Tx, emails: NewEmail[]): Promise<number> {
        this.assertEnabled();
        const now = new Date();
        let queued = 0;
        for (let i = 0; i < emails.length; i += BULK_CHUNK) {
            const data = emails.slice(i, i + BULK_CHUNK).map((e, j) => toData(e, bulkSlot(now, i + j)));
            queued += (await tx.emailMessage.createMany({ data, skipDuplicates: true })).count;
        }
        return queued;
    }

    // ---------- Email log ----------

    async list(companyCode: string, userId: string, filter: EmailFilterDto) {
        const actor = await this.scopes.actor(userId);
        const { timezone } = await this.settings.getSetting(companyCode, "general");
        const where: Prisma.EmailMessageWhereInput = {
            AND: [
                { company: { code: companyCode } },
                emailScope(actor.scope),
                filter.status ? { status: filter.status } : {},
                filter.type ? { type: filter.type } : {},
                filter.from || filter.to ? { createdAt: zonedDayRange(filter.from, filter.to, timezone) } : {},
                filter.q ? { OR: [{ subject: { contains: filter.q, mode: "insensitive" } }, { to: { contains: filter.q, mode: "insensitive" } }] } : {},
            ],
        };
        const [rows, total] = await Promise.all([
            this.prisma.emailMessage.findMany({ where, select: ROW_SELECT, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (filter.page - 1) * filter.pageSize, take: filter.pageSize }),
            this.prisma.emailMessage.count({ where }),
        ]);
        return { rows: rows.map(toRow), total, page: filter.page, pageSize: filter.pageSize };
    }

    // A given-up or cancelled email goes back to the queue; a sent one is copied into a new email (the first one stays as it was).
    // "module" = called by a module that checked the scope of its own record; to = its current address (the Email log keeps the old one)
    async resend(companyCode: string, userId: string, id: string, module?: { to: string | null }): Promise<{ ok: true; id: string }> {
        this.assertEnabled();
        const actor = await this.scopes.actor(userId);
        const found = await this.prisma.emailMessage.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, module ? {} : emailScope(actor.scope)] }, select: { relatedType: true, relatedId: true } });
        if (!found) throw new NotFoundException("Email not found");
        const notNeeded = await this.registry.notNeededReason(found);
        if (notNeeded) throw new ConflictException(`This email isn't needed any more: ${notNeeded}`);

        return this.prisma.$transaction(async (tx) => {
            // Two clicks wait for each other, then the second one sees the first one's email
            await tx.$queryRaw`SELECT id FROM "EmailMessage" WHERE id = ${id} FOR UPDATE`;
            const e = await tx.emailMessage.findUniqueOrThrow({ where: { id } });
            const problem = resendProblem(e);
            if (problem) throw new ConflictException(problem);
            const waiting = await tx.emailMessage.findFirst({ where: { resendOfId: id, nextAttemptAt: { not: null } }, select: { id: true } });
            if (waiting) throw new ConflictException("This email is already being sent again");

            let resentId = id;
            if (e.status !== "SENT") {
                await tx.emailMessage.update({ where: { id }, data: { status: "QUEUED", attempts: 0, nextAttemptAt: new Date(), lastError: null, to: module?.to ?? e.to } });
            } else {
                const copy = await tx.emailMessage.create({
                    data: {
                        companyId: e.companyId,
                        buildingId: e.buildingId,
                        type: e.type,
                        to: module?.to ?? e.to,
                        cc: e.cc,
                        subject: e.subject,
                        html: e.html,
                        attachments: e.attachments as Prisma.InputJsonValue,
                        relatedType: e.relatedType,
                        relatedId: e.relatedId,
                        resendOfId: e.id,
                        createdById: actor.userId,
                        createdByName: actor.name,
                    },
                    select: { id: true },
                });
                resentId = copy.id;
            }
            await this.audit.log(tx, {
                companyId: e.companyId,
                action: "UPDATE",
                entityType: AUDIT_ENTITY.email,
                entityId: resentId,
                summary: `Sent email "${e.subject}" again`,
                places: [{ buildingId: e.buildingId }],
            });
            return { ok: true as const, id: resentId };
        });
    }

    // ---------- For the modules ----------

    // The emails of each related record, newest first (the module checked the scope of its own records)
    async emailsOf(relatedType: string, relatedIds: string[]): Promise<Map<string, EmailRow[]>> {
        const map = new Map<string, EmailRow[]>();
        if (relatedIds.length === 0) return map;
        const rows = await this.prisma.emailMessage.findMany({ where: { relatedType, relatedId: { in: relatedIds } }, select: ROW_SELECT, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
        for (const r of rows) map.set(r.relatedId!, [...(map.get(r.relatedId!) ?? []), toRow(r)]);
        return map;
    }
}
