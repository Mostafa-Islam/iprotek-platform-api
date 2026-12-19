/**
 * File: src/privileges/partners/redeem.service.ts
 * Purpose: The partner's page (Step 44), WITHOUT a login: the long random token of the link is the only key.
 *          - the partner sees only: first name, tier, valid / expired, and which offers this card may use
 *          - limits: 60 requests a minute per link and address; after 10 wrong cards in 10 minutes the link waits (guessing codes)
 *          - redeem(): locks the offer row, counts the resident's uses again, then saves → over the limit 409. The page sends its own
 *            requestKey, so pressing Confirm twice counts once
 *          - one audit row "Partner <name>"; unknown link, suspended company or module off → the same 404
 */
import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { hashToken } from "../../auth/token.util.js";
import { RateLimiter } from "../../common/rate-limit.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { cardKey, dayCodeMatches, readCardInput, verifyCard } from "../cards/card-token.js";
import { day, dayOrNull, privilegeClock, toDay, type Clock } from "../privilege-context.js";
import type { RedeemDto } from "../privilege.schema.js";
import { cardState } from "../tiers/tier-rules.js";
import { isRunning, offerProblem } from "./offer-rules.js";
import { PartnersService } from "./partners.service.js";

const NOT_VALID = "This card isn't valid — ask the resident to open the card in the app again";
const tooMany = () => new HttpException("Too many tries — please wait a few minutes", 429);

