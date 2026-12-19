/**
 * File: src/resident-tools/resident-tools.module.ts
 * Purpose: Core module of ResidentToolRegistry (Step 44): imported by the modules that offer tools and by the chats that use them.
 */
import { Module } from "@nestjs/common";
import { ResidentToolRegistry } from "./resident-tools.js";

@Module({ providers: [ResidentToolRegistry], exports: [ResidentToolRegistry] })
export class ResidentToolsModule { }
