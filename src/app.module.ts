/**
 * File: src/app.module.ts
 * Purpose: Root module: registers all feature modules of the API.
 */
import { LocationsModule } from "./locations/locations.module.js";
import { Module } from "@nestjs/common";
import { AppController } from "./app.controller.js";
import { AppService } from "./app.service.js";
import { PrismaModule } from "./prisma/prisma.module.js";
import { HealthController } from "./health/health.controller.js";
import { AuthModule } from "./auth/auth.module.js";
import { RolesModule } from "./roles/roles.module.js";
import { AdminsModule } from "./admins/admins.module.js";
import { ResidentsModule } from "./residents/residents.module.js";
import { StaffModule } from "./staff/staff.module.js";
import { SettingsModule } from "./settings/settings.module.js";
import { HistoryModule } from "./history/history.module.js";
import { MaintenanceModule } from "./maintenance/maintenance.module.js";
import { ImportModule } from "./import/import.module.js";
import { PlatformModule } from "./platform/platform.module.js";
import { SubscriptionsModule } from "./subscriptions/subscriptions.module.js";
import { AuditModule } from "./audit/audit.module.js";
import { DashboardModule } from "./dashboard/dashboard.module.js";
import { FacilitiesModule } from "./facilities/facilities.module.js";
import { EmailModule } from "./email/email.module.js";
import { LeasingModule } from "./leasing/leasing.module.js";
import { CommunicationModule } from "./communication/communication.module.js";
import { RatingsModule } from "./ratings/ratings.module.js";
import { ServicesModule } from "./services/services.module.js";
import { SecretsModule } from "./secrets/secrets.module.js";
import { NotificationsModule } from "./notifications/notifications.module.js";
import { PrivilegesModule } from "./privileges/privileges.module.js";
import { AssistantModule } from "./assistant/assistant.module.js";
import { WhatsAppModule } from "./whatsapp/whatsapp.module.js";
@Module({
  // Database client available everywhere.
  // Core: Audit (global: AuditService + request context), Locations, Roles, Admins, Residents, Staff, Settings,
  // Subscriptions, Import, Dashboard, Email (Step 41), Ratings (Step 43) · Super Admin portal: Platform
  // · Modules: Maintenance, Facility Booking (Step 37), Leasing & Contracts (Step 38), Communication (Step 42), Resident Services (Step 43)
  imports: [PrismaModule, AuditModule, AuthModule, LocationsModule, RolesModule, AdminsModule, ResidentsModule, StaffModule, SettingsModule, SubscriptionsModule, ImportModule, HistoryModule, DashboardModule, EmailModule, RatingsModule, SecretsModule, NotificationsModule, PlatformModule, MaintenanceModule, FacilitiesModule, LeasingModule, CommunicationModule, ServicesModule, PrivilegesModule, AssistantModule, WhatsAppModule],
  controllers: [AppController, HealthController],
  providers: [AppService],
})
export class AppModule { }