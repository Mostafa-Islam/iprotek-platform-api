/**
 * File: src/admins/admins.module.ts
 * Purpose: Admin management feature module.
 */
import { Module } from "@nestjs/common";
import { AdminsController } from "./admins.controller.js";
import { AdminsService } from "./admins.service.js";

@Module({
    controllers: [AdminsController],
    providers: [AdminsService],
})
export class AdminsModule { }