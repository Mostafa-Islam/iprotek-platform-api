/**
 * File: src/whatsapp/whatsapp.module.ts
 * Purpose: WhatsApp (module key "whatsapp", Step 44, #28): residents and staff report problems on WhatsApp, the office's inbox, status
 *          messages to the requester. Imports only CORE: requests and the assistant are asked through ModuleLinks, it is the WHATSAPP channel
 *          of the core notifications. Every office controller has @RequireModule; the webhook checks the module itself.
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { FakeWhatsAppProvider, MetaCloudProvider } from "../integrations/whatsapp/meta-cloud.provider.js";
import { ModuleLinksModule } from "../module-links/module-links.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ResidentToolsModule } from "../resident-tools/resident-tools.module.js";
import { SecretsModule } from "../secrets/secrets.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { WhatsAppAccountsService } from "./whatsapp-accounts.service.js";
import { WhatsAppInboundService } from "./whatsapp-inbound.service.js";
import { WhatsAppInboxService } from "./whatsapp-inbox.service.js";
import { WhatsAppSenderService } from "./whatsapp-sender.service.js";
import { WhatsAppController, WhatsAppWebhookController } from "./whatsapp.controller.js";
import { WhatsAppJob } from "./whatsapp.job.js";

@Module({
    imports: [AuthModule, SettingsModule, SubscriptionsModule, StorageModule, SecretsModule, ModuleLinksModule, ResidentToolsModule, NotificationsModule],
    controllers: [WhatsAppWebhookController, WhatsAppController],
    providers: [WhatsAppAccountsService, WhatsAppInboundService, WhatsAppSenderService, WhatsAppInboxService, WhatsAppJob, MetaCloudProvider, FakeWhatsAppProvider],
})
export class WhatsAppModule { }
