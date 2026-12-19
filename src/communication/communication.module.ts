/**
 * File: src/communication/communication.module.ts
 * Purpose: Communication module (module key "communication", Step 42): announcements, newsletters / memos, events, and the
 *          residents' side (Welcome home, Messages, My events).
 *          Imports only CORE modules — never another module: Auth (data scope), Settings (time zone, switches, logo), Storage
 *          (images, attachments), Email (outbox), Subscriptions (the newsletter job). Every controller has
 *          @RequireModule("communication").
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { EmailModule } from "../email/email.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { AnnouncementsController } from "./announcements/announcements.controller.js";
import { AnnouncementsService } from "./announcements/announcements.service.js";
import { AudienceController } from "./audience/audience.controller.js";
import { AudienceService } from "./audience/audience.service.js";
import { CommunicationContext } from "./communication-context.js";
import { EventsController } from "./events/events.controller.js";
import { EventsService } from "./events/events.service.js";
import { MyCommunityController } from "./my-community/my-community.controller.js";
import { MyCommunityService } from "./my-community/my-community.service.js";
import { NewsletterSenderService } from "./newsletters/newsletter-sender.service.js";
import { NewsletterJob } from "./newsletters/newsletter.job.js";
import { NewslettersController } from "./newsletters/newsletters.controller.js";
import { NewslettersService } from "./newsletters/newsletters.service.js";

import { ResidentToolsModule } from "../resident-tools/resident-tools.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { CommunityToolsService } from "./links/community-tools.service.js";
import { CommunityNoticesService } from "./notices/community-notices.service.js";

@Module({
    imports: [AuthModule, SettingsModule, SubscriptionsModule, StorageModule, EmailModule, ResidentToolsModule, NotificationsModule],
    controllers: [AudienceController, AnnouncementsController, NewslettersController, EventsController, MyCommunityController],
    providers: [CommunicationContext, AudienceService, AnnouncementsService, NewslettersService, NewsletterSenderService, NewsletterJob, EventsService, MyCommunityService, CommunityToolsService, CommunityNoticesService],
})
export class CommunicationModule { }
