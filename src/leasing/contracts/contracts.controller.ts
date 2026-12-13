/**
 * File: src/leasing/contracts/contracts.controller.ts
 * Purpose: Contract routes (Step 38, module "leasing"): tenant leases (LSE-) and owner management agreements (MGT-).
 *          Scope: assigned = my buildings, own = contracts I created (outside → 404).
 *          GET    /contracts?kind=&status=A,B&buildingId=&unitId=&partyId=&expiring=90|60|30|ended&search=  (leasing.view)
 *          GET    /contracts/:id                         → detail + timeline (+ documents with contract-documents.view) (leasing.view)
 *          POST   /contracts                             → create (lease from an offer / typed in, or agreement) (leasing.create)
 *          PATCH  /contracts/:id                         → edit (DRAFT: terms · SIGNED / ACTIVE: registration, notes) (leasing.edit)
 *          POST   /contracts/:id/sign {signedOn, registration…} → DRAFT → SIGNED                            (leasing.edit)
 *          POST   /contracts/:id/activate {moveInDate}   → SIGNED → ACTIVE (+ Master Tenant / stay / lease dates) (leasing.approve)
 *          POST   /contracts/:id/notice {noticeGivenOn, plannedEndDate, reason} → notice                     (leasing.approve)
 *          POST   /contracts/:id/terminate {endedOn, reason} → ACTIVE → TERMINATED (+ move-out)                (leasing.approve)
 *          POST   /contracts/:id/expire {endedOn?, note} → ACTIVE → EXPIRED after the end (+ move-out)       (leasing.approve)
 *          POST   /contracts/:id/renew {termMonths?, monthlyRent?, feeValue?} → a linked DRAFT                (leasing.create)
 *          POST   /contracts/:id/cancel {reason}         → DRAFT / SIGNED → CANCELLED                        (leasing.approve)
 *          DELETE /contracts/:id                         → delete a draft / cancelled one (not from an offer) (leasing.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { reasonSchema, type ReasonDto } from "../leasing.schema.js";
import {
    activateContractSchema,
    contractFilterSchema,
    createContractSchema,
    expireSchema,
    noticeSchema,
    renewSchema,
    signContractSchema,
    terminateSchema,
    updateContractSchema,
    type ActivateContractDto,
    type ContractFilterDto,
    type CreateContractDto,
    type ExpireDto,
    type NoticeDto,
    type RenewDto,
    type SignContractDto,
    type TerminateDto,
    type UpdateContractDto,
} from "./contract.schema.js";
import { ContractsService } from "./contracts.service.js";

@RequireModule("leasing")
@Controller("contracts")
export class ContractsController {
    constructor(private readonly contracts: ContractsService) { }

    @RequirePermission("leasing.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(contractFilterSchema)) filter: ContractFilterDto) {
        return this.contracts.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("leasing.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.contracts.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("leasing.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(createContractSchema)) dto: CreateContractDto) {
        return this.contracts.create(companyCode, user.sub, dto);
    }

    @RequirePermission("leasing.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateContractSchema)) dto: UpdateContractDto) {
        return this.contracts.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.edit")
    @HttpCode(200)
    @Post(":id/sign")
    sign(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(signContractSchema)) dto: SignContractDto) {
        return this.contracts.sign(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.approve")
    @HttpCode(200)
    @Post(":id/activate")
    activate(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(activateContractSchema)) dto: ActivateContractDto) {
        return this.contracts.activate(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.approve")
    @HttpCode(200)
    @Post(":id/notice")
    notice(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(noticeSchema)) dto: NoticeDto) {
        return this.contracts.giveNotice(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.approve")
    @HttpCode(200)
    @Post(":id/terminate")
    terminate(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(terminateSchema)) dto: TerminateDto) {
        return this.contracts.terminate(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.approve")
    @HttpCode(200)
    @Post(":id/expire")
    expire(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(expireSchema)) dto: ExpireDto) {
        return this.contracts.closeExpired(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.create")
    @Post(":id/renew")
    renew(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(renewSchema)) dto: RenewDto) {
        return this.contracts.renew(companyCode, user.sub, id, dto);
    }

    @RequirePermission("leasing.approve")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.contracts.cancel(companyCode, user.sub, id, dto.reason);
    }

    @RequirePermission("leasing.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.contracts.remove(companyCode, user.sub, id);
    }
}
