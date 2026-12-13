/**
 * File: src/facilities/bookings/my-bookings.controller.ts
 * Purpose: "Book a facility" / "My Bookings" routes for residents (Step 37, module "facilities"): a login linked to an
 *          ACTIVE resident with an open stay books facilities of THEIR building for THEIR unit; another building's
 *          facility, another unit's booking or another company → 404. Reduced shapes (no office notes / staff / other units).
 *          GET    /my-bookings                                        → my unit's bookings + block   (bookings.view;
 *                                                                       not a resident login → empty)
 *          GET    /my-bookings/facilities                             → my building's facilities     (bookings.view)
 *          GET    /my-bookings/facilities/:id/availability?from=&days= → free / full / closed cells  (bookings.view)
 *          GET    /my-bookings/facilities/:id/photos/:photoId         → a facility photo             (bookings.view)
 *          POST   /my-bookings                                        → book (REQUESTED / CONFIRMED) (bookings.create)
 *          POST   /my-bookings/:id/cancel                             → cancel before the cut-off    (bookings.create)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { availabilitySchema, type AvailabilityDto } from "../facilities/facility.schema.js";
import { FacilityPhotosService } from "../facilities/facility-photos.service.js";
import { myBookingSchema, type MyBookingDto } from "./booking.schema.js";
import { BookingsService } from "./bookings.service.js";

// Module "facilities": 403 when the company's subscription doesn't include it
@RequireModule("facilities")
@Controller("my-bookings")
export class MyBookingsController {
    constructor(
        private readonly bookings: BookingsService,
        private readonly photos: FacilityPhotosService,
    ) { }

    @RequirePermission("bookings.view")
    @Get()
    mine(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.bookings.mine(companyCode, user.sub);
    }

    @RequirePermission("bookings.view")
    @Get("facilities")
    facilities(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.bookings.myFacilities(companyCode, user.sub);
    }

    @RequirePermission("bookings.view")
    @Get("facilities/:id/availability")
    availability(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Query(new ZodValidationPipe(availabilitySchema)) dto: AvailabilityDto,
    ) {
        return this.bookings.myAvailability(companyCode, user.sub, id, dto);
    }

    @RequirePermission("bookings.view")
    @Get("facilities/:id/photos/:photoId")
    async photo(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        const me = await this.bookings.requireResident(companyCode, user.sub);
        return streamStoredFile(await this.photos.readForResident(id, photoId, me.buildingId, me.companyId));
    }

    @RequirePermission("bookings.create")
    @Post()
    book(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(myBookingSchema)) dto: MyBookingDto) {
        return this.bookings.bookMine(companyCode, user.sub, dto);
    }

    @RequirePermission("bookings.create")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.bookings.cancelMine(companyCode, user.sub, id);
    }
}
