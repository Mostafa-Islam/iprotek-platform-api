/**
 * File: src/maintenance/categories/categories.controller.ts
 * Purpose: Category routes (Maintenance module) — asset, part, work order and PM categories.
 *          GET    /categories?type=ASSET  → list with usedBy (type optional)       (categories.view)
 *          POST   /categories             → create (type in the body)              (categories.create)
 *          PATCH  /categories/:id         → edit (type and code can't change)      (categories.edit)
 *          DELETE /categories/:id         → delete (not while in use)              (categories.delete)
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { RequirePermission } from "../../auth/require-permission.decorator.js";
import { CurrentCompany } from "../../common/current-company.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import {
    categoryFilterSchema,
    categorySchema,
    updateCategorySchema,
    type CategoryDto,
    type CategoryFilterDto,
    type UpdateCategoryDto,
} from "./category.schema.js";
import { CategoriesService } from "./categories.service.js";
import { RequireModule } from "../../subscriptions/require-module.decorator.js";

// Module "maintenance": 403 when the company's subscription doesn't include it
@RequireModule("maintenance")
@Controller("categories")
export class CategoriesController {
    constructor(private readonly categories: CategoriesService) { }

    // Unknown type → 400
    @RequirePermission("categories.view")
    @Get()
    findAll(@CurrentCompany() companyCode: string, @Query(new ZodValidationPipe(categoryFilterSchema)) filter: CategoryFilterDto) {
        return this.categories.findAll(companyCode, filter);
    }

    @RequirePermission("categories.create")
    @Post()
    create(@CurrentCompany() companyCode: string, @Body(new ZodValidationPipe(categorySchema)) dto: CategoryDto) {
        return this.categories.create(companyCode, dto);
    }

    @RequirePermission("categories.edit")
    @Patch(":id")
    update(
        @CurrentCompany() companyCode: string,
        @Param("id", ParseUUIDPipe) id: string,
        @Body(new ZodValidationPipe(updateCategorySchema)) dto: UpdateCategoryDto,
    ) {
        return this.categories.update(companyCode, id, dto);
    }

    @RequirePermission("categories.delete")
    @Delete(":id")
    remove(@CurrentCompany() companyCode: string, @Param("id", ParseUUIDPipe) id: string) {
        return this.categories.remove(companyCode, id);
    }
}
