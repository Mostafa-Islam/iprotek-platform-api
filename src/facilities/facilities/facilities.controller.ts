/**
 * File: src/facilities/facilities/facilities.controller.ts
 * Purpose: Facility routes for the office (Step 37, module "facilities"). Data scope: assigned = my buildings (404).
 *          GET    /facilities?search=&buildingId=&status=&kind=   → list + booking counts      (facilities.view)
 *          GET    /facilities/form-options                        → buildings, levels, areas   (facilities.view)
 *          GET    /facilities/:id                                 → detail + photos, closures  (facilities.view)
 *          GET    /facilities/:id/availability?from=&days=        → day / week grid + bookings (facilities.view)
 *          POST   /facilities                                     → create                     (facilities.create)
 *          PATCH  /facilities/:id                                 → edit (rules, status)       (facilities.edit)
 *          DELETE /facilities/:id                                 → delete (no bookings)       (facilities.delete)
 *          POST   /facilities/:id/photos                          → upload (multipart "photos")(facilities.edit)
 *          POST   /facilities/:id/photos/:photoId/main            → main photo                 (facilities.edit)
 *          DELETE /facilities/:id/photos/:photoId                 → delete a photo             (facilities.edit)
 *          GET    /facilities/:id/photos/:photoId                 → the photo itself           (facilities.view)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFiles, UseInterceptors } from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { BookingsService } from "../bookings/bookings.service.js";
import { FacilitiesService } from "./facilities.service.js";
import { FacilityPhotosService } from "./facility-photos.service.js";
import {
    availabilitySchema,
    facilityFilterSchema,
    facilitySchema,
    MAX_FACILITY_PHOTO_BYTES,
    MAX_FACILITY_PHOTOS,
    type AvailabilityDto,
    type FacilityDto,
    type FacilityFilterDto,
} from "./facility.schema.js";

// Module "facilities": 403 when the company's subscription doesn't include it
@RequireModule("facilities")
@Controller("facilities")
export class FacilitiesController {
    constructor(
        private readonly facilities: FacilitiesService,
        private readonly photos: FacilityPhotosService,
        private readonly bookings: BookingsService,
    ) { }

    @RequirePermission("facilities.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(facilityFilterSchema)) filter: FacilityFilterDto) {
        return this.facilities.findAll(companyCode, user.sub, filter);
    }

    // Before ":id" so "form-options" isn't read as an id
    @RequirePermission("facilities.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.facilities.formOptions(companyCode, user.sub);
    }

    @RequirePermission("facilities.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.facilities.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("facilities.view")
    @Get(":id/availability")
    availability(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Query(new ZodValidationPipe(availabilitySchema)) dto: AvailabilityDto,
    ) {
        return this.bookings.availability(companyCode, user.sub, id, dto);
    }

    @RequirePermission("facilities.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(facilitySchema)) dto: FacilityDto) {
        return this.facilities.create(companyCode, user.sub, dto);
    }

    @RequirePermission("facilities.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(facilitySchema)) dto: FacilityDto,
    ) {
        return this.facilities.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("facilities.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.facilities.remove(companyCode, user.sub, id);
    }

    // ---------- Photos ----------

    // Multipart "photos" (kept in memory); the interceptor stops anything over 5 MB (413), the service checks the bytes
    @RequirePermission("facilities.edit")
    @Post(":id/photos")
    @UseInterceptors(FilesInterceptor("photos", MAX_FACILITY_PHOTOS, { limits: { fileSize: MAX_FACILITY_PHOTO_BYTES } }))
    addPhotos(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @UploadedFiles() files: UploadedFile[]) {
        return this.photos.add(companyCode, user.sub, id, files);
    }

    @RequirePermission("facilities.edit")
    @HttpCode(200)
    @Post(":id/photos/:photoId/main")
    setMain(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return this.photos.setMain(companyCode, user.sub, id, photoId);
    }

    @RequirePermission("facilities.edit")
    @Delete(":id/photos/:photoId")
    removePhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return this.photos.remove(companyCode, user.sub, id, photoId);
    }

    // The photo itself (the front end proxies it, because the browser can't send the token)
    @RequirePermission("facilities.view")
    @Get(":id/photos/:photoId")
    async readPhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return streamStoredFile(await this.photos.read(companyCode, user.sub, id, photoId));
    }
}
