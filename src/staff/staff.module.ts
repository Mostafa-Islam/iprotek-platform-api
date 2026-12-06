/**
 * File: src/staff/staff.module.ts
 * Purpose: Staff feature module (CORE). Other modules (Maintenance, TimeTec TA later)
 *          will use StaffService instead of keeping their own staff list.
 */
import { Module } from "@nestjs/common";
import { StaffController } from "./staff.controller.js";
import { StaffService } from "./staff.service.js";

@Module({
    controllers: [StaffController],
    providers: [StaffService],
    // Step 21: work orders will assign staff
    exports: [StaffService],
})
export class StaffModule { }
