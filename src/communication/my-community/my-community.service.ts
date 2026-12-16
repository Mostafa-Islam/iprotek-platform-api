/**
 * File: src/communication/my-community/my-community.service.ts
 * Purpose: What a RESIDENT sees (Step 42, community.view / .edit): the Welcome home, the Messages inbox, My events.
 *          The resident = the login linked to an ACTIVE resident with an open stay; their home decides (audience-rules.ts):
 *          - announcements: PUBLISHED today and I am in the audience NOW — else 404, also for the image
 *          - events: published or cancelled ones, I am in the audience NOW — else 404, also for the image and the answer.
 *            A cancelled event stays in the list as "Cancelled" with its reason
 *          - messages: only newsletters whose STORED recipient list has me — else 404, also for the attachments
 *          Reduced shapes: no read counts, recipients, attendee names, audience or staff names.
 *          Marking something as read writes no audit row (the row itself is the trace); an answer does (EventsService.answer)
 */
import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { AnnouncementsService } from "../announcements/announcements.service.js";
import { inAudience, type Home } from "../audience/audience-rules.js";
import { CommunicationContext, plainDate, toDateCol } from "../communication-context.js";
import type { RsvpDto } from "../events/event.schema.js";
import { EventsService, type Guest } from "../events/events.service.js";
import { placesTaken, rsvpClosedReason } from "../events/rsvp-rules.js";
import { NewslettersService } from "../newsletters/newsletters.service.js";
import { announcementState, byImportance } from "../publish-window.js";

const DAY_MS = 86_400_000;
const PAST_EVENT_DAYS = 90; // finished events a resident still sees
const HOME_EVENTS = 5; // upcoming events on the Welcome home
const LIST_LIMIT = 200;

type Me = Home & Guest & { companyId: string };

const AUDIENCE = { select: { wholeCompany: true, residentTypes: true, targets: { select: { buildingId: true, levelId: true, unitId: true } } } } satisfies { select: Prisma.AudienceSelect };

