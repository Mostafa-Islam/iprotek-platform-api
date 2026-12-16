/**
 * File: src/settings/company-logo.controller.ts
 * Purpose: Routes of the company logo (core, Step 41; Settings → General). Not under /settings: that is one route per key.
 *          GET    /company-logo   → the image, 404 without one                       (settings.view)
 *          POST   /company-logo   → multipart "file": PNG / JPG, at most 1 MB         (settings.edit)
 *          DELETE /company-logo   → remove it                                         (settings.edit)
 */
import { Controller, Delete, Get, HttpCode, Post, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as StoredUpload } from "../common/storage/uploads.js";
import { CompanyLogoService, MAX_LOGO_BYTES } from "./company-logo.service.js";

@Controller("company-logo")
export class CompanyLogoController {
    constructor(private readonly logos: CompanyLogoService) { }

    @RequirePermission("settings.view")
    @Get()
    async read(@CurrentCompany() companyCode: string) {
        return streamStoredFile(await this.logos.read(companyCode));
    }

    // The interceptor stops anything over 1 MB (413); the service checks the bytes
    @RequirePermission("settings.edit")
    @HttpCode(200)
    @Post()
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_LOGO_BYTES } }))
    save(@CurrentCompany() companyCode: string, @UploadedFile() file: StoredUpload | undefined) {
        return this.logos.save(companyCode, file);
    }

    @RequirePermission("settings.edit")
    @Delete()
    remove(@CurrentCompany() companyCode: string) {
        return this.logos.remove(companyCode);
    }
}
