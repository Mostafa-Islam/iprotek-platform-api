/**
 * File: src/communication/newsletters/newsletters.service.ts
 * Purpose: Newsletters and memos for the office (Step 42). Sending itself: newsletter-sender.service.ts. Rules:
 *          - DRAFT ⇄ SCHEDULED → SENT (final: never edited or deleted). Only a draft is edited; a scheduled one goes back to draft first
 *          - send / schedule need newsletters.approve; "send a test to me" goes to the user's own login address
 *          - 3 attachments of 5 MB, 10 MB together (PDF / image by the bytes), kept with the sent newsletter and attached to its emails
 *          - the delivery summary comes from the stored recipients + the outbox rows with key "newsletter:<id>:…"
 *          - scope: audienceScope() — outside → 404; conditional writes (status + updatedAt → 409); ONE audit row per write
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException, PayloadTooLargeException } from "@nestjs/common";
import { diffChanges, type AuditChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, type Actor } from "../../auth/data-scope.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { localToInstant } from "../../common/time-zone.js";
import { EmailService } from "../../email/email.service.js";
import { newsletterEmail } from "../../email/templates/newsletter.js";
import type { AuditAction, Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { AudienceShape } from "../audience/audience-rules.js";
import { AUDIENCE_SELECT, audienceLabel, audiencePlaces, audienceScope, AudienceService, countPeople, toAudience } from "../audience/audience.service.js";
import { CommunicationContext, instantText } from "../communication-context.js";
import { scheduleProblem } from "../publish-window.js";
import { richTextToHtml } from "../rich-text.js";
import { NewsletterSenderService, newsletterKey, RECIPIENT_RELATED } from "./newsletter-sender.service.js";
import { MAX_NEWSLETTER_FILE_BYTES, MAX_NEWSLETTER_FILES, totalSizeProblem, type NewsletterDto } from "./newsletter.schema.js";

type Tx = Prisma.TransactionClient;

// Most rows in one answer
const LIST_LIMIT = 500;
const RECIPIENT_LIMIT = 2_000;

const SELECT = {
    id: true,
    companyId: true,
    audienceId: true,
    kind: true,
    title: true,
    body: true,
    status: true,
    scheduledFor: true,
    scheduledByName: true,
    scheduleNote: true,
    sentAt: true,
    sentByName: true,
    createdByName: true,
    createdAt: true,
    updatedAt: true,
    audience: { select: AUDIENCE_SELECT },
    files: { orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, storedName: true, mimeType: true, size: true } },
} satisfies Prisma.NewsletterSelect;
type Row = Prisma.NewsletterGetPayload<{ select: typeof SELECT }>;

export type DeliverySummary = { residents: number; read: number; sent: number; waiting: number; failed: number; noEmail: number; emailOff: number };

const toRow = (n: Row, delivery: DeliverySummary | null) => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body,
    status: n.status,
    scheduledFor: n.scheduledFor,
    scheduledByName: n.scheduledByName,
    scheduleNote: n.scheduleNote,
    sentAt: n.sentAt,
    sentByName: n.sentByName,
    createdByName: n.createdByName,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    audience: toAudience(n.audience),
    files: n.files.map(({ storedName: _stored, ...f }) => f),
    delivery, // null until it is sent
});

@Injectable()
export class NewslettersService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly storage: StorageService,
        private readonly audit: AuditService,
        private readonly emails: EmailService,
        private readonly audiences: AudienceService,
        private readonly context: CommunicationContext,
        private readonly sender: NewsletterSenderService,
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const { id: companyId } = await this.context.company(companyCode);
        const rows = await this.prisma.newsletter.findMany({ where: { companyId, audience: { is: audienceScope(actor.scope) } }, orderBy: { createdAt: "desc" }, take: LIST_LIMIT, select: SELECT });
        const summaries = await this.summaries(companyId, rows.filter((n) => n.status === "SENT").map((n) => n.id));
        return rows.map((n) => toRow(n, summaries.get(n.id) ?? null));
    }

    // + the recipients (names and what happened, never the addresses: those are in the Email log)
    async findOne(companyCode: string, userId: string, id: string) {
        const n = await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        const emailsOn = await this.sender.emailsOn(companyCode);
        if (n.status !== "SENT") return { ...toRow(n, null), emailsOn, recipients: [] };

        const [recipients, emails, summaries] = await Promise.all([
            this.prisma.newsletterRecipient.findMany({
                where: { newsletterId: id },
                orderBy: [{ buildingName: "asc" }, { unitNumber: "asc" }, { residentName: "asc" }],
                take: RECIPIENT_LIMIT,
                select: { id: true, residentName: true, residentType: true, buildingName: true, unitNumber: true, emailResult: true, readAt: true },
            }),
            this.prisma.emailMessage.findMany({ where: { companyId: n.companyId, relatedType: RECIPIENT_RELATED, dedupeKey: { startsWith: newsletterKey(id) } }, select: { relatedId: true, status: true, nextAttemptAt: true } }),
            this.summaries(n.companyId, [id]),
        ]);
        const emailOf = new Map(emails.map((e) => [e.relatedId, e.status === "SENT" ? "SENT" : e.nextAttemptAt ? "WAITING" : "FAILED"]));
        return {
            ...toRow(n, summaries.get(id) ?? null),
            emailsOn,
            recipients: recipients.map(({ emailResult, ...r }) => ({ ...r, email: emailResult === "QUEUED" ? (emailOf.get(r.id) ?? "FAILED") : emailResult })),
        };
    }

    // The email exactly as it goes out (to me), and who it would reach now
    async preview(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const n = await this.findVisible(companyCode, actor, id);
        const company = await this.context.company(companyCode);
        const { subject, html } = newsletterEmail({ company: company.name, phone: company.phone, title: n.title, residentName: actor.name, bodyHtml: richTextToHtml(n.body) });
        return { subject, html, ...countPeople(n.audience, await this.audiences.homes(company.id)), emailsOn: await this.sender.emailsOn(companyCode) };
    }

    async file(companyCode: string, userId: string, id: string, fileId: string) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        return this.fileBytes(id, fileId);
    }

    // The bytes. The CALLER checked who asks: the office scope above, the stored recipient list in my-community
    async fileBytes(newsletterId: string, fileId: string) {
        const f = await this.prisma.newsletterFile.findFirst({ where: { id: fileId, newsletterId } });
        if (!f) throw new NotFoundException("File not found");
        return { bytes: await this.storage.read(f.storedName), mimeType: f.mimeType, fileName: f.fileName };
    }

    // ---------- Draft ----------

    async create(companyCode: string, userId: string, dto: NewsletterDto) {
        const actor = await this.scopes.actor(userId);
        const { id: companyId } = await this.context.company(companyCode);
        const audience = await this.audiences.resolve(companyCode, actor, dto.audience);
        return this.prisma.$transaction(async (tx) => {
            const audienceId = await this.audiences.create(tx, companyId, audience);
            const row = await tx.newsletter.create({ data: { companyId, audienceId, kind: dto.kind, title: dto.title, body: dto.body, createdById: actor.userId, createdByName: actor.name }, select: { id: true } });
            await this.log(tx, row.id, audience, "CREATE", `Drafted ${dto.kind.toLowerCase()} "${dto.title}"`);
            return row;
        });
    }

    async update(companyCode: string, userId: string, id: string, dto: NewsletterDto) {
        const actor = await this.scopes.actor(userId);
        const before = await this.findDraft(companyCode, actor, id);
        const audience = await this.audiences.resolve(companyCode, actor, dto.audience);
        const data = { kind: dto.kind, title: dto.title, body: dto.body };
        const changes = diffChanges(before, data);
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, before, data);
            await this.audiences.replace(tx, before.companyId, before.audienceId, audience);
            const label = { from: audienceLabel(before.audience), to: await this.audiences.label(tx, before.audienceId) };
            if (label.from !== label.to) changes.audience = label;
            await this.log(tx, id, audience, "UPDATE", `Edited draft "${dto.title}"`, changes);
        });
        return { ok: true };
    }

    async remove(companyCode: string, userId: string, id: string) {
        const n = await this.findDraft(companyCode, await this.scopes.actor(userId), id);
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, n, {}); // still a draft?
            await tx.audience.delete({ where: { id: n.audienceId } }); // the newsletter and its files go with it (cascade)
            await this.log(tx, id, n.audience, "DELETE", `Deleted draft "${n.title}"`);
        });
        // A test email still waiting loses its attachment: it shows as failed in the Email log
        await this.storage.removeQuietly(n.files.map((f) => f.storedName));
        return { ok: true };
    }

    async addFiles(companyCode: string, userId: string, id: string, files: UploadedFile[]) {
        const actor = await this.scopes.actor(userId);
        const n = await this.findDraft(companyCode, actor, id);
        const checked = checkUploads(files, {
            accepted: ["pdf", "image"],
            maxBytes: { pdf: MAX_NEWSLETTER_FILE_BYTES, image: MAX_NEWSLETTER_FILE_BYTES },
            maxCount: MAX_NEWSLETTER_FILES,
            existing: n.files.length,
            noun: "file",
            countLabel: "files per newsletter",
        });
        const tooLarge = totalSizeProblem(n.files.map((f) => f.size), checked.map((c) => c.file.size));
        if (tooLarge) throw new PayloadTooLargeException(tooLarge);
        await withSavedUploads(this.storage, `communication/${n.companyId}`, checked, (storedNames) =>
            this.prisma.$transaction(async (tx) => {
                await this.claim(tx, n, {}); // two uploads at once can't pass the limit together
                await tx.newsletterFile.createMany({
                    data: checked.map(({ file, type, fileName }, i) => ({ companyId: n.companyId, newsletterId: id, fileName, storedName: storedNames[i], mimeType: type.mime, size: file.size, uploadedById: actor.userId, uploadedByName: actor.name })),
                });
                await this.log(tx, id, n.audience, "UPDATE", `Added ${checked.length} file(s) to "${n.title}"`, { files: { from: null, to: checked.map((c) => c.fileName).join(", ") } });
            }),
        );
        return { ok: true };
    }

    async removeFile(companyCode: string, userId: string, id: string, fileId: string) {
        const n = await this.findDraft(companyCode, await this.scopes.actor(userId), id);
        const file = n.files.find((f) => f.id === fileId);
        if (!file) throw new NotFoundException("File not found");
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, n, {});
            await tx.newsletterFile.delete({ where: { id: fileId } });
            await this.log(tx, id, n.audience, "UPDATE", `Removed a file from "${n.title}"`, { files: { from: file.fileName, to: null } });
        });
        await this.storage.removeQuietly([file.storedName]);
        return { ok: true };
    }

    // ---------- Sending ----------

    // To my own login address. The company's switch doesn't matter here: it protects residents
    async sendTest(companyCode: string, userId: string, id: string) {
        this.emails.assertEnabled();
        const actor = await this.scopes.actor(userId);
        const n = await this.findVisible(companyCode, actor, id);
        const company = await this.context.company(companyCode);
        const { email } = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
        await this.prisma.$transaction((tx) =>
            this.emails.queue(tx, {
                companyId: n.companyId,
                buildingId: null,
                type: "newsletter",
                to: email,
                ...newsletterEmail({ company: company.name, phone: company.phone, title: n.title, residentName: actor.name, bodyHtml: richTextToHtml(n.body), test: true }),
                attachments: n.files.map((f) => ({ storedName: f.storedName, fileName: f.fileName, contentType: f.mimeType })),
                related: { type: "Newsletter", id },
                places: [],
                createdBy: { id: actor.userId, name: actor.name },
            }),
        );
        return { ok: true, to: email };
    }

    async send(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const n = await this.findVisible(companyCode, actor, id);
        return this.sender.send({ id, companyCode, updatedAt: n.updatedAt, by: { id: actor.userId, name: actor.name } });
    }

    async schedule(companyCode: string, userId: string, id: string, at: string) {
        const actor = await this.scopes.actor(userId);
        const n = await this.findDraft(companyCode, actor, id);
        const { tz } = await this.context.company(companyCode);
        const scheduledFor = localToInstant(at, tz);
        const problem = scheduleProblem(scheduledFor, new Date());
        if (problem) throw new BadRequestException(problem);
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, n, { status: "SCHEDULED", scheduledFor, scheduledById: actor.userId, scheduledByName: actor.name, scheduleNote: null });
            await this.log(tx, id, n.audience, "STATUS_CHANGE", `Scheduled "${n.title}" for ${instantText(scheduledFor, tz)}`, { status: { from: "DRAFT", to: "SCHEDULED" } });
        });
        return { ok: true };
    }

    async unschedule(companyCode: string, userId: string, id: string) {
        const n = await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        if (n.status !== "SCHEDULED") throw new ConflictException("This newsletter isn't scheduled");
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, n, { status: "DRAFT", scheduledFor: null, scheduledById: null, scheduledByName: null });
            await this.log(tx, id, n.audience, "STATUS_CHANGE", `Cancelled the schedule of "${n.title}"`, { status: { from: "SCHEDULED", to: "DRAFT" } });
        });
        return { ok: true };
    }

    // ---------- Private ----------

    // Recipients by result + what the outbox says about the queued ones
    private async summaries(companyId: string, ids: string[]): Promise<Map<string, DeliverySummary>> {
        const map = new Map<string, DeliverySummary>();
        if (ids.length === 0) return map;
        const recipients = await this.prisma.newsletterRecipient.groupBy({ by: ["newsletterId", "emailResult"], where: { newsletterId: { in: ids } }, _count: { _all: true, readAt: true } });
        // One newsletter or all of the company: the key holds the newsletter's id
        const prefix = `newsletter:${ids.length === 1 ? ids[0] : ""}%`;
        const emails = await this.prisma.$queryRaw<{ id: string; sent: number; waiting: number; failed: number }[]>`
            SELECT split_part("dedupeKey", ':', 2) AS id,
                   (count(*) FILTER (WHERE status = 'SENT'))::int AS sent,
                   (count(*) FILTER (WHERE status <> 'SENT' AND "nextAttemptAt" IS NOT NULL))::int AS waiting,
                   (count(*) FILTER (WHERE status <> 'SENT' AND "nextAttemptAt" IS NULL))::int AS failed
            FROM "EmailMessage" WHERE "companyId" = ${companyId} AND "dedupeKey" LIKE ${prefix} GROUP BY 1`;
        const emailOf = new Map(emails.map((e) => [e.id, e]));
        for (const id of ids) {
            const mine = recipients.filter((r) => r.newsletterId === id);
            const of = (result: string) => mine.find((r) => r.emailResult === result)?._count._all ?? 0;
            const e = emailOf.get(id);
            map.set(id, {
                residents: mine.reduce((sum, r) => sum + r._count._all, 0),
                read: mine.reduce((sum, r) => sum + r._count.readAt, 0),
                sent: e?.sent ?? 0,
                waiting: e?.waiting ?? 0,
                failed: e?.failed ?? 0,
                noEmail: of("NO_EMAIL"),
                emailOff: of("EMAIL_OFF"),
            });
        }
        return map;
    }

    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<Row> {
        const n = await this.prisma.newsletter.findFirst({ where: { id, company: { code: companyCode }, audience: { is: audienceScope(actor.scope) } }, select: SELECT });
        if (!n) throw new NotFoundException("Newsletter not found");
        return n;
    }

    private async findDraft(companyCode: string, actor: Actor, id: string): Promise<Row> {
        const n = await this.findVisible(companyCode, actor, id);
        if (n.status === "SENT") throw new ConflictException("It was already sent — a sent newsletter can't be changed");
        if (n.status === "SCHEDULED") throw new ConflictException("It is scheduled — cancel the schedule first");
        return n;
    }

    // The write itself, only if nobody changed the row since it was read
    private async claim(tx: Tx, n: Row, data: Prisma.NewsletterUncheckedUpdateManyInput) {
        const done = await tx.newsletter.updateMany({ where: { id: n.id, status: n.status, updatedAt: n.updatedAt }, data: { ...data, updatedAt: new Date() } });
        if (done.count === 0) throw new ConflictException("Someone changed this newsletter — reload the page and try again");
    }

    private log(tx: Tx, id: string, audience: Pick<AudienceShape, "targets">, action: AuditAction, summary: string, changes?: AuditChanges) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.newsletter, entityId: id, summary, changes, places: audiencePlaces(audience) });
    }
}
