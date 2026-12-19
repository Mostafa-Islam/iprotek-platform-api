/**
 * File: src/settings/resident-app.controller.ts
 * Purpose: Look of the installable resident app (CORE, Step 44).
 *          Office: GET /resident-app (settings.view) · PUT /resident-app {color | null} · POST /resident-app/icon (multipart "file") ·
 *            DELETE /resident-app/icon (settings.edit)
 *          Public, by the company's random app key: GET /app-brand/:key → { name, color, iconSize } · GET /app-brand/:key/icon
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { z } from "zod";
import { Public } from "../auth/public.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile as Upload } from "../common/storage/uploads.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { MAX_ICON_BYTES, ResidentAppService } from "./resident-app.service.js";

const colorSchema = z.object({ color: z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Choose a colour").nullable() });

@Controller("resident-app")
export class ResidentAppController {
    constructor(private readonly app: ResidentAppService) { }

    @RequirePermission("settings.view")
    @Get()
    read(@CurrentCompany() companyCode: string) {
        return this.app.read(companyCode);
    }

    @RequirePermission("settings.edit")
    @Put()
    saveColor(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(colorSchema)) dto: { color: string | null }) {
        return this.app.saveColor(companyCode, dto.color);
    }

    @RequirePermission("settings.edit")
    @HttpCode(200)
    @Post("icon")
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_ICON_BYTES } }))
    saveIcon(@CurrentCompany() companyCode: string, @UploadedFile() file: Upload | undefined) {
        return this.app.saveIcon(companyCode, file);
    }

    @RequirePermission("settings.edit")
    @Delete("icon")
    removeIcon(@CurrentCompany() companyCode: string) {
        return this.app.removeIcon(companyCode);
    }
}

@Public()
@Controller("app-brand")
export class AppBrandController {
    constructor(private readonly app: ResidentAppService) { }

    @Get(":key")
    brand(@Param("key") key: string) {
        return this.app.brand(key);
    }

    @Get(":key/icon")
    async icon(@Param("key") key: string) {
        return streamStoredFile(await this.app.icon(key));
    }
}
