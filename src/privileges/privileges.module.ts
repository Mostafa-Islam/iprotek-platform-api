/**
 * File: src/privileges/privileges.module.ts
 * Purpose: Privileges & Classes (module key "privileges", Step 44, #26): card tiers, residents' cards, partners and offers, the partner's
 *          page without a login, classes with a waitlist, reports. Imports only CORE modules: Leasing and Facility Booking are asked
 *          through ModuleLinks, moves come through StayEventRegistry. Every controller has @RequireModule (the partner page checks it itself).
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { ModuleLinksModule } from "../module-links/module-links.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ResidentsModule } from "../residents/residents.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { CardsService } from "./cards/cards.service.js";
import { ClassesController } from "./classes/classes.controller.js";
import { ClassesService } from "./classes/classes.service.js";
import { ClassToolsService } from "./classes/class-tools.service.js";
import { ResidentToolsModule } from "../resident-tools/resident-tools.module.js";
import { MyPrivilegesService } from "./my-privileges/my-privileges.service.js";
import { PartnersService } from "./partners/partners.service.js";
import { RedeemController } from "./partners/redeem.controller.js";
import { RedeemService } from "./partners/redeem.service.js";
import { MyPrivilegesController, PrivilegeCardsController, PrivilegeOffersController, PrivilegePartnersController, PrivilegeReportsController, PrivilegeTiersController } from "./privileges.controller.js";
import { PrivilegesJob } from "./privileges.job.js";
import { PrivilegeReportsService } from "./reports/privilege-reports.service.js";
import { TiersService } from "./tiers/tiers.service.js";

@Module({
    imports: [AuthModule, ResidentsModule, SettingsModule, SubscriptionsModule, StorageModule, ModuleLinksModule, NotificationsModule, ResidentToolsModule],
    controllers: [PrivilegeTiersController, PrivilegeCardsController, PrivilegePartnersController, PrivilegeOffersController, MyPrivilegesController, PrivilegeReportsController, ClassesController, RedeemController],
    providers: [CardsService, TiersService, PartnersService, RedeemService, ClassesService, ClassToolsService, MyPrivilegesService, PrivilegeReportsService, PrivilegesJob],
})
export class PrivilegesModule { }
