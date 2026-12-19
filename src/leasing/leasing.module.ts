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
 *          Step 39 (requirements #12 cheques, #10 deposits): rent schedule + payments + receipts (rent/), post-dated cheques
 *          (cheques/), booking and security deposits (deposits/), their dashboard sections and reports (permissions rent.*).
 *          RentLedgerService is the only place that changes rent money.
 *          Step 40 (#11, #15, #13): the facility block for overdue rent (rent/arrears-restriction.*, through the CORE unit
 *          restrictions of LocationsModule), owner invoices / statements / remittances (owner-billing/), agents' commissions
 *          (commissions/) and their dashboard sections and reports (permissions owner-billing.*).
 *          Step 41 (#18, #16): the monthly owner report as a PDF by email (monthly-reports/) and the overdue rent notices
 *          (rent/notices/), both through the CORE EmailModule.
 *          Every controller has @RequireModule("leasing").
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { EmailModule } from "../email/email.module.js";
import { LocationsModule } from "../locations/locations.module.js";
import { ModuleLinksModule } from "../module-links/module-links.module.js";
import { LeaseToolsService } from "./links/lease-tools.service.js";
import { LeasingLinksService } from "./links/leasing-links.service.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ResidentToolsModule } from "../resident-tools/resident-tools.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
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
import { RentDashboardService } from "./dashboard/rent-dashboard.service.js";
import { ChequesController } from "./cheques/cheques.controller.js";
import { ChequesService } from "./cheques/cheques.service.js";
import { DepositsController } from "./deposits/deposits.controller.js";
import { DepositsService } from "./deposits/deposits.service.js";
import { DepositClaimsService } from "./deposits/deposit-claims.service.js";
import { CommissionsController } from "./commissions/commissions.controller.js";
import { CommissionsService } from "./commissions/commissions.service.js";
import { OwnerBillingDashboardService } from "./dashboard/owner-billing-dashboard.service.js";
import { OwnerFiguresService } from "./owner-billing/owner-figures.service.js";
import { OwnerInvoicesController } from "./owner-billing/owner-invoices.controller.js";
import { OwnerInvoicesService } from "./owner-billing/owner-invoices.service.js";
import { OwnerStatementsController } from "./owner-billing/owner-statements.controller.js";
import { OwnerStatementsService } from "./owner-billing/owner-statements.service.js";
import { OwnerReportsController } from "./owner-billing/reports/owner-reports.controller.js";
import { OwnerReportsService } from "./owner-billing/reports/owner-reports.service.js";
import { MonthlyReportsController } from "./monthly-reports/monthly-reports.controller.js";
import { MonthlyReportsJob } from "./monthly-reports/monthly-reports.job.js";
import { MonthlyReportsService } from "./monthly-reports/monthly-reports.service.js";
import { RentNoticesService } from "./rent/notices/rent-notices.service.js";
import { ArrearsRestrictionJob } from "./rent/arrears-restriction.job.js";
import { ArrearsRestrictionService } from "./rent/arrears-restriction.service.js";
import { RentLedgerService } from "./rent/rent-ledger.service.js";
import { RentController } from "./rent/rent.controller.js";
import { RentService } from "./rent/rent.service.js";
import { RentReportsController } from "./rent/reports/rent-reports.controller.js";
import { RentReportsService } from "./rent/reports/rent-reports.service.js";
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
    imports: [LocationsModule, SubscriptionsModule, ResidentsModule, SettingsModule, AuthModule, StorageModule, HistoryModule, EmailModule, ModuleLinksModule, ResidentToolsModule, NotificationsModule],
    controllers: [
        LeasingController,
        PartiesController,
        EnquiriesController,
        OffersController,
        ContractsController,
        ContractDocumentsController,
        RentController, // Step 39
        ChequesController,
        DepositsController,
        LeasingDashboardController,
        LeasingReportsController,
        RentReportsController,
        OwnerInvoicesController, // Step 40
        OwnerStatementsController,
        CommissionsController,
        OwnerReportsController,
        MonthlyReportsController, // Step 41
    ],
    providers: [
        DepositClaimsService, // Step 43: deductions proposed by other modules
        LeaseToolsService, // what residents' chats may ask (Step 44)
        LeasingLinksService, // registers itself in ModuleLinks (deductions, yearly rent)
        LeasableUnitsService,
        PartiesService,
        EnquiriesService,
        OffersService,
        HoldingsService, // THE overlap check (offers + contracts)
        ContractsService,
        ContractDocumentsService,
        RentLedgerService, // THE rent money writes (Step 39)
        RentService,
        ChequesService,
        DepositsService,
        RentDashboardService,
        RentReportsService,
        ArrearsRestrictionService, // facility block for overdue rent (Step 40)
        ArrearsRestrictionJob, // … every hour
        OwnerFiguresService, // what an owner invoice is made of
        OwnerInvoicesService,
        OwnerStatementsService, // statements + remittances
        CommissionsService,
        OwnerBillingDashboardService,
        OwnerReportsService,
        RentNoticesService, // overdue notices to the tenants (Step 41; run by ArrearsRestrictionJob)
        MonthlyReportsService, // monthly owner report: PDF + email (Step 41)
        MonthlyReportsJob, // … every hour, from the chosen day on
        LeasingDashboardService, // home dashboard widgets (Step 38c)
        LeasingReportsService, // occupancy, lease expiry, pipeline (Step 38c)
        LeasingHistorySource, // unit / building history (registers itself in the core HistoryRegistry)
    ],
})
export class LeasingModule { }
