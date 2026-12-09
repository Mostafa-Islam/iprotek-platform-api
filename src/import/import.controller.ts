/**
 * File: src/import/import.controller.ts
 * Purpose: Bulk import routes (core). The permission is the ENTITY's create permission (units.create,
 *          residents.create, staff.create, assets.create, vendors.create, spare-parts.create): it depends on
 *          :entity, so ImportService checks it (403) instead of @RequirePermission. Login is still required.
 *          GET  /import/entities              → entities you can import + their columns
 *          GET  /import/jobs                  → last 20 imports (entities you can import)
 *          GET  /import/jobs/:id              → one import: rows + problems (while PREVIEW), result codes
 *          POST /import/jobs/:id/commit       → import it {mode: "all" | "valid-only"}       (entity .create)
 *          GET  /import/:entity/template      → the .xlsx template with your company's lists  (entity .create)
 *          POST /import/:entity/preview       → upload (multipart "file", .xlsx, 5 MB → 413) → checked rows,
 *                                               nothing saved                                  (entity .create)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { commitSchema, importEntitySchema, type CommitDto } from "./import.schema.js";
import { ImportService, type UploadedSheet } from "./import.service.js";
import type { ImportEntityKey } from "./import.types.js";
import { MAX_FILE_BYTES } from "./xlsx.js";

// .xlsx MIME type for the template download
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@Controller("import")
export class ImportController {
    constructor(private readonly imports: ImportService) { }

    @Get("entities")
    entities(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.imports.entities(companyCode, user.sub);
    }

    @Get("jobs")
    list(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.imports.list(companyCode, user.sub);
    }

    @Get("jobs/:id")
    findOne(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
        return this.imports.findOne(companyCode, user.sub, id);
    }

    @HttpCode(200)
    @Post("jobs/:id/commit")
    commit(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(commitSchema)) dto: CommitDto,
    ) {
        return this.imports.commit(companyCode, user.sub, id, dto.mode);
    }

    @Get(":entity/template")
    async template(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("entity", new ZodValidationPipe(importEntitySchema)) entity: ImportEntityKey,
    ) {
        const file = await this.imports.template(companyCode, user.sub, entity);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    // Nothing is saved but the import job (201): the rows wait there for 1 hour
    @Post(":entity/preview")
    @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }))
    preview(
        @CurrentCompany() companyCode: string,
        @CurrentUser() user: JwtPayload,
        @Param("entity", new ZodValidationPipe(importEntitySchema)) entity: ImportEntityKey,
        @UploadedFile() file: UploadedSheet | undefined,
    ) {
        return this.imports.preview(companyCode, user.sub, entity, file);
    }
}