@Injectable()
export class RedeemService {
    private readonly requests = new RateLimiter(60, 60_000);
    private readonly wrongCards = new RateLimiter(10, 10 * 60_000);
    private readonly key = cardKey(process.env.JWT_SECRET ?? "");

    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly audit: AuditService,
        private readonly partners: PartnersService, // pictures
    ) { }

    async page(token: string, ip: string | null) {
        const { partner, clock } = await this.open(token, ip);
        return { partnerName: partner.name, partnerNameAr: partner.nameAr, hasLogo: !!partner.logoStored, companyName: clock.companyName, active: isRunning(this.dates(partner), clock.today) };
    }

    async logo(token: string, ip: string | null) {
        const { partner } = await this.open(token, ip);
        return this.partners.picture({ stored: partner.logoStored, name: partner.logoName, mime: partner.logoMime });
    }

    async check(token: string, ip: string | null, text: string) {
        const { partner, clock } = await this.open(token, ip);
        const card = await this.card(partner.id, clock, text);
        const state = cardState({ validUntil: day(card.validUntil), endedAt: card.endedAt }, clock.today);
        const offers = await this.prisma.privilegeOffer.findMany({ where: { partnerId: partner.id, status: "ACTIVE" }, orderBy: { title: "asc" }, include: { tiers: { select: { id: true } } } });
        const used = await this.prisma.offerRedemption.groupBy({ by: ["offerId"], where: { partnerId: partner.id, residentId: card.residentId! }, _count: true });
        return {
            firstName: card.residentName.trim().split(/\s+/)[0],
            tierName: card.tier.name,
            tierColor: card.tier.color,
            valid: state === "valid",
            offers:
                state !== "valid"
                    ? []
                    : offers.flatMap((o) => {
                          const rule = { status: o.status, startsOn: day(o.startsOn), endsOn: dayOrNull(o.endsOn), maxPerResident: o.maxPerResident, tierIds: o.tiers.map((t) => t.id) };
                          // Offers of other tiers or dates are nobody's business here
                          if (!isRunning(rule, clock.today) || (rule.tierIds.length && !rule.tierIds.includes(card.tierId))) return [];
                          const times = used.find((u) => u.offerId === o.id)?._count ?? 0;
                          return [{ id: o.id, title: o.title, discountText: o.discountText, terms: o.terms, problem: offerProblem(rule, this.dates(partner), card.tierId, times, clock.today) }];
                      }),
        };
    }

    async redeem(token: string, ip: string | null, dto: RedeemDto) {
        const { partner, clock } = await this.open(token, ip);
        const before = await this.prisma.offerRedemption.findUnique({ where: { partnerId_requestKey: { partnerId: partner.id, requestKey: dto.requestKey } }, select: { offer: { select: { title: true } } } });
        if (before) return { ok: true, offerTitle: before.offer.title }; // the same press again
        const card = await this.card(partner.id, clock, dto.card);
        if (cardState({ validUntil: day(card.validUntil), endedAt: card.endedAt }, clock.today) !== "valid") throw new ConflictException("This card has expired");

        return this.prisma.$transaction(async (tx) => {
            // THE guard of the limit: uses of one offer are counted one after the other
            await tx.$queryRaw`SELECT id FROM "PrivilegeOffer" WHERE id = ${dto.offerId} FOR UPDATE`;
            const offer = await tx.privilegeOffer.findFirst({ where: { id: dto.offerId, partnerId: partner.id }, include: { tiers: { select: { id: true } } } });
            if (!offer) throw new BadRequestException("Choose an offer of the list");
            if (await tx.offerRedemption.findUnique({ where: { partnerId_requestKey: { partnerId: partner.id, requestKey: dto.requestKey } }, select: { id: true } })) return { ok: true, offerTitle: offer.title };
            const used = await tx.offerRedemption.count({ where: { offerId: offer.id, residentId: card.residentId } });
            const problem = offerProblem({ status: offer.status, startsOn: day(offer.startsOn), endsOn: dayOrNull(offer.endsOn), maxPerResident: offer.maxPerResident, tierIds: offer.tiers.map((t) => t.id) }, this.dates(partner), card.tierId, used, clock.today);
            if (problem) throw new ConflictException(problem);
            const row = await tx.offerRedemption.create({ data: { companyId: partner.companyId, offerId: offer.id, partnerId: partner.id, cardId: card.id, residentId: card.residentId, tierName: card.tier.name, requestKey: dto.requestKey, day: toDay(clock.today) }, select: { id: true } });
            await this.audit.log(tx, {
                companyId: partner.companyId,
                actor: { type: "SYSTEM", id: null, name: `Partner ${partner.name}` },
                action: "CREATE",
                entityType: AUDIT_ENTITY.privilegeOffer,
                entityId: row.id,
                entityCode: card.code,
                summary: `Card ${card.code} used "${offer.title}" at ${partner.name}`,
                places: [{ buildingId: card.buildingId }],
            });
            return { ok: true, offerTitle: offer.title };
        });
    }

    // ---------- Private ----------

    private dates = (p: { status: string; startsOn: Date; endsOn: Date | null }) => ({ status: p.status, startsOn: day(p.startsOn), endsOn: dayOrNull(p.endsOn) });

    private async open(token: string, ip: string | null) {
        const hash = hashToken(token);
        if (!this.requests.take(`${hash}:${ip ?? ""}`)) throw tooMany();
        const partner = /^[0-9a-f]{64}$/.test(token) ? await this.prisma.privilegePartner.findUnique({ where: { redeemTokenHash: hash }, include: { company: { select: { code: true, status: true } } } }) : null;
        if (!partner || partner.company.status !== "ACTIVE" || !(await this.subscriptions.hasModule(partner.company.code, "privileges"))) throw new NotFoundException("This link doesn't work any more — ask the building office for a new one");
        return { partner, clock: await privilegeClock(this.prisma, this.settings, partner.company.code) };
    }

    // The card behind a scanned QR or a typed number + code; every failure sounds the same and counts as a wrong try
    private async card(partnerId: string, clock: Clock, text: string) {
        if (this.wrongCards.full(partnerId)) throw tooMany();
        const input = readCardInput(text);
        const include = { tier: { select: { name: true, color: true } } } as const;
        if (input?.kind === "token") {
            const checked = verifyCard(this.key, input.token, clock.now);
            if (!checked.ok && checked.reason === "expired") throw new ConflictException("This QR code is too old — ask the resident to open the card in the app again");
            const card = checked.ok ? await this.prisma.privilegeCard.findFirst({ where: { id: checked.cardId, companyId: clock.companyId, tokenVersion: checked.version, residentId: { not: null } }, include }) : null;
            if (card) return card;
        } else if (input) {
            const card = await this.prisma.privilegeCard.findFirst({ where: { code: input.code, companyId: clock.companyId, endedAt: null, residentId: { not: null } }, include });
            if (card && dayCodeMatches(this.key, card, clock.today, input.dayCode)) return card;
        }
        this.wrongCards.take(partnerId);
        throw new BadRequestException(input ? NOT_VALID : "Scan the QR code, or type the card number and its 6-digit code (PRV-000001 123456)");
    }
}
