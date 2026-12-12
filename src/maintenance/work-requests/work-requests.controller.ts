/**
 * File: src/maintenance/work-requests/work-requests.controller.ts
 * Purpose: Work-request routes (Maintenance module). The data scope applies to every route
 *          (own = requests I sent) — outside it → 404.
 *          GET    /work-requests?status=SUBMITTED,APPROVED&buildingId=&categoryId=&priority=&search=
 *                                                    → list                              (work-requests.view)
 *          GET    /work-requests/form-options          → places + categories for the form  (work-requests.create)
 *          GET    /work-requests/:id                   → one + photos + work-order summary (work-requests.view)
 *          POST   /work-requests                       → send (SUBMITTED)                  (work-requests.create)
 *          PATCH  /work-requests/:id                   → edit own, SUBMITTED only          (work-requests.create)
 *          POST   /work-requests/:id/cancel            → withdraw own, SUBMITTED only      (work-requests.create)
 *          POST   /work-requests/:id/photos            → add photos (multipart "photos")   (work-requests.create)
 *          DELETE /work-requests/:id/photos/:photoId   → remove a photo                    (work-requests.create)
 *          GET    /work-requests/:id/photos/:photoId   → the image file                    (work-requests.view)
 *          POST   /work-requests/:id/approve           → approve                           (work-requests.approve)
 *          POST   /work-requests/:id/reject {reason}   → reject                            (work-requests.approve)
 *          POST   /work-requests/:id/convert {work order} → create + link the work order   (work-requests.approve;
 *                                                         also work-orders.create, checked in the service)
 *          POST   /work-requests/:id/convert-to-defect {defect} → create + link a DLP defect (Step 36)
 *                                                        (work-requests.approve; also defects.create, checked in the service)
 */
import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    ParseUUIDPipe,
    Patch,
    Post,
    Query,
    UploadedFiles,
    UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { workOrderSchema, type WorkOrderDto } from "../work-orders/work-order.schema.js";
import { defectFromRequestSchema, type DefectFromRequestDto } from "../defects/defect.schema.js";
import {
    MAX_PHOTO_BYTES,
    MAX_PHOTOS,
    rejectSchema,
    workRequestFilterSchema,
    workRequestSchema,
    type RejectDto,
    type WorkRequestDto,
    type WorkRequestFilterDto,
} from "./work-request.schema.js";
import { WorkRequestsService, type UploadedPhoto } from "./work-requests.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("work-requests")
export class WorkRequestsController {
    constructor(private readonly requests: WorkRequestsService) { }

    // ---------- Read ----------

    @RequirePermission("work-requests.view")
    @Get()
    findAll(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Query(new ZodValidationPipe(workRequestFilterSchema)) filter: WorkRequestFilterDto,
    ) {
        return this.requests.findAll(companyCode, user.sub, filter);
    }

    // Declared before ":id" so "form-options" isn't read as an id
    @RequirePermission("work-requests.create")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.requests.formOptions(companyCode, user.sub);
    }

    @RequirePermission("work-requests.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.requests.findOne(companyCode, user.sub, id);
    }

    // ---------- Requester ----------

    @RequirePermission("work-requests.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(workRequestSchema)) dto: WorkRequestDto) {
        return this.requests.create(companyCode, user.sub, dto);
    }

    @RequirePermission("work-requests.create")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(workRequestSchema)) dto: WorkRequestDto,
    ) {
        return this.requests.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-requests.create")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.requests.cancel(companyCode, user.sub, id);
    }

    // ---------- Photos ----------

    // Multipart field "photos"; multer keeps them in memory (max 5 files, 5 MB each → 413 above that)
    @RequirePermission("work-requests.create")
    @Post(":id/photos")
    @UseInterceptors(FilesInterceptor("photos", MAX_PHOTOS, { limits: { fileSize: MAX_PHOTO_BYTES } }))
    addPhotos(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @UploadedFiles() files: UploadedPhoto[],
    ) {
        return this.requests.addPhotos(companyCode, user.sub, id, files);
    }

    @RequirePermission("work-requests.create")
    @Delete(":id/photos/:photoId")
    removePhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return this.requests.removePhoto(companyCode, user.sub, id, photoId);
    }

    // The image itself (the front end proxies it, because the browser can't send the token)
    @RequirePermission("work-requests.view")
    @Get(":id/photos/:photoId")
    async readPhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return streamStoredFile(await this.requests.readPhoto(companyCode, user.sub, id, photoId));
    }

    // ---------- Reviewer ----------

    @RequirePermission("work-requests.approve")
    @HttpCode(200)
    @Post(":id/approve")
    approve(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.requests.approve(companyCode, user.sub, id);
    }

    @RequirePermission("work-requests.approve")
    @HttpCode(200)
    @Post(":id/reject")
    reject(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(rejectSchema)) dto: RejectDto,
    ) {
        return this.requests.reject(companyCode, user.sub, id, dto.reason);
    }

    // The body is a normal work order (all work-order rules and settings apply)
    @RequirePermission("work-requests.approve")
    @Post(":id/convert")
    convert(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(workOrderSchema)) dto: WorkOrderDto,
    ) {
        return this.requests.convert(companyCode, user.sub, id, dto);
    }

    // The body is the defect's "what and where" (reporter and reported date come from the request)
    @RequirePermission("work-requests.approve")
    @Post(":id/convert-to-defect")
    convertToDefect(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(defectFromRequestSchema)) dto: DefectFromRequestDto,
    ) {
        return this.requests.convertToDefect(companyCode, user.sub, id, dto);
    }
}
