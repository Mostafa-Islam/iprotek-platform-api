/**
 * File: src/maintenance/work-orders/work-orders.controller.ts
 * Purpose: Work-order routes (Maintenance module). The data scope (all / assigned / own) applies
 *          to every route — outside it → 404.
 *          GET    /work-orders?status=OPEN,IN_PROGRESS&priority=&categoryId=&buildingId=&unitId=&assigneeId=
 *                  &assetId=&overdue=true&source=ppm|manual&ppmPlanId=&search=
 *                                                          → list                      (work-orders.view)
 *          GET    /work-orders/form-options               → lists for the form        (work-orders.view)
 *          GET    /work-orders/:id                        → one + activity            (work-orders.view)
 *          POST   /work-orders                            → create                    (work-orders.create)
 *          PATCH  /work-orders/:id                        → edit details              (work-orders.edit)
 *          POST   /work-orders/:id/status                 → status change             (work-orders.edit;
 *                                                            CLOSED also needs work-orders.approve → service)
 *          POST   /work-orders/:id/comments               → comment                   (work-orders.view)
 *          PATCH  /work-orders/:id/tasks/:taskId          → tick / untick checklist   (work-orders.edit)
 *          GET    /work-orders/:id/parts-options          → parts in stock to issue   (work-orders.edit)
 *          POST   /work-orders/:id/parts                  → issue a part (ISSUE)      (work-orders.edit)
 *          POST   /work-orders/:id/parts/:lineId/return   → return a part (RETURN)    (work-orders.edit)
 *          POST   /work-orders/:id/photos                 → add photos (multipart "photos" + "kind") (work-orders.edit)
 *          DELETE /work-orders/:id/photos/:photoId        → remove a photo (uploader or work-orders.edit → service)
 *                                                                                      (work-orders.view)
 *          GET    /work-orders/:id/photos/:photoId        → the image (also the request's photos) (work-orders.view)
 *          DELETE /work-orders/:id                        → delete (OPEN / CANCELLED, no parts history) (work-orders.delete)
 *          (?vendorId= filters the list by vendor)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFiles, UseInterceptors } from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { issuePartSchema, returnPartSchema, type IssuePartDto, type ReturnPartDto } from "../parts/part.schema.js";
import {
    commentSchema,
    MAX_WORK_ORDER_PHOTO_BYTES,
    MAX_WORK_ORDER_PHOTOS,
    photoUploadSchema,
    statusChangeSchema,
    taskToggleSchema,
    workOrderFilterSchema,
    workOrderSchema,
    type CommentDto,
    type PhotoUploadDto,
    type StatusChangeDto,
    type TaskToggleDto,
    type WorkOrderDto,
    type WorkOrderFilterDto,
} from "./work-order.schema.js";
import { WorkOrderPhotosService } from "./work-order-photos.service.js";
import { WorkOrdersService } from "./work-orders.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("work-orders")
export class WorkOrdersController {
    constructor(
        private readonly workOrders: WorkOrdersService,
        private readonly photos: WorkOrderPhotosService,
    ) { }

    // Filters are checked (statuses, UUIDs, overdue=true|false) → 400 when wrong
    @RequirePermission("work-orders.view")
    @Get()
    findAll(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Query(new ZodValidationPipe(workOrderFilterSchema)) filter: WorkOrderFilterDto,
    ) {
        return this.workOrders.findAll(companyCode, user.sub, filter);
    }

    // Declared before ":id" so "form-options" isn't read as an id
    @RequirePermission("work-orders.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.workOrders.formOptions(companyCode, user.sub);
    }

    @RequirePermission("work-orders.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.workOrders.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("work-orders.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(workOrderSchema)) dto: WorkOrderDto) {
        return this.workOrders.create(companyCode, user.sub, dto);
    }

    @RequirePermission("work-orders.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(workOrderSchema)) dto: WorkOrderDto,
    ) {
        return this.workOrders.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.edit")
    @HttpCode(200)
    @Post(":id/status")
    changeStatus(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(statusChangeSchema)) dto: StatusChangeDto,
    ) {
        return this.workOrders.changeStatus(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.view")
    @Post(":id/comments")
    addComment(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(commentSchema)) dto: CommentDto,
    ) {
        return this.workOrders.addComment(companyCode, user.sub, id, dto);
    }

    // Checklist item (copied from a PPM plan); finished work orders → 409
    @RequirePermission("work-orders.edit")
    @Patch(":id/tasks/:taskId")
    setTask(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("taskId", ParseUUIDPipe) taskId: string,
        @Body(new ZodValidationPipe(taskToggleSchema)) dto: TaskToggleDto,
    ) {
        return this.workOrders.setTask(companyCode, user.sub, id, taskId, dto.done);
    }

    // ---------- Parts used (technicians: their own work orders, by the data scope) ----------

    @RequirePermission("work-orders.edit")
    @Get(":id/parts-options")
    partsOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.workOrders.partsOptions(companyCode, user.sub, id);
    }

    // Not enough stock → 409; finished work order → 409
    @RequirePermission("work-orders.edit")
    @Post(":id/parts")
    issuePart(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(issuePartSchema)) dto: IssuePartDto,
    ) {
        return this.workOrders.issuePart(companyCode, user.sub, id, dto);
    }

    @RequirePermission("work-orders.edit")
    @HttpCode(200)
    @Post(":id/parts/:lineId/return")
    returnPart(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("lineId", ParseUUIDPipe) lineId: string,
        @Body(new ZodValidationPipe(returnPartSchema)) dto: ReturnPartDto,
    ) {
        return this.workOrders.returnPart(companyCode, user.sub, id, lineId, dto);
    }

    // ---------- Photos (technicians: their own work orders, by the data scope) ----------

    // Multipart: "photos" (files, kept in memory; > 5 MB → 413) + "kind" (BEFORE / AFTER / OTHER)
    @RequirePermission("work-orders.edit")
    @Post(":id/photos")
    @UseInterceptors(FilesInterceptor("photos", MAX_WORK_ORDER_PHOTOS, { limits: { fileSize: MAX_WORK_ORDER_PHOTO_BYTES } }))
    addPhotos(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(photoUploadSchema)) dto: PhotoUploadDto,
        @UploadedFiles() files: UploadedFile[],
    ) {
        return this.photos.add(companyCode, user.sub, id, dto.kind, files);
    }

    // The uploader may remove their own photo; others need work-orders.edit (checked in the service)
    @RequirePermission("work-orders.view")
    @Delete(":id/photos/:photoId")
    removePhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return this.photos.remove(companyCode, user.sub, id, photoId);
    }

    // The image itself (the front end proxies it, because the browser can't send the token)
    @RequirePermission("work-orders.view")
    @Get(":id/photos/:photoId")
    async readPhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("photoId", ParseUUIDPipe) photoId: string,
    ) {
        return streamStoredFile(await this.photos.read(companyCode, user.sub, id, photoId));
    }

    @RequirePermission("work-orders.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.workOrders.remove(companyCode, user.sub, id);
    }
}
