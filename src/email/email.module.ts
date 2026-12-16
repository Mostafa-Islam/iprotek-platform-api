/**
 * File: src/email/email.module.ts
 * Purpose: Email (CORE, Step 41): the outbox, the job that sends it, the Email log routes. Modules import it to queue emails
 *          (EmailService.queue) and to say when one isn't needed any more (EmailRegistry).
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { SmtpTransport } from "../integrations/smtp/smtp.transport.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { EmailRegistry } from "./email-registry.js";
import { EmailSenderService } from "./email-sender.service.js";
import { EmailController } from "./email.controller.js";
import { EmailJob } from "./email.job.js";
import { EmailService } from "./email.service.js";

@Module({
    imports: [AuthModule, SettingsModule, SubscriptionsModule, StorageModule],
    controllers: [EmailController],
    providers: [SmtpTransport, EmailRegistry, EmailService, EmailSenderService, EmailJob],
    exports: [EmailService, EmailRegistry],
})
export class EmailModule { }
