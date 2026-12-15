/**
 * File: src/leasing/commissions/commissions.controller.ts
 * Purpose: Agents' commissions (Step 40, module "leasing"). Scope through the lease (outside → 404).
 *          GET  /commissions?view=due&status=&payer=&contractId=&agentId=&buildingId=&search= → list (owner-billing.view)
 *          POST /commissions/:id/approve                         → four-eyes setting             (owner-billing.approve)
 *          POST /commissions/:id/pay {paidOn, method, reference} → paid to the agent             (owner-billing.edit)
 *          POST /commissions/:id/cancel {reason}                 → not on an owner invoice (409) (owner-billing.approve)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { reasonSchema, type ReasonDto } from "../leasing.schema.js";
import { commissionFilterSchema, payCommissionSchema, type CommissionFilterDto, type PayCommissionDto } from "./commission.schema.js";
import { CommissionsService } from "./commissions.service.js";

@RequireModule("leasing")
@Controller("commissions")
export class CommissionsController {
    constructor(private readonly commissions: CommissionsService) { }

    @RequirePermission("owner-billing.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(commissionFilterSchema)) filter: CommissionFilterDto) {
        return this.commissions.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("owner-billing.approve")
    @HttpCode(200)
    @Post(":id/approve")
    approve(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.commissions.approve(companyCode, user.sub, id);
    }

    @RequirePermission("owner-billing.edit")
    @HttpCode(200)
    @Post(":id/pay")
    pay(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(payCommissionSchema)) dto: PayCommissionDto) {
        return this.commissions.pay(companyCode, user.sub, id, dto);
    }

    @RequirePermission("owner-billing.approve")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.commissions.cancel(companyCode, user.sub, id, dto);
    }
}
