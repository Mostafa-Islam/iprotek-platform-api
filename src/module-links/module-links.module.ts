/**
 * File: src/module-links/module-links.module.ts
 * Purpose: Core module of ModuleLinks (Step 43): imported by the modules that offer something and by those that ask.
 */
import { Module } from "@nestjs/common";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { ModuleLinks } from "./module-links.js";

@Module({ imports: [SubscriptionsModule], providers: [ModuleLinks], exports: [ModuleLinks] })
export class ModuleLinksModule { }
