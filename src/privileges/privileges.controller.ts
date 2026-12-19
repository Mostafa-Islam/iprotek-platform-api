/**
 * File: src/privileges/privileges.controller.ts
 * Purpose: Routes of the Privileges module (Step 44).
 *          Office (privileges.*): GET|POST /privilege-tiers · PATCH|DELETE /privilege-tiers/:id
 *            GET /privilege-cards?tierId=&buildingId=&state=&search= · GET /privilege-cards/form-options · POST /privilege-cards (edit)
 *            POST /privilege-cards/:id/end {reason} | renew {validUntil} | new-qr (edit) · POST /privilege-cards/refresh (edit)
 *            GET|POST /privilege-partners · GET|PATCH|DELETE /privilege-partners/:id · POST …/:id/link (edit) · GET|POST …/:id/logo
 *            POST /privilege-partners/:id/offers · PATCH|DELETE /privilege-offers/:id · GET|POST /privilege-offers/:id/image
 *          Residents (my-privileges.*): GET /my-privileges/card | offers | classes · GET …/offers/:id/image, …/partners/:id/logo
 *            POST /my-privileges/classes/:sessionId/book · POST /my-privileges/bookings/:id/cancel (create)
 *          Reports (reports.view / .export): GET /privilege-reports/form-options | :key | :key/export
 */
import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as Upload } from "../common/storage/uploads.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { RequireModule } from "../subscriptions/require-module.decorator.js";
import { CardsService } from "./cards/cards.service.js";
import { MyPrivilegesService } from "./my-privileges/my-privileges.service.js";
import { PartnersService } from "./partners/partners.service.js";
import { MAX_PICTURE_BYTES } from "./privilege-context.js";
import {
    cardFilterSchema,
    cardReasonSchema,
    giveCardSchema,
    offerSchema,
    partnerSchema,
    PRIVILEGE_REPORTS,
    privilegeReportSchema,
    renewSchema,
    tierSchema,
    type CardFilterDto,
    type GiveCardDto,
    type OfferDto,
    type PartnerDto,
    type PrivilegeReportDto,
    type PrivilegeReportKey,
    type TierDto,
} from "./privilege.schema.js";
import { PrivilegeReportsService } from "./reports/privilege-reports.service.js";
import { TiersService } from "./tiers/tiers.service.js";

const MODULE = "privileges";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const picture = () => FileInterceptor("file", { limits: { fileSize: MAX_PICTURE_BYTES } });

@RequireModule(MODULE)
@Controller("privilege-tiers")
export class PrivilegeTiersController {
    constructor(private readonly tiers: TiersService) { }

    @RequirePermission("privileges.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string) {
        return this.tiers.findAll(companyCode);
    }

    @RequirePermission("privileges.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(tierSchema)) dto: TierDto) {
        return this.tiers.create(companyCode, user.sub, dto);
    }

    @RequirePermission("privileges.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(tierSchema)) dto: TierDto) {
        return this.tiers.update(companyCode, id, dto);
    }

    @RequirePermission("privileges.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.tiers.remove(companyCode, id);
    }
}

@RequireModule(MODULE)
@Controller("privilege-cards")
export class PrivilegeCardsController {
    constructor(private readonly cards: CardsService) { }

    @RequirePermission("privileges.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(cardFilterSchema)) filter: CardFilterDto) {
        return this.cards.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("privileges.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.cards.formOptions(companyCode, user.sub);
    }

    @RequirePermission("privileges.edit")
    @Post()
    give(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(giveCardSchema)) dto: GiveCardDto) {
        return this.cards.give(companyCode, user.sub, dto);
    }

    @RequirePermission("privileges.edit")
    @HttpCode(200)
    @Post("refresh")
    async refresh(@CurrentCompany() companyCode: string) {
        return { changed: await this.cards.syncCompany(companyCode) };
    }

    @RequirePermission("privileges.edit")
    @HttpCode(200)
    @Post(":id/end")
    end(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(cardReasonSchema)) dto: { reason: string }) {
        return this.cards.endByOffice(companyCode, user.sub, id, dto.reason);
    }

    @RequirePermission("privileges.edit")
    @HttpCode(200)
    @Post(":id/renew")
    renew(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(renewSchema)) dto: { validUntil: string }) {
        return this.cards.renew(companyCode, user.sub, id, dto.validUntil);
    }

    @RequirePermission("privileges.edit")
    @HttpCode(200)
    @Post(":id/new-qr")
    newQr(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.cards.newQr(companyCode, user.sub, id);
    }
}

