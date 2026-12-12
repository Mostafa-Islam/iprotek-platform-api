/**
 * File: src/maintenance/defects/defects.controller.ts
 * Purpose: Defect routes (Step 36, DLP tracking, Maintenance module). The defect data scope applies to every route
 *          (assigned = my buildings, own = defects I recorded / reported) — outside it → 404.
 *          GET    /defects?status=&buildingId=&unitId=&vendorId=&dlpPeriodId=&categoryId=&severity=&eligibility=&overdue=&open=&search=
 *                                                     → list                                        (defects.view)
 *          GET    /defects/form-options               → places, categories, staff, residents, setting (defects.create)
 *          GET    /defects/eligibility?buildingId=&levelId=&unitId=&reportedOn=
 *                                                     → the DLP rule's answer for the form          (defects.create)
 *          GET    /defects/:id                        → one + inspections, photos, timeline, live rule (defects.view)
 *          POST   /defects                            → report (DEF-000001)                         (defects.create)
 *          PATCH  /defects/:id                        → edit before sending                         (defects.edit)
 *          POST   /defects/:id/assess                 → eligible / not eligible (override + reason) (defects.approve)
 *          POST   /defects/:id/send                   → to the contractor, target date              (defects.edit)
 *          POST   /defects/:id/inspections            → joint inspection (NOT_LIABLE also needs defects.approve) (defects.edit)
 *          POST   /defects/:id/rectify                → the contractor fixed it                     (defects.edit)
 *          POST   /defects/:id/close                  → verified                                    (defects.approve)
 *          POST   /defects/:id/reopen                 → back to the contractor, new date            (defects.approve)
 *          POST   /defects/:id/cancel                 → before sending                              (defects.approve)
 *          POST   /defects/:id/convert {work order}   → work order (+ back-charge reason)           (defects.approve;
 *                                                       also work-orders.create, checked in the service)
 *          POST   /defects/:id/comments               → timeline comment                            (defects.view)
 *          POST   /defects/:id/photos                 → multipart "photos" + "kind" (+ "inspectionId") (defects.edit)
 *          DELETE /defects/:id/photos/:photoId        → remove a photo                              (defects.edit)
 *          GET    /defects/:id/photos/:photoId        → the image (also the request's photos)       (defects.view)
 *          DELETE /defects/:id                        → delete (REPORTED / CANCELLED, not from a request) (defects.delete)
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
    assessSchema,
    cancelSchema,
    convertDefectSchema,
    defectCommentSchema,
    defectFilterSchema,
    defectPhotoUploadSchema,
    defectSchema,
    eligibilityQuerySchema,
    inspectionSchema,
    MAX_DEFECT_PHOTO_BYTES,
    MAX_DEFECT_PHOTOS,
    optionalNoteSchema,
    reopenSchema,
    sendSchema,
    type AssessDto,
    type CancelDto,
    type ConvertDefectDto,
    type DefectCommentDto,
    type DefectDto,
    type DefectFilterDto,
    type DefectPhotoUploadDto,
    type EligibilityQueryDto,
    type InspectionDto,
    type OptionalNoteDto,
    type ReopenDto,
    type SendDto,
} from "./defect.schema.js";
import { DefectsService } from "./defects.service.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("defects")
export class DefectsController {
    constructor(private readonly defects: DefectsService) { }

    // ---------- Read ----------

    @RequirePermission("defects.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(defectFilterSchema)) filter: DefectFilterDto) {
        return this.defects.findAll(companyCode, user.sub, filter);
    }

    // Declared before ":id" so these names aren't read as ids
    @RequirePermission("defects.create")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.defects.formOptions(companyCode, user.sub);
    }

    @RequirePermission("defects.create")
    @Get("eligibility")
    eligibility(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(eligibilityQuerySchema)) q: EligibilityQueryDto) {
        return this.defects.eligibilityPreview(companyCode, user.sub, q);
    }

    @RequirePermission("defects.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.defects.findOne(companyCode, user.sub, id);
    }

    // ---------- Create / edit ----------

    @RequirePermission("defects.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(defectSchema)) dto: DefectDto) {
        return this.defects.create(companyCode, user.sub, dto);
    }

    @RequirePermission("defects.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(defectSchema)) dto: DefectDto) {
        return this.defects.update(companyCode, user.sub, id, dto);
    }

    // ---------- Flow ----------

    @RequirePermission("defects.approve")
    @HttpCode(200)
    @Post(":id/assess")
    assess(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(assessSchema)) dto: AssessDto) {
        return this.defects.assess(companyCode, user.sub, id, dto);
    }

    @RequirePermission("defects.edit")
    @HttpCode(200)
    @Post(":id/send")
    send(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(sendSchema)) dto: SendDto) {
        return this.defects.send(companyCode, user.sub, id, dto);
    }

    @RequirePermission("defects.edit")
    @Post(":id/inspections")
    addInspection(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(inspectionSchema)) dto: InspectionDto,
    ) {
        return this.defects.addInspection(companyCode, user.sub, id, dto);
    }

    @RequirePermission("defects.edit")
    @HttpCode(200)
    @Post(":id/rectify")
    rectify(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(optionalNoteSchema)) dto: OptionalNoteDto) {
        return this.defects.rectify(companyCode, user.sub, id, dto);
    }

    @RequirePermission("defects.approve")
    @HttpCode(200)
    @Post(":id/close")
    close(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(optionalNoteSchema)) dto: OptionalNoteDto) {
        return this.defects.close(companyCode, user.sub, id, dto);
    }

    @RequirePermission("defects.approve")
    @HttpCode(200)
    @Post(":id/reopen")
    reopen(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reopenSchema)) dto: ReopenDto) {
        return this.defects.reopen(companyCode, user.sub, id, dto);
    }

    @RequirePermission("defects.approve")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(cancelSchema)) dto: CancelDto) {
        return this.defects.cancel(companyCode, user.sub, id, dto);
    }

    // The body is a normal work order (all work-order rules and settings apply) + the back-charge reason
    @RequirePermission("defects.approve")
    @Post(":id/convert")
    convert(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(convertDefectSchema)) dto: ConvertDefectDto,
    ) {
        return this.defects.convert(companyCode, user.sub, id, dto);
    }

    @RequirePermission("defects.view")
    @Post(":id/comments")
    addComment(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(defectCommentSchema)) dto: DefectCommentDto,
    ) {
        return this.defects.addComment(companyCode, user.sub, id, dto);
    }

    // ---------- Photos ----------

    // Multipart: "photos" (files, kept in memory; > 5 MB → 413) + "kind" (+ "inspectionId")
    @RequirePermission("defects.edit")
    @Post(":id/photos")
    @UseInterceptors(FilesInterceptor("photos", MAX_DEFECT_PHOTOS, { limits: { fileSize: MAX_DEFECT_PHOTO_BYTES } }))
    addPhotos(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(defectPhotoUploadSchema)) dto: DefectPhotoUploadDto,
        @UploadedFiles() files: UploadedFile[],
    ) {
        return this.defects.addPhotos(companyCode, user.sub, id, dto.kind, dto.inspectionId, files);
    }

    @RequirePermission("defects.edit")
    @Delete(":id/photos/:photoId")
    removePhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return this.defects.removePhoto(companyCode, user.sub, id, photoId);
    }

    // The image itself (the front end proxies it, because the browser can't send the token)
    @RequirePermission("defects.view")
    @Get(":id/photos/:photoId")
    async readPhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return streamStoredFile(await this.defects.readPhoto(companyCode, user.sub, id, photoId));
    }

    // ---------- Delete ----------

    @RequirePermission("defects.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.defects.remove(companyCode, user.sub, id);
    }
}
