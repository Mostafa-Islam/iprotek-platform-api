/**
 * File: src/services/requests/my-services.controller.ts
 * Purpose: "My Services" routes for residents (Step 43, module "services"): a login linked to an ACTIVE resident with an open stay
 *          orders for THEIR unit; a service of another building or someone else's request → 404.
 *          GET  /my-services                              → my requests (not a resident login → empty)   (my-services.view)
 *          GET  /my-services/catalogue                    → services offered in my building              (my-services.view)
 *          GET  /my-services/catalogue/:id/slots?from=&days= → free / full slots                         (my-services.view)
 *          GET  /my-services/catalogue/:id/image          → its image                                    (my-services.view)
 *          POST /my-services                              → order                                        (my-services.create)
 *          POST /my-services/:id/cancel                   → cancel before the cut-off                    (my-services.create)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { slotsSchema, type SlotsDto } from "../catalogue/service.schema.js";
import { myOrderSchema, type MyOrderDto } from "./service-request.schema.js";
import { ServiceRequestsService } from "./service-requests.service.js";

@RequireModule("services")
@Controller("my-services")
export class MyServicesController {
    constructor(private readonly requests: ServiceRequestsService) { }

    @RequirePermission("my-services.view")
    @Get()
    mine(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.requests.mine(companyCode, user.sub);
    }

    @RequirePermission("my-services.view")
    @Get("catalogue")
    catalogue(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.requests.myCatalogue(companyCode, user.sub);
    }

    @RequirePermission("my-services.view")
    @Get("catalogue/:id/slots")
    slots(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Query(new ZodValidationPipe(slotsSchema)) dto: SlotsDto) {
        return this.requests.mySlots(companyCode, user.sub, id, dto);
    }

    @RequirePermission("my-services.view")
    @Get("catalogue/:id/image")
    async image(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.requests.myImage(companyCode, user.sub, id));
    }

    @RequirePermission("my-services.create")
    @Post()
    order(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(myOrderSchema)) dto: MyOrderDto) {
        return this.requests.orderMine(companyCode, user.sub, dto);
    }

    @RequirePermission("my-services.create")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.requests.cancelMine(companyCode, user.sub, id);
    }
}