@RequireModule(MODULE)
@Controller("privilege-partners")
export class PrivilegePartnersController {
    constructor(private readonly partners: PartnersService) { }

    @RequirePermission("privileges.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string) {
        return this.partners.findAll(companyCode);
    }

    @RequirePermission("privileges.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.partners.findOne(companyCode, id);
    }

    @RequirePermission("privileges.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(partnerSchema)) dto: PartnerDto) {
        return this.partners.create(companyCode, user.sub, dto);
    }

    @RequirePermission("privileges.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(partnerSchema)) dto: PartnerDto) {
        return this.partners.update(companyCode, id, dto);
    }

    @RequirePermission("privileges.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.partners.remove(companyCode, id);
    }

    @RequirePermission("privileges.edit")
    @HttpCode(200)
    @Post(":id/link")
    link(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.partners.newLink(companyCode, id);
    }

    @RequirePermission("privileges.view")
    @Get(":id/logo")
    async logo(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.partners.logo(companyCode, id));
    }

    @RequirePermission("privileges.edit")
    @Post(":id/logo")
    @UseInterceptors(picture())
    setLogo(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @UploadedFile() file: Upload) {
        return this.partners.setLogo(companyCode, id, file);
    }

    @RequirePermission("privileges.create")
    @Post(":id/offers")
    addOffer(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(offerSchema)) dto: OfferDto) {
        return this.partners.createOffer(companyCode, user.sub, id, dto);
    }
}

@RequireModule(MODULE)
@Controller("privilege-offers")
export class PrivilegeOffersController {
    constructor(private readonly partners: PartnersService) { }

    @RequirePermission("privileges.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(offerSchema)) dto: OfferDto) {
        return this.partners.updateOffer(companyCode, id, dto);
    }

    @RequirePermission("privileges.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.partners.removeOffer(companyCode, id);
    }

    @RequirePermission("privileges.view")
    @Get(":id/image")
    async image(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.partners.offerImage(companyCode, id));
    }

    @RequirePermission("privileges.edit")
    @Post(":id/image")
    @UseInterceptors(picture())
    setImage(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string, @UploadedFile() file: Upload) {
        return this.partners.setOfferImage(companyCode, id, file);
    }
}

@RequireModule(MODULE)
@Controller("my-privileges")
export class MyPrivilegesController {
    constructor(private readonly mine: MyPrivilegesService) { }

    @RequirePermission("my-privileges.view")
    @Get("card")
    card(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.mine.card(companyCode, user.sub);
    }

    @RequirePermission("my-privileges.view")
    @Get("offers")
    offers(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.mine.offers(companyCode, user.sub);
    }

    @RequirePermission("my-privileges.view")
    @Get("offers/:id/image")
    async offerImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.mine.offerImage(companyCode, user.sub, id));
    }

    @RequirePermission("my-privileges.view")
    @Get("partners/:id/logo")
    async partnerLogo(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.mine.partnerLogo(companyCode, user.sub, id));
    }

    @RequirePermission("my-privileges.view")
    @Get("classes")
    classes(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.mine.myClasses(companyCode, user.sub);
    }

    @RequirePermission("my-privileges.create")
    @Post("classes/:sessionId/book")
    book(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("sessionId", ParseUUIDPipe) sessionId: string) {
        return this.mine.book(companyCode, user.sub, sessionId);
    }

    @RequirePermission("my-privileges.create")
    @HttpCode(200)
    @Post("bookings/:id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.mine.leave(companyCode, user.sub, id);
    }
}

@RequireModule(MODULE)
@Controller("privilege-reports")
export class PrivilegeReportsController {
    constructor(private readonly reports: PrivilegeReportsService) { }

    @RequirePermission("reports.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.reports.formOptions(companyCode, user.sub);
    }

    @RequirePermission("reports.export")
    @Get(":key/export")
    async export(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("key") key: string, @Query(new ZodValidationPipe(privilegeReportSchema)) filter: PrivilegeReportDto) {
        const file = await this.reports.export(companyCode, user.sub, reportKey(key), filter);
        return new StreamableFile(file.buffer, { type: XLSX, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("reports.view")
    @Get(":key")
    run(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("key") key: string, @Query(new ZodValidationPipe(privilegeReportSchema)) filter: PrivilegeReportDto) {
        return this.reports.run(companyCode, user.sub, reportKey(key), filter);
    }
}

// Unknown report → 404
function reportKey(key: string): PrivilegeReportKey {
    const known = PRIVILEGE_REPORTS.find((k) => k === key);
    if (!known) throw new NotFoundException("Report not found");
    return known;
}
