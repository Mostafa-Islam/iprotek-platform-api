/**
 * File: src/privileges/classes/classes.controller.ts
 * Purpose: Office routes of the classes (Step 44; residents: /my-privileges/classes).
 *          GET    /classes?status=&kind=&search= · GET /classes/:id → with its dates, seats and clash warnings   (classes.view)
 *          POST   /classes · PATCH /classes/:id · DELETE /classes/:id                                            (classes.create / edit / delete)
 *          POST   /classes/clashes (the form's body) → facility bookings in the same area at these times          (classes.create)
 *          GET    /classes/sessions/:id/attendees (view) · GET …/attendees/export (export)
 *          POST   /classes/sessions/:id/cancel {reason} · POST …/:id/bookings {residentId}                         (classes.edit)
 *          POST   /classes/bookings/:id/cancel · POST /classes/bookings/:id/attendance {attended: true | false | null}  (classes.edit)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, StreamableFile } from "@nestjs/common";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { attendanceSchema, cancelSessionSchema, classFilterSchema, classSchema, officeBookSchema, type ClassDto, type ClassFilterDto } from "../privilege.schema.js";
import { ClassesService } from "./classes.service.js";

@RequireModule("privileges")
@Controller("classes")
export class ClassesController {
    constructor(private readonly classes: ClassesService) { }

    @RequirePermission("classes.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(classFilterSchema)) filter: ClassFilterDto) {
        return this.classes.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("classes.view")
    @Get("sessions/:id/attendees")
    attendees(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.classes.attendees(companyCode, user.sub, id);
    }

    @RequirePermission("classes.export")
    @Get("sessions/:id/attendees/export")
    async export(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        const file = await this.classes.exportAttendees(companyCode, user.sub, id);
        return new StreamableFile(file.buffer, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("classes.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.classes.findOne(companyCode, user.sub, id);
    }

    @RequirePermission("classes.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(classSchema)) dto: ClassDto) {
        return this.classes.create(companyCode, user.sub, dto);
    }

    @RequirePermission("classes.create")
    @HttpCode(200)
    @Post("clashes")
    clashes(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(classSchema)) dto: ClassDto) {
        return this.classes.clashes(companyCode, user.sub, dto);
    }

    @RequirePermission("classes.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(classSchema)) dto: ClassDto) {
        return this.classes.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("classes.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.classes.remove(companyCode, user.sub, id);
    }

    @RequirePermission("classes.edit")
    @HttpCode(200)
    @Post("sessions/:id/cancel")
    cancelSession(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(cancelSessionSchema)) dto: { reason: string }) {
        return this.classes.cancelSession(companyCode, user.sub, id, dto.reason);
    }

    @RequirePermission("classes.edit")
    @Post("sessions/:id/bookings")
    bookFor(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(officeBookSchema)) dto: { residentId: string }) {
        return this.classes.bookFor(companyCode, user.sub, id, dto.residentId);
    }

    @RequirePermission("classes.edit")
    @HttpCode(200)
    @Post("bookings/:id/cancel")
    cancelFor(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.classes.cancelFor(companyCode, user.sub, id);
    }

    @RequirePermission("classes.edit")
    @HttpCode(200)
    @Post("bookings/:id/attendance")
    mark(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(attendanceSchema)) dto: { attended: boolean | null }) {
        return this.classes.mark(companyCode, user.sub, id, dto.attended);
    }
}
