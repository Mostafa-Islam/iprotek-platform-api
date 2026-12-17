/**
 * File: src/services/requests/service-requests.controller.ts
 * Purpose: Service request routes for the office and technicians (Step 43, module "services"). Scope: assigned = my buildings, own =
 *          assigned to my staff record (outside → 404).
 *          GET    /service-requests?view=to-approve|to-assign|today|upcoming&status=&serviceId=&from=&to=&charged=…  (service-requests.view)
 *          GET    /service-requests/form-options                → staff, vendors, services, residents               (service-requests.view)
 *          GET    /service-requests/:id                         → detail + photos, timeline, rating                 (service-requests.view)
 *          POST   /service-requests                             → order for a resident                              (service-requests.create)
 *          POST   /service-requests/:id/approve · /reject {reason} · /assign {staffId | vendorId} · /cancel {reason} · /charge {charged}
 *                                                                                                                   (service-requests.approve)
 *          POST   /service-requests/:id/start · /done {notes?}                                                       (service-requests.edit)
 *          PATCH  /service-requests/:id {officeNotes}                                                                (service-requests.edit)
 *          POST   /service-requests/:id/photos (multipart "photos") · DELETE …/:photoId                              (service-requests.edit)
 *          GET    /service-requests/:id/photos/:photoId                                                              (service-requests.view)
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
import {
    assignSchema,
    chargeSchema,
    doneSchema,
    MAX_REQUEST_PHOTO_BYTES,
    MAX_REQUEST_PHOTOS,
    notesSchema,
    officeOrderSchema,
    reasonSchema,
    requestFilterSchema,
    type AssignDto,
    type ChargeDto,
    type DoneDto,
    type NotesDto,
    type OfficeOrderDto,
    type ReasonDto,
    type RequestFilterDto,
} from "./service-request.schema.js";
import { ServiceRequestsService } from "./service-requests.service.js";

@RequireModule("services")
@Controller("service-requests")
export class ServiceRequestsController {
    constructor(private readonly requests: ServiceRequestsService) { }

    @RequirePermission("service-requests.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(requestFilterSchema)) filter: RequestFilterDto) {
        return this.requests.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("service-requests.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.requests.formOptions(companyCode, user.sub);
    }

    @RequirePermission("service-requests.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.requests.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("service-requests.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(officeOrderSchema)) dto: OfficeOrderDto) {
        return this.requests.createForResident(companyCode, user.sub, dto);
    }

    @RequirePermission("service-requests.edit")
    @Patch(":id")
    updateNotes(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(notesSchema)) dto: NotesDto) {
        return this.requests.updateNotes(companyCode, user.sub, id, dto);
    }

    // ---------- Steps ----------

    @RequirePermission("service-requests.approve")
    @HttpCode(200)
    @Post(":id/approve")
    approve(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.requests.approve(companyCode, user.sub, id);
    }

    @RequirePermission("service-requests.approve")
    @HttpCode(200)
    @Post(":id/reject")
    reject(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.requests.reject(companyCode, user.sub, id, dto);
    }

    @RequirePermission("service-requests.approve")
    @HttpCode(200)
    @Post(":id/assign")
    assign(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(assignSchema)) dto: AssignDto) {
        return this.requests.assign(companyCode, user.sub, id, dto);
    }

    @RequirePermission("service-requests.approve")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reasonSchema)) dto: ReasonDto) {
        return this.requests.cancel(companyCode, user.sub, id, dto);
    }

    @RequirePermission("service-requests.approve")
    @HttpCode(200)
    @Post(":id/charge")
    charge(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(chargeSchema)) dto: ChargeDto) {
        return this.requests.charge(companyCode, user.sub, id, dto);
    }

    @RequirePermission("service-requests.edit")
    @HttpCode(200)
    @Post(":id/start")
    start(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.requests.start(companyCode, user.sub, id);
    }

    @RequirePermission("service-requests.edit")
    @HttpCode(200)
    @Post(":id/done")
    done(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(doneSchema)) dto: DoneDto) {
        return this.requests.done(companyCode, user.sub, id, dto);
    }

    // ---------- Photos ----------

    @RequirePermission("service-requests.edit")
    @Post(":id/photos")
    @UseInterceptors(FilesInterceptor("photos", MAX_REQUEST_PHOTOS, { limits: { fileSize: MAX_REQUEST_PHOTO_BYTES } }))
    addPhotos(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @UploadedFiles() files: UploadedFile[]) {
        return this.requests.addPhotos(companyCode, user.sub, id, files);
    }

    @RequirePermission("service-requests.edit")
    @Delete(":id/photos/:photoId")
    removePhoto(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("photoId", ParseUUIDPipe) photoId: string) {
        return this.requests.removePhoto(companyCode, user.sub, id, photoId);
    }

    @RequirePermission("service-requests.view")
    @Get(":id/photos/:photoId")
    async photo(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("photoId", ParseUUIDPipe) photoId: string) {
        return streamStoredFile(await this.requests.readPhoto(companyCode, user.sub, id, photoId));
    }
}
