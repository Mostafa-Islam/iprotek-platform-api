/**
 * File: src/maintenance/assets/assets.controller.ts
 * Purpose: Asset routes (Maintenance module).
 *          GET    /assets?buildingId=&levelId=&unitId=&categoryId=&status=&criticality=
 *                                → list (filters optional)                (assets.view)
 *          GET    /assets/by-code/:code → { id } for the QR scan link /a/<code>   (assets.view; 404 = unknown,
 *                                  another company's or outside the data scope — Step 30)
 *          GET    /assets/labels?codes=AST-00001,… → label rows (1–200, else 400) + skipped count (assets.view)
 *          GET    /assets/:id    → one asset                              (assets.view)
 *          GET    /assets/:id/costs → { costs } purchase + maintenance cost, or { costs: null } (assets.view; numbers only with
 *                                  work-orders.view and scope all / assigned)
 *          POST   /assets        → add (AST-00001 generated)              (assets.create)
 *          PATCH  /assets/:id    → edit (also status, location)           (assets.edit)
 *          DELETE /assets/:id    → delete (stored files removed after)    (assets.delete)
 *          Files (photos + PDF documents, Step 29) — company + data scope (asset building) on every route:
 *          GET    /assets/:id/files                  → list                        (assets.view)
 *          POST   /assets/:id/files                  → upload (multipart "files")  (assets.edit)
 *          POST   /assets/:id/files/:fileId/main     → make it the main photo      (assets.edit)
 *          DELETE /assets/:id/files/:fileId          → delete                      (assets.edit)
 *          GET    /assets/:id/files/:fileId          → the file itself             (assets.view)
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFiles, UseInterceptors } from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../../auth/auth.types.js";
import { CurrentUser } from "../../auth/current-user.decorator.js";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { streamStoredFile, type UploadedFile } from "../../common/storage/uploads.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import {
    assetFilterSchema,
    assetLabelsQuerySchema,
    assetSchema,
    MAX_ASSET_DOCUMENT_BYTES,
    MAX_ASSET_FILES,
    type AssetDto,
    type AssetFilterDto,
    type AssetLabelsQueryDto,
} from "./asset.schema.js";
import { AssetFilesService } from "./asset-files.service.js";
import { AssetsService } from "./assets.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("assets")
export class AssetsController {
    constructor(
        private readonly assets: AssetsService,
        private readonly files: AssetFilesService,
    ) { }

    // List; filters are checked (UUIDs, known status / criticality) → 400 when wrong
    @RequirePermission("assets.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(assetFilterSchema)) filter: AssetFilterDto) {
        return this.assets.findAll(companyCode, filter);
    }

    // ---------- QR labels (Step 30) — declared before ":id" ----------

    // Scan link: code → id (the code is checked by the service: anything odd → 404, never 400)
    @RequirePermission("assets.view")
    @Get("by-code/:code")
    findByCode(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("code") code: string) {
        return this.assets.findByCode(companyCode, user.sub, code);
    }

    // Label rows for the print page (no cost on labels)
    @RequirePermission("assets.view")
    @Get("labels")
    labels(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(assetLabelsQuerySchema)) query: AssetLabelsQueryDto) {
        return this.assets.labels(companyCode, user.sub, query.codes);
    }

    @RequirePermission("assets.view")
    @Get(":id/costs")
    costs(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.assets.costs(companyCode, user.sub, id);
    }

    @RequirePermission("assets.view")
    @Get(":id")
    findOne(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.assets.findOne(companyCode, id);
    }

    @RequirePermission("assets.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(assetSchema)) dto: AssetDto) {
        return this.assets.create(companyCode, dto);
    }

    @RequirePermission("assets.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(assetSchema)) dto: AssetDto,
    ) {
        return this.assets.update(companyCode, id, dto);
    }

    @RequirePermission("assets.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.assets.remove(companyCode, id);
    }

    // ---------- Files: photos + PDF documents ----------

    @RequirePermission("assets.view")
    @Get(":id/files")
    listFiles(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.files.list(companyCode, user.sub, id);
    }

    // Multipart "files" (kept in memory). The interceptor stops anything over 10 MB (413); the service
    // checks the real type and the per-kind size (photos 5 MB)
    @RequirePermission("assets.edit")
    @Post(":id/files")
    @UseInterceptors(FilesInterceptor("files", MAX_ASSET_FILES, { limits: { fileSize: MAX_ASSET_DOCUMENT_BYTES } }))
    addFiles(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @UploadedFiles() files: UploadedFile[],
    ) {
        return this.files.add(companyCode, user.sub, id, files);
    }

    @RequirePermission("assets.edit")
    @HttpCode(200)
    @Post(":id/files/:fileId/main")
    setMainPhoto(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("fileId", ParseUUIDPipe) fileId: string,
    ) {
        return this.files.setMain(companyCode, user.sub, id, fileId);
    }

    @RequirePermission("assets.edit")
    @Delete(":id/files/:fileId")
    removeFile(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("fileId", ParseUUIDPipe) fileId: string,
    ) {
        return this.files.remove(companyCode, user.sub, id, fileId);
    }

    // The file itself (the front end proxies it, because the browser can't send the token)
    @RequirePermission("assets.view")
    @Get(":id/files/:fileId")
    async readFile(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Param("fileId", ParseUUIDPipe) fileId: string,
    ) {
        return streamStoredFile(await this.files.read(companyCode, user.sub, id, fileId));
    }
}
