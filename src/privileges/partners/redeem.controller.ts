/**
 * File: src/privileges/partners/redeem.controller.ts
 * Purpose: The partner's page WITHOUT a login (Step 44): @Public(), the link's token is the key (rate limits: redeem.service.ts).
 *          POST /redeem/:token          → partner + company name, is it active?
 *          POST /redeem/:token/check    {card}                       → first name, tier, valid, usable offers
 *          POST /redeem/:token/confirm  {card, offerId, requestKey}  → counts one use (409 over the limit)
 *          GET  /redeem/:token/logo
 */
import { Body, Controller, Get, HttpCode, Param, Post, Req } from "@nestjs/common";
import { clientIp } from "../../audit/audit-context.js";
import type { AuthRequest } from "../../auth/auth.types.js";
import { Public } from "../../auth/public.decorator.js";
import { streamStoredFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { redeemCheckSchema, redeemSchema, type RedeemDto } from "../privilege.schema.js";
import { RedeemService } from "./redeem.service.js";

@Public()
@Controller("redeem")
export class RedeemController {
    constructor(private readonly redeem: RedeemService) { }

    @HttpCode(200)
    @Post(":token")
    page(@Param("token") token: string, @Req() req: AuthRequest) {
        return this.redeem.page(token, clientIp(req));
    }

    @HttpCode(200)
    @Post(":token/check")
    check(@Param("token") token: string, @Req() req: AuthRequest, @Body(new ZodValidationPipe(redeemCheckSchema)) dto: { card: string }) {
        return this.redeem.check(token, clientIp(req), dto.card);
    }

    @HttpCode(200)
    @Post(":token/confirm")
    confirm(@Param("token") token: string, @Req() req: AuthRequest, @Body(new ZodValidationPipe(redeemSchema)) dto: RedeemDto) {
        return this.redeem.redeem(token, clientIp(req), dto);
    }

    @Get(":token/logo")
    async logo(@Param("token") token: string, @Req() req: AuthRequest) {
        return streamStoredFile(await this.redeem.logo(token, clientIp(req)));
    }
}
