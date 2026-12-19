/**
 * File: src/notifications/notifications.module.ts
 * Purpose: Notifications (CORE, Step 44): bell, push, WhatsApp and email behind ONE service. Modules import it to call
 *          NotificationService and to register a channel or reminders (NotificationRegistry).
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { EmailModule } from "../email/email.module.js";
import { WebPushTransport } from "../integrations/web-push/web-push.transport.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { MyNotificationsService } from "./my-notifications.service.js";
import { NotificationJob } from "./notification.job.js";
import { NotificationRegistry } from "./notification-registry.js";
import { NotificationSenderService } from "./notification-sender.service.js";
import { NotificationService } from "./notification.service.js";
import { NotificationsController } from "./notifications.controller.js";

@Module({
    imports: [AuthModule, EmailModule, SettingsModule, SubscriptionsModule],
    controllers: [NotificationsController],
    providers: [WebPushTransport, NotificationRegistry, NotificationService, NotificationSenderService, MyNotificationsService, NotificationJob],
    exports: [NotificationService, NotificationRegistry],
})
export class NotificationsModule { }
