/**
 * File: src/communication/announcements/announcements.service.ts
 * Purpose: Announcements for the office (Step 42). Rules:
 *          - DRAFT → PUBLISHED → ARCHIVED (final). Scheduled / expired come from the dates (publish-window.ts)
 *          - publish and archive need announcements.approve; changing one that residents may already see needs it too
 *          - only drafts are deleted (with their audience and image); a published one is archived and keeps its read count
 *          - scope: audienceScope() — outside → 404; every write is conditional (status + updatedAt → 409)
 *          - one cover image; the old file is removed after the commit; ONE audit row per write
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges, type AuditChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { actorCan, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import type { AuditAction, Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { CommunityNoticesService } from "../notices/community-notices.service.js";
import type { AudienceShape } from "../audience/audience-rules.js";
import { AUDIENCE_SELECT, audienceLabel, audiencePlaces, audienceScope, AudienceService, countPeople, toAudience, type Person } from "../audience/audience.service.js";
import { checkCover, CommunicationContext, plainDate, toDateCol } from "../communication-context.js";
import { announcementState, publishProblem } from "../publish-window.js";
import type { AnnouncementDto } from "./announcement.schema.js";

type Tx = Prisma.TransactionClient;

// Most rows in one list answer
const LIST_LIMIT = 500;

const SELECT = {
    id: true,
    companyId: true,
    audienceId: true,
    title: true,
    body: true,
    priority: true,
    pinned: true,
    startsOn: true,
    endsOn: true,
    status: true,
    imageStored: true,
    imageName: true,
    publishedAt: true,
    publishedByName: true,
    archivedAt: true,
    archivedByName: true,
    createdByName: true,
    createdAt: true,
    updatedAt: true,
    audience: { select: AUDIENCE_SELECT },
    _count: { select: { reads: true } },
} satisfies Prisma.AnnouncementSelect;
type Row = Prisma.AnnouncementGetPayload<{ select: typeof SELECT }>;

const datesOf = (a: Pick<Row, "startsOn" | "endsOn">) => ({ startsOn: plainDate(a.startsOn), endsOn: a.endsOn && plainDate(a.endsOn) });

// reach = residents in the audience NOW (a live audience); readCount = everybody who read it
const toRow = (a: Row, today: string, people: Person[]) => ({
    id: a.id,
    title: a.title,
    body: a.body,
    priority: a.priority,
    pinned: a.pinned,
    ...datesOf(a),
    state: announcementState({ status: a.status, ...datesOf(a) }, today),
    hasImage: a.imageStored !== null,
    audience: toAudience(a.audience),
    reach: countPeople(a.audience, people).residents,
    readCount: a._count.reads,
    publishedAt: a.publishedAt,
    publishedByName: a.publishedByName,
    archivedAt: a.archivedAt,
    archivedByName: a.archivedByName,
    createdByName: a.createdByName,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
});

// The form → the columns
const fieldsOf = (dto: AnnouncementDto) => ({
    title: dto.title,
    body: dto.body,
    priority: dto.priority,
    pinned: dto.pinned,
    startsOn: toDateCol(dto.startsOn),
    endsOn: dto.endsOn ? toDateCol(dto.endsOn) : null,
});

@Injectable()
export class AnnouncementsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly storage: StorageService,
        private readonly audit: AuditService,
        private readonly audiences: AudienceService,
        private readonly context: CommunicationContext,
        private readonly notices: CommunityNoticesService, // important ones are told at once (Step 44)
    ) { }

    // ---------- Reads ----------

    async findAll(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const company = await this.context.company(companyCode);
        const [rows, people] = await Promise.all([
            this.prisma.announcement.findMany({ where: { companyId: company.id, audience: { is: audienceScope(actor.scope) } }, orderBy: { createdAt: "desc" }, take: LIST_LIMIT, select: SELECT }),
            this.audiences.homes(company.id),
        ]);
        return rows.map((a) => toRow(a, company.today, people));
    }

    async findOne(companyCode: string, userId: string, id: string) {
        const a = await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        const { today } = await this.context.company(companyCode);
        return toRow(a, today, await this.audiences.homes(a.companyId));
    }

    async image(companyCode: string, userId: string, id: string) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        return this.imageBytes(id);
    }

    // The bytes. The CALLER checked who asks: the office scope above, the live audience in my-community
    async imageBytes(id: string) {
        const a = await this.prisma.announcement.findUnique({ where: { id }, select: { imageStored: true, imageName: true, imageMime: true } });
        if (!a?.imageStored) throw new NotFoundException("No image");
        return { bytes: await this.storage.read(a.imageStored), mimeType: a.imageMime!, fileName: a.imageName! };
    }

    // ---------- Writes ----------

    async create(companyCode: string, userId: string, dto: AnnouncementDto) {
        const actor = await this.scopes.actor(userId);
        const { id: companyId } = await this.context.company(companyCode);
        const audience = await this.audiences.resolve(companyCode, actor, dto.audience);
        return this.prisma.$transaction(async (tx) => {
            const audienceId = await this.audiences.create(tx, companyId, audience);
            const row = await tx.announcement.create({ data: { companyId, audienceId, ...fieldsOf(dto), createdById: actor.userId, createdByName: actor.name }, select: { id: true } });
            await this.log(tx, row.id, audience, "CREATE", `Drafted announcement "${dto.title}"`);
            return row;
        });
    }

    async update(companyCode: string, userId: string, id: string, dto: AnnouncementDto) {
        const actor = await this.scopes.actor(userId);
        const before = await this.findEditable(companyCode, actor, id);
        const audience = await this.audiences.resolve(companyCode, actor, dto.audience);
        const data = fieldsOf(dto);
        const changes = diffChanges(before, data);
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, before, data);
            await this.audiences.replace(tx, before.companyId, before.audienceId, audience);
            const label = { from: audienceLabel(before.audience), to: await this.audiences.label(tx, before.audienceId) };
            if (label.from !== label.to) changes.audience = label;
            await this.log(tx, id, audience, "UPDATE", `Edited announcement "${dto.title}"`, changes);
        });
        return { ok: true };
    }

    async publish(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const a = await this.findVisible(companyCode, actor, id);
        if (a.status !== "DRAFT") throw new ConflictException("This announcement is already published");
        const { today } = await this.context.company(companyCode);
        const problem = publishProblem(datesOf(a), today);
        if (problem) throw new BadRequestException(problem);
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, a, { status: "PUBLISHED", publishedAt: new Date(), publishedById: actor.userId, publishedByName: actor.name });
            await this.log(tx, id, a.audience, "STATUS_CHANGE", `Published announcement "${a.title}" for ${audienceLabel(a.audience)}`, { status: { from: "DRAFT", to: "PUBLISHED" } });
            await this.notices.announcementStarted(tx, id, today); // important + starts today → told at once (Step 44)
        }, { timeout: 60_000 });
        return { ok: true };
    }

    // Final: residents don't see it any more, the office keeps it with its read count
    async archive(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const a = await this.findVisible(companyCode, actor, id);
        if (a.status === "DRAFT") throw new ConflictException("A draft can't be archived — delete it instead");
        if (a.status === "ARCHIVED") throw new ConflictException("This announcement is already archived");
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, a, { status: "ARCHIVED", archivedAt: new Date(), archivedById: actor.userId, archivedByName: actor.name });
            await this.log(tx, id, a.audience, "STATUS_CHANGE", `Archived announcement "${a.title}"`, { status: { from: "PUBLISHED", to: "ARCHIVED" } });
        });
        return { ok: true };
    }

    async remove(companyCode: string, userId: string, id: string) {
        const a = await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        if (a.status !== "DRAFT") throw new ConflictException("Only drafts can be deleted — archive it instead");
        await this.prisma.$transaction(async (tx) => {
            await this.claim(tx, a, {}); // still the same draft?
            await tx.audience.delete({ where: { id: a.audienceId } }); // the announcement goes with it (cascade)
            await this.log(tx, id, a.audience, "DELETE", `Deleted draft announcement "${a.title}"`);
        });
        if (a.imageStored) await this.storage.removeQuietly([a.imageStored]);
        return { ok: true };
    }

    // ---------- Cover image ----------

    async setImage(companyCode: string, userId: string, id: string, file: UploadedFile | undefined) {
        const a = await this.findEditable(companyCode, await this.scopes.actor(userId), id);
        const checked = checkCover(file);
        await withSavedUploads(this.storage, `communication/${a.companyId}`, [checked], ([stored]) =>
            this.saveImage(a, { imageStored: stored, imageName: checked.fileName, imageMime: checked.type.mime }),
        );
        if (a.imageStored) await this.storage.removeQuietly([a.imageStored]);
        return { ok: true };
    }

    async removeImage(companyCode: string, userId: string, id: string) {
        const a = await this.findEditable(companyCode, await this.scopes.actor(userId), id);
        if (!a.imageStored) throw new NotFoundException("No image");
        await this.saveImage(a, { imageStored: null, imageName: null, imageMime: null });
        await this.storage.removeQuietly([a.imageStored]);
        return { ok: true };
    }

    // ---------- Private ----------

    private saveImage(a: Row, image: { imageStored: string | null; imageName: string | null; imageMime: string | null }) {
        return this.prisma.$transaction(async (tx) => {
            await this.claim(tx, a, image);
            await this.log(tx, a.id, a.audience, "UPDATE", `${image.imageStored ? "Changed" : "Removed"} the image of announcement "${a.title}"`, { image: { from: a.imageName, to: image.imageName } });
        });
    }

    private async findVisible(companyCode: string, actor: Actor, id: string): Promise<Row> {
        const a = await this.prisma.announcement.findFirst({ where: { id, company: { code: companyCode }, audience: { is: audienceScope(actor.scope) } }, select: SELECT });
        if (!a) throw new NotFoundException("Announcement not found");
        return a;
    }

    private async findEditable(companyCode: string, actor: Actor, id: string): Promise<Row> {
        const a = await this.findVisible(companyCode, actor, id);
        if (a.status === "ARCHIVED") throw new ConflictException("An archived announcement can't be changed");
        if (a.status === "PUBLISHED" && !actorCan(actor, "announcements.approve")) throw new ForbiddenException("It is already published — only someone who may publish can change it");
        return a;
    }

    // The write itself, only if nobody changed the row since it was read
    private async claim(tx: Tx, a: Row, data: Prisma.AnnouncementUncheckedUpdateManyInput) {
        const done = await tx.announcement.updateMany({ where: { id: a.id, status: a.status, updatedAt: a.updatedAt }, data: { ...data, updatedAt: new Date() } });
        if (done.count === 0) throw new ConflictException("Someone changed this announcement — reload the page and try again");
    }

    private log(tx: Tx, id: string, audience: Pick<AudienceShape, "targets">, action: AuditAction, summary: string, changes?: AuditChanges) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.announcement, entityId: id, summary, changes, places: audiencePlaces(audience) });
    }
}