@Injectable()
export class MyCommunityService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly context: CommunicationContext,
        private readonly announcements: AnnouncementsService,
        private readonly newsletters: NewslettersService,
        private readonly events: EventsService,
    ) { }

    // ---------- Welcome home ----------

    // Not a resident login (an admin, the Auditor) → { resident: null }, not an error: the dashboard asks for everybody
    async home(companyCode: string, userId: string) {
        const company = await this.context.company(companyCode);
        const me = await this.residentOf(companyCode, userId);
        const base = { companyName: company.name, hasLogo: company.hasLogo };
        if (!me) return { ...base, resident: null, announcements: [], events: [], unreadMessages: 0 };
        const [announcements, events, unreadMessages] = await Promise.all([
            this.currentAnnouncements(me, company.today),
            this.myEvents(me, { endsAt: { gt: new Date() }, status: "PUBLISHED" }),
            this.prisma.newsletterRecipient.count({ where: { residentId: me.residentId, readAt: null } }),
        ]);
        return { ...base, resident: { name: me.name, unitNumber: me.unitNumber, buildingName: me.buildingName }, announcements, events: events.slice(0, HOME_EVENTS), unreadMessages };
    }

    async readAnnouncement(companyCode: string, userId: string, id: string) {
        const me = await this.requireResident(companyCode, userId);
        await this.announcementForMe(companyCode, me, id);
        await this.prisma.announcementRead.createMany({ data: [{ companyId: me.companyId, announcementId: id, residentId: me.residentId }], skipDuplicates: true });
        return { ok: true };
    }

    async announcementImage(companyCode: string, userId: string, id: string) {
        await this.announcementForMe(companyCode, await this.requireResident(companyCode, userId), id);
        return this.announcements.imageBytes(id);
    }

    // ---------- Messages (the stored recipient list) ----------

    async messages(companyCode: string, userId: string) {
        const me = await this.residentOf(companyCode, userId);
        if (!me) return { resident: false, messages: [] };
        const rows = await this.prisma.newsletterRecipient.findMany({
            where: { residentId: me.residentId },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: LIST_LIMIT,
            select: { readAt: true, newsletter: { select: { id: true, kind: true, title: true, sentAt: true, _count: { select: { files: true } } } } },
        });
        return { resident: true, messages: rows.map(({ readAt, newsletter: { _count, ...n } }) => ({ ...n, read: readAt !== null, files: _count.files })) };
    }

    async message(companyCode: string, userId: string, id: string) {
        const me = await this.requireResident(companyCode, userId);
        const { readAt } = await this.recipientRow(me, id);
        const n = await this.prisma.newsletter.findUniqueOrThrow({
            where: { id },
            select: { id: true, kind: true, title: true, body: true, sentAt: true, files: { orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, mimeType: true, size: true } } },
        });
        return { ...n, read: readAt !== null };
    }

    async readMessage(companyCode: string, userId: string, id: string) {
        const me = await this.requireResident(companyCode, userId);
        const row = await this.recipientRow(me, id);
        await this.prisma.newsletterRecipient.updateMany({ where: { id: row.id, readAt: null }, data: { readAt: new Date() } });
        return { ok: true };
    }

    async messageFile(companyCode: string, userId: string, id: string, fileId: string) {
        await this.recipientRow(await this.requireResident(companyCode, userId), id);
        return this.newsletters.fileBytes(id, fileId);
    }

    // ---------- My events ----------

    // Upcoming first (the nearest on top), then the last 90 days; cancelled ones included
    async eventList(companyCode: string, userId: string) {
        const me = await this.residentOf(companyCode, userId);
        if (!me) return { resident: false, events: [] };
        const now = new Date();
        const rows = await this.myEvents(me, { endsAt: { gt: new Date(now.getTime() - PAST_EVENT_DAYS * DAY_MS) } });
        const upcoming = rows.filter((e) => e.endsAt > now);
        const past = rows.filter((e) => e.endsAt <= now).reverse();
        return { resident: true, events: [...upcoming, ...past] };
    }

    async answer(companyCode: string, userId: string, id: string, dto: RsvpDto) {
        const me = await this.requireResident(companyCode, userId);
        await this.eventForMe(me, id);
        return this.events.answer(me, id, dto);
    }

    async eventImage(companyCode: string, userId: string, id: string) {
        await this.eventForMe(await this.requireResident(companyCode, userId), id);
        return this.events.imageBytes(id);
    }

    // ---------- Private: who am I ----------

    private async residentOf(companyCode: string, userId: string): Promise<Me | null> {
        const r = await this.prisma.resident.findFirst({
            where: { userId, company: { code: companyCode }, status: "ACTIVE" },
            select: {
                id: true,
                name: true,
                type: true,
                companyId: true,
                stays: { where: { movedOutOn: null }, select: { buildingId: true, unitId: true, building: { select: { name: true } }, unit: { select: { number: true, levelId: true } } } },
            },
        });
        const stay = r?.stays[0];
        if (!r || !stay) return null;
        return { residentId: r.id, name: r.name, type: r.type, companyId: r.companyId, buildingId: stay.buildingId, levelId: stay.unit.levelId, unitId: stay.unitId, buildingName: stay.building.name, unitNumber: stay.unit.number };
    }

    private async requireResident(companyCode: string, userId: string): Promise<Me> {
        const me = await this.residentOf(companyCode, userId);
        if (!me) throw new ForbiddenException("This page is for residents with a portal login who live in a unit now");
        return me;
    }

    // ---------- Private: what is for me ----------

    private async currentAnnouncements(me: Me, today: string) {
        const rows = await this.prisma.announcement.findMany({
            where: { companyId: me.companyId, status: "PUBLISHED", startsOn: { lte: toDateCol(today) }, OR: [{ endsOn: null }, { endsOn: { gte: toDateCol(today) } }] },
            select: { id: true, title: true, body: true, priority: true, pinned: true, startsOn: true, createdAt: true, imageStored: true, audience: AUDIENCE, reads: { where: { residentId: me.residentId }, select: { id: true } } },
        });
        return rows
            .filter((a) => inAudience(a.audience, me))
            .map((a) => ({ id: a.id, title: a.title, body: a.body, priority: a.priority, pinned: a.pinned, startsOn: plainDate(a.startsOn), createdAt: a.createdAt, hasImage: a.imageStored !== null, read: a.reads.length > 0 }))
            .sort(byImportance)
            .map(({ createdAt: _c, ...a }) => a);
    }

    private async announcementForMe(companyCode: string, me: Me, id: string) {
        const { today } = await this.context.company(companyCode);
        const a = await this.prisma.announcement.findFirst({ where: { id, companyId: me.companyId }, select: { status: true, startsOn: true, endsOn: true, audience: AUDIENCE } });
        const visible = a && announcementState({ status: a.status, startsOn: plainDate(a.startsOn), endsOn: a.endsOn && plainDate(a.endsOn) }, today) === "PUBLISHED" && inAudience(a.audience, me);
        if (!visible) throw new NotFoundException("Announcement not found");
    }

    private async recipientRow(me: Me, newsletterId: string) {
        const row = await this.prisma.newsletterRecipient.findFirst({ where: { newsletterId, residentId: me.residentId }, select: { id: true, readAt: true } });
        if (!row) throw new NotFoundException("Message not found");
        return row;
    }

    private async eventForMe(me: Me, id: string) {
        const e = await this.prisma.communityEvent.findFirst({ where: { id, companyId: me.companyId, status: { not: "DRAFT" } }, select: { audience: AUDIENCE } });
        if (!e || !inAudience(e.audience, me)) throw new NotFoundException("Event not found");
    }

    private async myEvents(me: Me, where: Prisma.CommunityEventWhereInput) {
        const now = new Date();
        const rows = await this.prisma.communityEvent.findMany({
            where: { AND: [{ companyId: me.companyId, status: { not: "DRAFT" } }, where] },
            orderBy: { startsAt: "asc" },
            select: {
                id: true,
                title: true,
                description: true,
                placeText: true,
                startsAt: true,
                endsAt: true,
                rsvpEnabled: true,
                rsvpDeadline: true,
                capacity: true,
                status: true,
                cancelReason: true,
                imageStored: true,
                audience: AUDIENCE,
                rsvps: { select: { residentId: true, answer: true, guests: true } },
            },
        });
        return rows
            .filter((e) => inAudience(e.audience, me))
            .map(({ audience: _a, imageStored, rsvps, capacity, ...e }) => {
                const mine = rsvps.find((r) => r.residentId === me.residentId);
                return {
                    ...e,
                    hasImage: imageStored !== null,
                    placesLeft: capacity === null ? null : Math.max(0, capacity - placesTaken(rsvps.filter((r) => r !== mine))), // for me: without my own answer
                    closedReason: rsvpClosedReason(e, now), // null = I can answer
                    myAnswer: mine ? { answer: mine.answer, guests: mine.guests } : null,
                };
            });
    }
}
