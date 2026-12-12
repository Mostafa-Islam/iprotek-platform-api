/**
 * File: src/maintenance/appointments/my-appointments.controller.ts
 * Purpose: "My appointments" routes for residents (Step 35, Maintenance module): a login linked to a resident sees the
 *          visits of their CURRENT unit only (another unit / an old unit / another company → 404) in a reduced shape —
 *          no costs, notes, phones, staff ids, timeline or work-order id.
 *          GET    /my-appointments                        → my unit's visits              (appointments.view;
 *                                                            not a resident login → empty list)
 *          POST   /my-appointments/:id/confirm            → agree to the proposed time    (appointments.edit)
 *          POST   /my-appointments/:id/request-change     → ask for another time (note)   (appointments.edit)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { requestChangeSchema, type RequestChangeDto } from "./appointment.schema.js";
import { AppointmentsService } from "./appointments.service.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("my-appointments")
export class MyAppointmentsController {
    constructor(private readonly appointments: AppointmentsService) { }

    @RequirePermission("appointments.view")
    @Get()
    mine(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.appointments.mine(companyCode, user.sub);
    }

    @RequirePermission("appointments.edit")
    @HttpCode(200)
    @Post(":id/confirm")
    confirm(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.appointments.residentConfirm(companyCode, user.sub, id);
    }

    @RequirePermission("appointments.edit")
    @HttpCode(200)
    @Post(":id/request-change")
    requestChange(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(requestChangeSchema)) dto: RequestChangeDto,
    ) {
        return this.appointments.requestChange(companyCode, user.sub, id, dto);
    }
}
