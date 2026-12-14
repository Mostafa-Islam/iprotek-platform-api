/**
 * File: src/leasing/leasing.module.ts
 * Purpose: Leasing & Contracts module (module key "leasing", Step 38 — requirements #9 leasing workflow, #14 owner and
 *          tenant contracts): leasable unit data, parties, enquiries + viewings, offers + approval, tenant leases and owner
 *          management agreements (sign, activate = Master Tenant + stay through the core residents, notice, terminate,
 *          expire, renew), contract documents; the dashboard widgets, the 3 reports and the unit / building history source
 *          (Step 38c).
 *          Imports only CORE modules — never another module (CLAUDE.md §3.1): Residents (the Master Tenant, stays, lease
 *          dates — ONE copy of the rules), Settings (time zone, the "leasing" key), Auth (data scope), Storage (documents),
 *          History (this module registers its source there).
 *          Every controller has @RequireModule("leasing"). Payments (rent schedule, cheques, deposits) = Step 39.
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { ResidentsModule } from "../residents/residents.module.js";
import { HistoryModule } from "../history/history.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { ContractsController } from "./contracts/contracts.controller.js";
import { ContractsService } from "./contracts/contracts.service.js";
import { HoldingsService } from "./contracts/holdings.service.js";
import { ContractDocumentsController } from "./documents/contract-documents.controller.js";
import { ContractDocumentsService } from "./documents/contract-documents.service.js";
import { LeasingDashboardController } from "./dashboard/leasing-dashboard.controller.js";
import { LeasingDashboardService } from "./dashboard/leasing-dashboard.service.js";
import { LeasingHistorySource } from "./history/leasing-history.source.js";
import { LeasingReportsController } from "./reports/leasing-reports.controller.js";
import { LeasingReportsService } from "./reports/leasing-reports.service.js";
import { EnquiriesController } from "./enquiries/enquiries.controller.js";
import { EnquiriesService } from "./enquiries/enquiries.service.js";
import { OffersController } from "./offers/offers.controller.js";
import { OffersService } from "./offers/offers.service.js";
import { PartiesController } from "./parties/parties.controller.js";
import { PartiesService } from "./parties/parties.service.js";
import { LeasableUnitsService } from "./units/leasable-units.service.js";
import { LeasingController } from "./units/leasing.controller.js";

@Module({
    imports: [ResidentsModule, SettingsModule, AuthModule, StorageModule, HistoryModule],
    controllers: [LeasingController, PartiesController, EnquiriesController, OffersController, ContractsController, ContractDocumentsController, LeasingDashboardController, LeasingReportsController],
    providers: [
        LeasableUnitsService,
        PartiesService,
        EnquiriesService,
        OffersService,
        HoldingsService, // THE overlap check (offers + contracts)
        ContractsService,
        ContractDocumentsService,
        LeasingDashboardService, // home dashboard widgets (Step 38c)
        LeasingReportsService, // occupancy, lease expiry, pipeline (Step 38c)
        LeasingHistorySource, // unit / building history (registers itself in the core HistoryRegistry)
    ],
})
export class LeasingModule { }
