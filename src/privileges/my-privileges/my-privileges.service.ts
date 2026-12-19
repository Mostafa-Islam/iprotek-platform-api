/**
 * File: src/privileges/my-privileges/my-privileges.service.ts
 * Purpose: The residents' side of Privileges (Step 44): my card with a fresh QR token and the code of the day, the offers my tier may use,
 *          classes I can book. Not a resident login, or moved out → { resident: false }, not an error; writes → 403.
 */
import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service.js";
import { homeOfUser, type ResidentHome } from "../../residents/resident-home.js";
import { SettingsService } from "../../settings/settings.service.js";
import { cardKey, dayCode, signCard } from "../cards/card-token.js";
import { ClassesService } from "../classes/classes.service.js";
import { isRunning, offerProblem } from "../partners/offer-rules.js";
import { PartnersService } from "../partners/partners.service.js";
import { day, dayOrNull, privilegeClock, toDay } from "../privilege-context.js";
import { cardState } from "../tiers/tier-rules.js";

@Injectable()
export class MyPrivilegesService {
    private readonly key = cardKey(process.env.JWT_SECRET ?? "");

    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService,
        private readonly classes: ClassesService,
        private readonly partners: PartnersService,
    ) { }

    async card(companyCode: string, userId: string) {
        const home = await homeOfUser(this.prisma, companyCode, userId);
        if (!home) return { resident: false, card: null };
        const { today, now, companyName } = await privilegeClock(this.prisma, this.settings, companyCode);
        const c = await this.current(home.residentId);
        if (!c) return { resident: true, card: null };
        const valid = cardState({ validUntil: day(c.validUntil), endedAt: null }, today) === "valid";
        const qr = valid ? signCard(this.key, c, now) : null;
        return {
            resident: true,
            card: {
                code: c.code,
                companyName,
                name: home.name,
                unitNumber: home.unitNumber,
                buildingName: home.buildingName,
                tierName: c.tier.name,
                tierNameAr: c.tier.nameAr,
                tierColor: c.tier.color,
                benefits: c.tier.benefits,
                validUntil: day(c.validUntil),
                valid,
                token: qr?.token ?? null, // the QR; 24 hours
                tokenExpiresAt: qr?.expiresAt ?? null,
                dayCode: valid ? dayCode(this.key, c, today) : null, // typed at the partner together with the card number
            },
        };
    }

    // Offers of active partners that my tier may use, with how often I used them
    async offers(companyCode: string, userId: string) {
        const home = await homeOfUser(this.prisma, companyCode, userId);
        const card = home && (await this.current(home.residentId));
        if (!home || !card) return [];
        const { today } = await privilegeClock(this.prisma, this.settings, companyCode);
        const rows = await this.prisma.privilegeOffer.findMany({ where: { companyId: home.companyId, status: "ACTIVE", partner: { status: "ACTIVE" }, OR: [{ tiers: { none: {} } }, { tiers: { some: { id: card.tierId } } }] }, orderBy: [{ partner: { name: "asc" } }, { title: "asc" }], include: { partner: true } });
        const used = await this.prisma.offerRedemption.groupBy({ by: ["offerId"], where: { residentId: home.residentId }, _count: true });
        return rows.flatMap((o) => {
            const rule = { status: o.status, startsOn: day(o.startsOn), endsOn: dayOrNull(o.endsOn), maxPerResident: o.maxPerResident, tierIds: [] };
            const partner = { status: o.partner.status, startsOn: day(o.partner.startsOn), endsOn: dayOrNull(o.partner.endsOn) };
            if (!isRunning(rule, today) || !isRunning(partner, today)) return [];
            const times = used.find((u) => u.offerId === o.id)?._count ?? 0;
            return [{
                id: o.id,
                title: o.title,
                titleAr: o.titleAr,
                description: o.description,
                discountText: o.discountText,
                terms: o.terms,
                endsOn: rule.endsOn,
                hasImage: !!o.imageStored,
                maxPerResident: o.maxPerResident,
                used: times,
                usedUp: offerProblem(rule, partner, card.tierId, times, today) !== null,
                partner: { id: o.partner.id, name: o.partner.name, nameAr: o.partner.nameAr, category: o.partner.category, address: o.partner.address, phone: o.partner.contactPhone, hasLogo: !!o.partner.logoStored },
            }];
        });
    }

    async offerImage(companyCode: string, userId: string, id: string) {
        if (!(await this.offers(companyCode, userId)).some((o) => o.id === id)) throw new NotFoundException("Image not found");
        return this.partners.offerImage(companyCode, id);
    }

    async partnerLogo(companyCode: string, userId: string, id: string) {
        if (!(await this.offers(companyCode, userId)).some((o) => o.partner.id === id)) throw new NotFoundException("Image not found");
        return this.partners.logo(companyCode, id);
    }

    async myClasses(companyCode: string, userId: string) {
        const home = await homeOfUser(this.prisma, companyCode, userId);
        if (!home) return { resident: false, sessions: [] };
        return { resident: true, sessions: await this.classes.comingFor(home, await this.tierId(home, companyCode)) };
    }

    async book(companyCode: string, userId: string, sessionId: string) {
        const home = await this.requireHome(companyCode, userId);
        return this.classes.book(home, sessionId, { id: userId, name: home.name });
    }

    async leave(companyCode: string, userId: string, bookingId: string) {
        const home = await this.requireHome(companyCode, userId);
        return this.classes.leave(bookingId, home.residentId);
    }

    // ---------- Private ----------

    private current = (residentId: string) => this.prisma.privilegeCard.findFirst({ where: { residentId, endedAt: null }, include: { tier: true } });

    private async tierId(home: ResidentHome, companyCode: string) {
        const { today } = await privilegeClock(this.prisma, this.settings, companyCode);
        return (await this.prisma.privilegeCard.findFirst({ where: { residentId: home.residentId, endedAt: null, validUntil: { gte: toDay(today) } }, select: { tierId: true } }))?.tierId ?? null;
    }

    private async requireHome(companyCode: string, userId: string) {
        const home = await homeOfUser(this.prisma, companyCode, userId);
        if (!home) throw new ForbiddenException("Classes are for residents who live in a unit now");
        return home;
    }
}
