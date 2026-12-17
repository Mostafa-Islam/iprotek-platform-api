/**
 * File: src/ratings/ratings.controller.ts
 * Purpose: Rating routes (CORE, Step 43). Scope: assigned = my buildings, own = jobs I did (outside → 404).
 *          GET  /ratings/mine                  → my jobs to rate + my ratings (residents)                   (ratings.create)
 *          POST /ratings {source, id, stars, comment} → rate my finished job, once, within 14 days          (ratings.create)
 *          GET  /ratings?view=low|low-open&source=&buildingId=&staffId=&vendorId=&search=                   (ratings.view)
 *          GET  /ratings/summary?by=staff|vendor → average per technician / vendor                          (ratings.view)
 *          POST /ratings/:id/handle {note}     → a low rating is handled                                    (ratings.edit)
 *          POST /ratings/:id/follow-up {title, description} → new work request (+ work-requests.create)      (ratings.edit)
 *          GET  /rating-reports/form-options · /rating-reports/ratings?from&to&…                             (reports.view + ratings.view)
 *          GET  /rating-reports/ratings/export → the same report as .xlsx; logs an EXPORT row                (reports.export + ratings.view)
 */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, StreamableFile } from "@nestjs/common";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { RequirePermission } from "../auth/require-permission.decorator.js";
import { CurrentCompany } from "../common/current-company.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import {
    followUpSchema,
    handleSchema,
    rateSchema,
    ratingFilterSchema,
    ratingReportSchema,
    ratingSummarySchema,
    type FollowUpDto,
    type HandleDto,
    type RateDto,
    type RatingFilterDto,
    type RatingReportDto,
    type RatingSummaryDto,
} from "./rating.schema.js";
import { RatingsReportService } from "./ratings-report.service.js";
import { RatingsService } from "./ratings.service.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@Controller("ratings")
export class RatingsController {
    constructor(private readonly ratings: RatingsService) { }

    // ---------- Residents ----------

    @RequirePermission("ratings.create")
    @Get("mine")
    mine(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.ratings.mine(companyCode, user.sub);
    }

    @RequirePermission("ratings.create")
    @Post()
    rate(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(rateSchema)) dto: RateDto) {
        return this.ratings.rate(companyCode, user.sub, dto);
    }

    // ---------- Office ----------

    @RequirePermission("ratings.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(ratingFilterSchema)) filter: RatingFilterDto) {
        return this.ratings.findAll(companyCode, user.sub, filter);
    }

    @RequirePermission("ratings.view")
    @Get("summary")
    summary(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(ratingSummarySchema)) dto: RatingSummaryDto) {
        return this.ratings.summary(companyCode, user.sub, dto);
    }

    @RequirePermission("ratings.edit")
    @HttpCode(200)
    @Post(":id/handle")
    handle(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(handleSchema)) dto: HandleDto) {
        return this.ratings.handle(companyCode, user.sub, id, dto);
    }

    @RequirePermission("ratings.edit")
    @Post(":id/follow-up")
    followUp(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(followUpSchema)) dto: FollowUpDto) {
        return this.ratings.followUp(companyCode, user.sub, id, dto);
    }
}

@Controller("rating-reports")
export class RatingReportsController {
    constructor(private readonly reports: RatingsReportService) { }

    @RequirePermission("reports.view")
    @Get("form-options")
    formOptions(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload) {
        return this.reports.formOptions(companyCode, user.sub);
    }

    @RequirePermission("reports.export")
    @Get("ratings/export")
    async export(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(ratingReportSchema)) filter: RatingReportDto) {
        const file = await this.reports.export(companyCode, user.sub, filter);
        return new StreamableFile(file.buffer, { type: XLSX_MIME, disposition: `attachment; filename="${file.fileName}"` });
    }

    @RequirePermission("reports.view")
    @Get("ratings")
    run(@CurrentCompany() companyCode: string, @CurrentUser() user: JwtPayload, @Query(new ZodValidationPipe(ratingReportSchema)) filter: RatingReportDto) {
        return this.reports.run(companyCode, user.sub, filter);
    }
}
