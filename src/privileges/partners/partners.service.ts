/**
 * File: src/privileges/partners/partners.service.ts
 * Purpose: Partners (merchants) and their offers (Step 44): company-wide reference data.
 *          - newLink(): the partner's page /redeem/<token>. Only the sha256 is stored, so the link is shown ONCE; a new one stops the old one
 *          - a partner / offer that was used is deactivated, not deleted (NoAction)
 *          - logo and offer picture: 1 image, 3 MB, checked by its bytes
 */
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { diffChanges, type AuditChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService } from "../../auth/data-scope.js";
import { hashToken, newToken } from "../../auth/token.util.js";
import { nextCode, withCodeRetry } from "../../common/codes.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import type { AuditAction, Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { assertTiers, checkPicture, day, dayOrNull, toDay, type Tx } from "../privilege-context.js";
import type { OfferDto, PartnerDto } from "../privilege.schema.js";

const OFFER_INCLUDE = { tiers: { select: { id: true, name: true } }, _count: { select: { redemptions: true } } } satisfies Prisma.PrivilegeOfferInclude;
type OfferRow = Prisma.PrivilegeOfferGetPayload<{ include: typeof OFFER_INCLUDE }>;

const toOffer = ({ tiers, _count, imageStored, imageName: _n, imageMime: _m, companyId: _c, createdById: _b, startsOn, endsOn, ...o }: OfferRow) => ({
    ...o,
    startsOn: day(startsOn),
    endsOn: dayOrNull(endsOn),
    tiers,
    tierIds: tiers.map((t) => t.id),
    redemptions: _count.redemptions,
    hasImage: !!imageStored,
});

const offerData = ({ tierIds: _t, startsOn, endsOn, ...o }: OfferDto) => ({ ...o, startsOn: toDay(startsOn), endsOn: endsOn ? toDay(endsOn) : null });
const partnerData = ({ startsOn, endsOn, ...p }: PartnerDto) => ({ ...p, startsOn: toDay(startsOn), endsOn: endsOn ? toDay(endsOn) : null });
type Picture = { stored: string | null; name: string | null; mime: string | null };

