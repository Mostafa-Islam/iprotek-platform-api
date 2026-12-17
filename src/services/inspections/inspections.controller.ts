/**
 * File: src/services/inspections/inspections.controller.ts
 * Purpose: Move-in / move-out form routes (Step 43, module "services"). Scope: assigned = my buildings, own = forms I made (404).
 *          Files are personal data: only these routes serve them, the proxy sends no-store; opening a PDF writes a DOWNLOAD row.
 *          GET    /inspections?status=&kind=&buildingId=&unitId=&search= · /form-options · /:id            (inspections.view)
 *          GET    /inspections/:id/photos/:photoId · /:id/signatures/:party · /:id/pdf                     (inspections.view)
 *          POST   /inspections {stayId, kind}                          → by hand, e.g. before the move-out (inspections.create)
 *          PATCH  /inspections/:id                                     → save the whole form               (inspections.edit)
 *          POST   /inspections/:id/photos (multipart "photos" + itemId | meterId) · DELETE …/:photoId      (inspections.edit)
 *          POST   /inspections/:id/signatures (multipart "file" PNG + party, name) · DELETE /:id/signatures (inspections.edit)
 *          POST   /inspections/:id/items/:itemId/deduction {amount, reason}                                (inspections.edit)
 *          POST   /inspections/:id/items/:itemId/work-order {title, …}  (+ work-orders.create)             (inspections.edit)
 *          POST   /inspections/:id/close-unsigned {reason} · /:id/cancel {reason}                          (inspections.approve)
 *          GET    /my-inspections · /my-inspections/:id/pdf            → a resident's own closed forms     (my-inspections.view)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UploadedFiles, UseInterceptors } from "@nestjs/common";
import { FileInterceptor, FilesInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as Upload } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import type { Party } from "./inspection-rules.js";
import {
    cancelInspectionSchema,
    closeUnsignedSchema,
    damageWorkOrderSchema,
    deductionSchema,
    inspectionFilterSchema,
    inspectionFormSchema,
    MAX_FORM_PHOTO_BYTES,
    MAX_FORM_PHOTOS_AT_ONCE,
    MAX_SIGNATURE_BYTES,
    newInspectionSchema,
    photoTargetSchema,
    signatureSchema,
    type CancelInspectionDto,
    type CloseUnsignedDto,
    type DamageWorkOrderDto,
    type DeductionDto,
    type InspectionFilterDto,
    type InspectionFormDto,
    type NewInspectionDto,
    type PhotoTargetDto,
    type SignatureDto,
} from "./inspection.schema.js";
import { InspectionsService } from "./inspections.service.js";

const PARTY = { STAFF: "STAFF", RESIDENT: "RESIDENT" } as const;

@RequireModule("services")
@Controller("inspections")
export class InspectionsController {
    constructor(private readonly inspections: InspectionsService) { }

    @RequirePermission("inspections.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(inspectionFilterSchema)) filter: InspectionFilterDto) {
        return this.inspections.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("inspections.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.inspections.formOptions(companyCode, user.sub);
    }

    @RequirePermission("inspections.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.inspections.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("inspections.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(newInspectionSchema)) dto: NewInspectionDto) {
        return this.inspections.create(companyCode, user.sub, dto);
    }

    @RequirePermission("inspections.edit")
    @Patch(":id")
    save(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(inspectionFormSchema)) dto: InspectionFormDto) {
        return this.inspections.save(companyCode, user.sub, id, dto);
    }

    // ---------- Photos ----------

    @RequirePermission("inspections.edit")
    @Post(":id/photos")
    @UseInterceptors(FilesInterceptor("photos", MAX_FORM_PHOTOS_AT_ONCE, { limits: { fileSize: MAX_FORM_PHOTO_BYTES } }))
    addPhotos(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(photoTargetSchema)) target: PhotoTargetDto,
        @UploadedFiles() files: Upload[],
    ) {
        return this.inspections.addPhotos(companyCode, user.sub, id, target, files);
    }

    @RequirePermission("inspections.edit")
    @Delete(":id/photos/:photoId")
    removePhoto(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("photoId", ParseUUIDPipe) photoId: string) {
        return this.inspections.removePhoto(companyCode, user.sub, id, photoId);
    }

    @RequirePermission("inspections.view")
    @Get(":id/photos/:photoId")
    async photo(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("photoId", ParseUUIDPipe) photoId: string) {
        return streamStoredFile(await this.inspections.readPhoto(companyCode, user.sub, id, photoId));
    }

    // ---------- Signatures and the PDF ----------

    @RequirePermission("inspections.edit")
    @HttpCode(200)
    @Post(":id/signatures")
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_SIGNATURE_BYTES } }))
    sign(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(signatureSchema)) dto: SignatureDto, @UploadedFile() file: Upload) {
        return this.inspections.sign(companyCode, user.sub, id, dto, file);
    }

    @RequirePermission("inspections.edit")
    @Delete(":id/signatures")
    clearSignatures(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.inspections.clearSignatures(companyCode, user.sub, id);
    }

    @RequirePermission("inspections.view")
    @Get(":id/signatures/:party")
    async signature(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("party", new ParseEnumPipe(PARTY)) party: Party) {
        return streamStoredFile(await this.inspections.readSignature(companyCode, user.sub, id, party));
    }

    @RequirePermission("inspections.view")
    @Get(":id/pdf")
    async pdf(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.inspections.readPdf(companyCode, user.sub, id));
    }

    @RequirePermission("inspections.approve")
    @HttpCode(200)
    @Post(":id/close-unsigned")
    closeUnsigned(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(closeUnsignedSchema)) dto: CloseUnsignedDto) {
        return this.inspections.closeUnsigned(companyCode, user.sub, id, dto);
    }

    @RequirePermission("inspections.approve")
    @HttpCode(200)
    @Post(":id/cancel")
    cancel(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(cancelInspectionSchema)) dto: CancelInspectionDto) {
        return this.inspections.cancel(companyCode, user.sub, id, dto);
    }

    // ---------- Damages ----------

    @RequirePermission("inspections.edit")
    @Post(":id/items/:itemId/deduction")
    deduction(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("itemId", ParseUUIDPipe) itemId: string, @Body(new ZodValidationPipe(deductionSchema)) dto: DeductionDto) {
        return this.inspections.proposeDeduction(companyCode, user.sub, id, itemId, dto);
    }

    @RequirePermission("inspections.edit")
    @Post(":id/items/:itemId/work-order")
    workOrder(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Param("itemId", ParseUUIDPipe) itemId: string, @Body(new ZodValidationPipe(damageWorkOrderSchema)) dto: DamageWorkOrderDto) {
        return this.inspections.createWorkOrder(companyCode, user.sub, id, itemId, dto);
    }
}

// ---------- Residents ----------

@RequireModule("services")
@Controller("my-inspections")
export class MyInspectionsController {
    constructor(private readonly inspections: InspectionsService) { }

    @RequirePermission("my-inspections.view")
    @Get()
    mine(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.inspections.mine(companyCode, user.sub);
    }

    @RequirePermission("my-inspections.view")
    @Get(":id/pdf")
    async pdf(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.inspections.readMyPdf(companyCode, user.sub, id));
    }
}
