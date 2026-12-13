/**
 * File: src/facilities/bookings/bookings.controller.ts
 * Purpose: Facility booking routes for the office (Step 37, module "facilities"). Data scope: assigned = facilities in
 *          my buildings, own = bookings I made (outside → 404).
 *          GET    /bookings?view=to-approve|today|upcoming|closure|ended&status=&facilityId=&buildingId=&unitId=&from=&to=&search=
 *                                                   → list + quick-view counts                         (facilities.view)
 *          GET    /bookings/form-options            → ACTIVE facilities + current residents             (facilities.create)
 *          GET    /bookings/:id                     → detail + timeline                                (facilities.view)
 *          POST   /bookings                         → book for a resident (CONFIRMED; overrideReason
 *                                                     needs facilities.approve)                         (facilities.create)
 *          POST   /bookings/:id/approve             → REQUESTED → CONFIRMED                             (facilities.approve)
 *          POST   /bookings/:id/reject              → REQUESTED → REJECTED (reason)                     (facilities.approve)
 *          POST   /bookings/:id/cancel              → any open booking (reason)                         (facilities.approve)
 *          POST   /bookings/:id/complete            → CONFIRMED → COMPLETED (from the start)            (facilities.approve)
 *          POST   /bookings/:id/no-show             → CONFIRMED → NO_SHOW (from the start)              (facilities.approve)
 *          PATCH  /bookings/:id                     → office notes                                      (facilities.edit)
 *          Two bookings of the same time → the second gets 409 "This time is already booked…".
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import {
    bookingFilterSchema,
    officeBookingSchema,
    optionalNoteSchema,
    reasonSchema,
    updateBookingSchema,
    type BookingFilterDto,
    type OfficeBookingDto,
    type OptionalNoteDto,
    type ReasonDto,
    type UpdateBookingDto,
} from "./booking.schema.js";
import { BookingsService } from "./bookings.service.js";

// Module "facilities": 403 when the company's subscription doesn't include it
@RequireModule("facilities")
@Controller("bookings")
export class BookingsController {
    constructor(private readonly bookings: BookingsService) { }

    @RequirePermission("facilities.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(bookingFilterSchema)) filter: BookingFilterDto) {
        return this.bookings.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("facilities.create")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.bookings.formOptions(companyCode, user.sub);
    }

    @RequirePermission("facilities.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.bookings.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("facilities.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(officeBookingSchema)) dto: OfficeBookingDto) {
        return this.bookings.createForResident(companyCode, user.sub, dto);
    }

    @RequirePermission("facilities.approve")
    @HttpCode(200)
    @Post(":id/approve")
    approve(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(optionalNoteSchema)) dto: OptionalNoteDto,
    ) {
        return this.bookings.approve(companyCode, user.sub, id, dto);
    }

    @RequirePermission("facilities.approve")
    @HttpCode(200)
    @Post(":id/reject")
    reject(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.bookings.reject(companyCode, user.sub, id, dto);
    }

    @RequirePermission("facilities.approve")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.bookings.cancel(companyCode, user.sub, id, dto);
    }

    @RequirePermission("facilities.approve")
    @HttpCode(200)
    @Post(":id/complete")
    complete(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(optionalNoteSchema)) dto: OptionalNoteDto,
    ) {
        return this.bookings.complete(companyCode, user.sub, id, dto);
    }

    @RequirePermission("facilities.approve")
    @HttpCode(200)
    @Post(":id/no-show")
    noShow(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(optionalNoteSchema)) dto: OptionalNoteDto,
    ) {
        return this.bookings.noShow(companyCode, user.sub, id, dto);
    }

    @RequirePermission("facilities.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(updateBookingSchema)) dto: UpdateBookingDto,
    ) {
        return this.bookings.update(companyCode, user.sub, id, dto);
    }
}