@Injectable()
export class PartnersService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
        private readonly storage: StorageService,
    ) { }

    // ---------- Partners ----------

    async findAll(companyCode: string) {
        const rows = await this.prisma.privilegePartner.findMany({ where: { company: { code: companyCode } }, orderBy: { name: "asc" }, include: { _count: { select: { offers: true, redemptions: true } } } });
        return rows.map(({ _count, ...p }) => ({ ...this.row(p), offers: _count.offers, redemptions: _count.redemptions }));
    }

    async findOne(companyCode: string, id: string) {
        const p = await this.partner(companyCode, id);
        const offers = await this.prisma.privilegeOffer.findMany({ where: { partnerId: id }, orderBy: { createdAt: "desc" }, include: OFFER_INCLUDE });
        const latest = await this.prisma.offerRedemption.findMany({ where: { partnerId: id }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, createdAt: true, tierName: true, offer: { select: { title: true } }, card: { select: { code: true } } } });
        return { ...this.row(p), offers: offers.map(toOffer), latest: latest.map((r) => ({ id: r.id, at: r.createdAt, tierName: r.tierName, offerTitle: r.offer.title, cardCode: r.card.code })) };
    }

    async create(companyCode: string, userId: string, dto: PartnerDto) {
        const actor = await this.scopes.actor(userId);
        const { id: companyId } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        await this.assertNameFree(companyId, dto.name);
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const used = await tx.privilegePartner.findMany({ where: { companyId }, select: { code: true } });
                const p = await tx.privilegePartner.create({ data: { ...partnerData(dto), companyId, code: nextCode("PTR-", 4, used.map((x) => x.code)), createdById: actor.userId, createdByName: actor.name }, select: { id: true, code: true } });
                await this.logPartner(tx, "CREATE", p, `Added partner ${p.code}: ${dto.name}`);
                return p;
            }),
        );
    }

    async update(companyCode: string, id: string, dto: PartnerDto) {
        const before = await this.partner(companyCode, id);
        await this.assertNameFree(before.companyId, dto.name, id);
        const data = partnerData(dto);
        const changes = diffChanges(before, data);
        if (Object.keys(changes).length === 0) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.privilegePartner.update({ where: { id }, data });
            await this.logPartner(tx, "UPDATE", before, `Edited partner ${before.code}`, changes);
        });
        return { ok: true };
    }

    async remove(companyCode: string, id: string) {
        const p = await this.partner(companyCode, id);
        const offers = await this.prisma.privilegeOffer.count({ where: { partnerId: id } });
        if (offers > 0) throw new ConflictException(`${p.name} has ${offers} offer(s) — delete them first, or deactivate the partner`);
        await this.prisma.$transaction(async (tx) => {
            await tx.privilegePartner.delete({ where: { id } });
            await this.logPartner(tx, "DELETE", p, `Deleted partner ${p.code}: ${p.name}`);
        });
        if (p.logoStored) await this.storage.removeQuietly([p.logoStored]);
        return { ok: true };
    }

    // The token goes to the office once; the front end builds the link
    async newLink(companyCode: string, id: string) {
        const p = await this.partner(companyCode, id);
        const token = newToken();
        await this.prisma.$transaction(async (tx) => {
            await tx.privilegePartner.update({ where: { id }, data: { redeemTokenHash: hashToken(token), redeemTokenAt: new Date() } });
            await this.logPartner(tx, "UPDATE", p, p.redeemTokenHash ? `Made a new page link for ${p.name} — the old link stops working` : `Made the page link for ${p.name}`);
        });
        return { token };
    }

    async logo(companyCode: string, id: string) {
        const p = await this.partner(companyCode, id);
        return this.picture({ stored: p.logoStored, name: p.logoName, mime: p.logoMime });
    }

    async setLogo(companyCode: string, id: string, file: UploadedFile | undefined) {
        const p = await this.partner(companyCode, id);
        await this.savePicture(p.companyId, file, p.logoStored, (tx, x) => tx.privilegePartner.update({ where: { id }, data: { logoStored: x.stored, logoName: x.name, logoMime: x.mime } }), (tx) => this.logPartner(tx, "UPDATE", p, `Changed the logo of ${p.name}`));
        return { ok: true };
    }

    // ---------- Offers ----------

    async createOffer(companyCode: string, userId: string, partnerId: string, dto: OfferDto) {
        const actor = await this.scopes.actor(userId);
        const p = await this.partner(companyCode, partnerId);
        await assertTiers(this.prisma, p.companyId, dto.tierIds);
        return this.prisma.$transaction(async (tx) => {
            const o = await tx.privilegeOffer.create({ data: { ...offerData(dto), companyId: p.companyId, partnerId, createdById: actor.userId, createdByName: actor.name, tiers: { connect: dto.tierIds.map((id) => ({ id })) } }, select: { id: true } });
            await this.logOffer(tx, "CREATE", o.id, p.code, `Added offer "${dto.title}" of ${p.name}`);
            return o;
        });
    }

    async updateOffer(companyCode: string, id: string, dto: OfferDto) {
        const o = await this.offer(companyCode, id);
        await assertTiers(this.prisma, o.companyId, dto.tierIds);
        const data = offerData(dto);
        const changes = diffChanges(o, data);
        if (o.tiers.map((t) => t.id).sort().join() !== [...dto.tierIds].sort().join()) changes.tiers = { from: o.tiers.map((t) => t.name).join(", ") || "all", to: dto.tierIds.length ? `${dto.tierIds.length} tier(s)` : "all" };
        if (Object.keys(changes).length === 0) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM "PrivilegeOffer" WHERE id = ${id} FOR UPDATE`; // a redemption at this moment is counted first
            await tx.privilegeOffer.update({ where: { id }, data: { ...data, tiers: { set: dto.tierIds.map((t) => ({ id: t })) } } });
            await this.logOffer(tx, "UPDATE", id, o.partner.code, `Edited offer "${dto.title}" of ${o.partner.name}`, changes);
        });
        return { ok: true };
    }

    async removeOffer(companyCode: string, id: string) {
        const o = await this.offer(companyCode, id);
        if (o._count.redemptions > 0) throw new ConflictException(`This offer was used ${o._count.redemptions} time(s) — deactivate it instead of deleting`);
        await this.prisma.$transaction(async (tx) => {
            await tx.privilegeOffer.delete({ where: { id } });
            await this.logOffer(tx, "DELETE", id, o.partner.code, `Deleted offer "${o.title}" of ${o.partner.name}`);
        });
        if (o.imageStored) await this.storage.removeQuietly([o.imageStored]);
        return { ok: true };
    }

    async offerImage(companyCode: string, id: string) {
        const o = await this.offer(companyCode, id);
        return this.picture({ stored: o.imageStored, name: o.imageName, mime: o.imageMime });
    }

    async setOfferImage(companyCode: string, id: string, file: UploadedFile | undefined) {
        const o = await this.offer(companyCode, id);
        await this.savePicture(o.companyId, file, o.imageStored, (tx, x) => tx.privilegeOffer.update({ where: { id }, data: { imageStored: x.stored, imageName: x.name, imageMime: x.mime } }), (tx) => this.logOffer(tx, "UPDATE", id, o.partner.code, `Changed the picture of "${o.title}"`));
        return { ok: true };
    }

    // The caller checked who asks
    async picture(p: Picture) {
        if (!p.stored) throw new NotFoundException("Image not found");
        return { bytes: await this.storage.read(p.stored), mimeType: p.mime!, fileName: p.name! };
    }

    // ---------- Private ----------

    private row({ redeemTokenHash, logoStored, logoName: _n, logoMime: _m, companyId: _c, createdById: _b, startsOn, endsOn, ...p }: Prisma.PrivilegePartnerGetPayload<object>) {
        return { ...p, startsOn: day(startsOn), endsOn: dayOrNull(endsOn), hasLogo: !!logoStored, hasLink: !!redeemTokenHash };
    }

    private async savePicture(companyId: string, file: UploadedFile | undefined, old: string | null, save: (tx: Tx, p: Picture) => Promise<unknown>, log: (tx: Tx) => Promise<void>) {
        const checked = checkPicture(file);
        await withSavedUploads(this.storage, `privileges/${companyId}`, [checked], ([stored]) =>
            this.prisma.$transaction(async (tx) => {
                await save(tx, { stored, name: checked.fileName, mime: checked.type.mime });
                await log(tx);
            }),
        );
        if (old) await this.storage.removeQuietly([old]);
    }

    private async partner(companyCode: string, id: string) {
        const p = await this.prisma.privilegePartner.findFirst({ where: { id, company: { code: companyCode } } });
        if (!p) throw new NotFoundException("Partner not found");
        return p;
    }

    private async offer(companyCode: string, id: string) {
        const o = await this.prisma.privilegeOffer.findFirst({ where: { id, company: { code: companyCode } }, include: { ...OFFER_INCLUDE, partner: { select: { code: true, name: true } } } });
        if (!o) throw new NotFoundException("Offer not found");
        return o;
    }

    private async assertNameFree(companyId: string, name: string, exceptId?: string) {
        const other = await this.prisma.privilegePartner.findFirst({ where: { companyId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { code: true } });
        if (other) throw new ConflictException(`A partner with this name exists already (${other.code})`);
    }

    private logPartner(tx: Tx, action: AuditAction, p: { id: string; code: string }, summary: string, changes?: AuditChanges) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.privilegePartner, entityId: p.id, entityCode: p.code, summary, changes });
    }

    private logOffer(tx: Tx, action: AuditAction, id: string, partnerCode: string, summary: string, changes?: AuditChanges) {
        return this.audit.log(tx, { action, entityType: AUDIT_ENTITY.privilegeOffer, entityId: id, entityCode: partnerCode, summary, changes });
    }
}
