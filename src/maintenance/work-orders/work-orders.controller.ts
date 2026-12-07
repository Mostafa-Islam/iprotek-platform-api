/**
 * File: src/maintenance/work-orders/work-orders.controller.ts
 * Purpose: Work-order routes (Maintenance module). The data scope (all / assigned / own) applies
 *          to every route — outside it → 404.
 *          GET    /work-orders?status=OPEN,IN_PROGRESS&priority=&categoryId=&buildingId=&assigneeId=
 *                  &assetId=&overdue=true&search=          → list                      (work-orders.view)
 *          GET    /work-orders/form-options               → lists for the form        (work-orders.view)
 *          GET    /work-orders/:id                        → one + activity            (work-orders.view)
 *          POST   /work-orders                            → create                    (work-orders.create)
 *          PATCH  /work-orders/:id                        → edit details              (work-orders.edit)
 *          POST   /work-orders/:id/status                 → status change             (work-orders.edit;
 *                                                            CLOSED also needs work-orders.approve → service)
 *          POST   /work-orders/:id/comments               → comment                   (work-orders.view)
 *          DELETE /work-orders/:id                        → delete (OPEN / CANCELLED)  (work-orders.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import {
    commentSchema,
    statusChangeSchema,
    workOrderFilterSchema,
    workOrderSchema,
    type CommentDto,
    type StatusChangeDto,
    type WorkOrderDto,
    type WorkOrderFilterDto,
} from "./work-order.schema.js";
import { WorkOrdersService } from "./work-orders.service.js";

@Controller("work-orders")
export class WorkOrdersController {
    constructor(private readonly workOrders: WorkOrdersService) { }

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

    @RequirePermission("work-orders.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.workOrders.remove(companyCode, user.sub, id);
    }
}
