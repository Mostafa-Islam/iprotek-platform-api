/**
 * File: src/maintenance/appointments/appointments.controller.ts
 * Purpose: Tenant appointment routes for the office and technicians (Step 35, Maintenance module). The work-order data
 *          scope applies to every route (a technician only on their own work orders) — outside it → 404.
 *          GET    /appointments?view=to-book|today|week|no-access&status=&buildingId=&staffId=&workOrderId=&search=
 *                                                          → list + quick-view counts        (work-orders.view)
 *          GET    /work-orders/:id/appointments           → the work order's visits, contacts (work-orders.view)
 *          POST   /work-orders/:id/appointments           → new visit (to book / with a time) (work-orders.edit)
 *          POST   /appointments/:id/schedule              → book or reschedule a time       (work-orders.edit)
 *          POST   /appointments/:id/confirm               → confirm for the resident (phone) (work-orders.edit)
 *          POST   /appointments/:id/done                  → the visit happened              (work-orders.edit)
 *          POST   /appointments/:id/no-access             → nobody let us in (reason)       (work-orders.edit)
 *          POST   /appointments/:id/cancel                → cancel (reason)                 (work-orders.edit)
 *          PATCH  /appointments/:id                       → contact / office notes          (work-orders.edit)
 *          A clash with another visit of the same technician → 409 "Visit clash: …" unless allowClash is sent.
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import {
    appointmentFilterSchema,
    createAppointmentSchema,
    optionalNoteSchema,
    reasonSchema,
    scheduleSchema,
    updateAppointmentSchema,
    type AppointmentFilterDto,
    type CreateAppointmentDto,
    type OptionalNoteDto,
    type ReasonDto,
    type ScheduleDto,
    type UpdateAppointmentDto,
} from "./appointment.schema.js";
import { AppointmentsService } from "./appointments.service.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller()
export class AppointmentsController {
    constructor(private readonly appointments: AppointmentsService) { }

    // Filters are checked (view, statuses, UUIDs) → 400 when wrong
    @RequirePermission("work-orders.view")
    @Get("appointments")
    findAll(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Query(new ZodValidationPipe(appointmentFilterSchema)) filter: AppointmentFilterDto,
    ) {
        return this.appointments.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("work-orders.view")
    @Get("work-orders/:id/appointments")
    forWorkOrder(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.appointments.forWorkOrder(companyCode, user.sub, id);
    }

    @RequirePermission("work-orders.edit")
    @Post("work-orders/:id/appointments")
    create(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(createAppointmentSchema)) dto: CreateAppointmentDto,
    ) {
        return this.appointments.create(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.edit")
    @HttpCode(200)
    @Post("appointments/:id/schedule")
    schedule(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(scheduleSchema)) dto: ScheduleDto,
    ) {
        return this.appointments.schedule(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.edit")
    @HttpCode(200)
    @Post("appointments/:id/confirm")
    confirm(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(optionalNoteSchema)) dto: OptionalNoteDto,
    ) {
        return this.appointments.confirm(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.edit")
    @HttpCode(200)
    @Post("appointments/:id/done")
    done(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(optionalNoteSchema)) dto: OptionalNoteDto,
    ) {
        return this.appointments.done(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.edit")
    @HttpCode(200)
    @Post("appointments/:id/no-access")
    noAccess(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto,
    ) {
        return this.appointments.noAccess(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.edit")
    @HttpCode(200)
    @Post("appointments/:id/cancel")
    cancel(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto,
    ) {
        return this.appointments.cancel(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.edit")
    @Patch("appointments/:id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(updateAppointmentSchema)) dto: UpdateAppointmentDto,
    ) {
        return this.appointments.update(companyCode, user.sub, id, dto);
    }
}
