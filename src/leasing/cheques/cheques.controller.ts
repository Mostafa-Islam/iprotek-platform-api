/**
 * File: src/leasing/cheques/cheques.controller.ts
 * Purpose: Post-dated cheque routes (Step 39, module "leasing"). Scope through the lease (outside → 404).
 *          GET  /rent-cheques?view=to-deposit|deposited|bounced|in-hand|to-return&buildingId=&contractId=&search= (rent.view)
 *          POST /rent-cheques/contracts/:contractId {receivedOn, bankName, drawerName, cheques[]} → receive     (rent.create)
 *          POST /rent-cheques/:id/deposit {depositedOn}                          → at the bank                   (rent.edit)
 *          POST /rent-cheques/:id/clear {clearedOn}                              → cleared = payment + receipt   (rent.edit)
 *          POST /rent-cheques/:id/bounce {bouncedOn, reason, bankCharge?}        → bounced (payment reversed)    (rent.edit)
 *          POST /rent-cheques/:id/replace {new cheque}                           → replaced                      (rent.edit)
 *          POST /rent-cheques/:id/return {returnedOn, note?}                     → back to the tenant            (rent.edit)
 *          POST /rent-cheques/:id/cancel {reason}                                → recorded by mistake           (rent.edit)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import type { ReasonDto } from "../leasing.schema.js";
import {
    bounceChequeSchema,
    cancelChequeSchema,
    chequeFilterSchema,
    clearChequeSchema,
    depositChequeSchema,
    receiveChequesSchema,
    replaceChequeSchema,
    returnChequeSchema,
    type BounceChequeDto,
    type ChequeFilterDto,
    type ClearChequeDto,
    type DepositChequeDto,
    type ReceiveChequesDto,
    type ReplaceChequeDto,
    type ReturnChequeDto,
} from "./cheque.schema.js";
import { ChequesService } from "./cheques.service.js";

@RequireModule("leasing")
@Controller("rent-cheques")
export class ChequesController {
    constructor(private readonly cheques: ChequesService) { }

    @RequirePermission("rent.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(chequeFilterSchema)) filter: ChequeFilterDto) {
        return this.cheques.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("rent.create")
    @Post("contracts/:contractId")
    receive(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("contractId", ParseUUIDPipe) contractId: string, @Body(new ZodValidationPipe(receiveChequesSchema)) dto: ReceiveChequesDto) {
        return this.cheques.receive(companyCode, user.sub, contractId, dto);
    }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post(":id/deposit")
    deposit(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(depositChequeSchema)) dto: DepositChequeDto) {
        return this.cheques.deposit(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post(":id/clear")
    clear(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(clearChequeSchema)) dto: ClearChequeDto) {
        return this.cheques.clear(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post(":id/bounce")
    bounce(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(bounceChequeSchema)) dto: BounceChequeDto) {
        return this.cheques.bounce(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post(":id/replace")
    replace(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(replaceChequeSchema)) dto: ReplaceChequeDto) {
        return this.cheques.replace(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post(":id/return")
    returnToTenant(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(returnChequeSchema)) dto: ReturnChequeDto) {
        return this.cheques.returnToTenant(companyCode, user.sub, id, dto);
    }

    @RequirePermission("rent.edit")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(cancelChequeSchema)) dto: ReasonDto) {
        return this.cheques.cancel(companyCode, user.sub, id, dto);
    }
}
