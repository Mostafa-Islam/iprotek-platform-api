/**
 * File: src/common/storage/storage.module.ts
 * Purpose: Makes StorageService available to the modules that keep files (work-request photos now;
 *          asset photos and documents later).
 */
import { Module } from "@nestjs/common";
import { StorageService } from "./storage.service.js";

@Module({
    providers: [StorageService],
    exports: [StorageService],
})
export class StorageModule { }
