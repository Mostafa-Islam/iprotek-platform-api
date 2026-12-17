/**
 * File: src/services/catalogue/catalogue.controller.ts
 * Purpose: Service catalogue routes for the office (Step 43, module "services").
 *          GET    /services?search=&category=&status=   → list                                  (services.view)
 *          GET    /services/form-options                → buildings                             (services.view)
 *          GET    /services/:id/slots?from=&days=       → free / full slots                     (services.view)
 *          GET    /services/:id/image                   → the image                             (services.view)
 *          POST   /services                             → add                                   (services.create)
 *          PATCH  /services/:id                         → edit                                  (services.edit)
 *          POST   /services/:id/image (multipart "file") · DELETE /services/:id/image           (services.edit)
 *          DELETE /services/:id                         → delete (no requests, 409)             (services.delete)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { MB, streamStoredFile, type UploadedFile as Upload } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";
import { CatalogueService } from "./catalogue.service.js";
import { serviceFilterSchema, serviceSchema, slotsSchema, type ServiceDto, type ServiceFilterDto, type SlotsDto } from "./service.schema.js";

@RequireModule("services")
@Controller("services")
export class CatalogueController {
    constructor(private readonly catalogue: CatalogueService) { }

    @RequirePermission("services.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(serviceFilterSchema)) filter: ServiceFilterDto) {
        return this.catalogue.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("services.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.catalogue.formOptions(companyCode, user.sub);
    }

    @RequirePermission("services.view")
    @Get(":id/slots")
    slots(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Query(new ZodValidationPipe(slotsSchema)) dto: SlotsDto) {
        return this.catalogue.slots(companyCode, user.sub, id, dto);
    }

    @RequirePermission("services.view")
    @Get(":id/image")
    async image(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return streamStoredFile(await this.catalogue.image(companyCode, user.sub, id));
    }

    @RequirePermission("services.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(serviceSchema)) dto: ServiceDto) {
        return this.catalogue.create(companyCode, user.sub, dto);
    }

    @RequirePermission("services.edit")
    @Patch(":id")
    update(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(serviceSchema)) dto: ServiceDto) {
        return this.catalogue.update(companyCode, user.sub, id, dto);
    }

    @RequirePermission("services.edit")
    @HttpCode(200)
    @Post(":id/image")
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 5 * MB } }))
    setImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @UploadedFile() file: Upload) {
        return this.catalogue.setImage(companyCode, user.sub, id, file);
    }

    @RequirePermission("services.edit")
    @Delete(":id/image")
    removeImage(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.catalogue.removeImage(companyCode, user.sub, id);
    }

    @RequirePermission("services.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.catalogue.remove(companyCode, user.sub, id);
    }
}
