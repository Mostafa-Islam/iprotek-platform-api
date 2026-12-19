/**
 * File: src/notifications/notification-registry.ts
 * Purpose: What modules add to the notifications (CORE, Step 44; same idea as EmailRegistry — core never imports module code):
 *          - a channel: the whatsapp module sends the WHATSAPP deliveries
 *          - reminders: "look for something to remind residents of" (Communication: events that start soon). Called every 15 minutes for
 *            each active company that has the module; the source calls NotificationService with a dedupeKey, so running twice is safe
 */
import { Injectable } from "@nestjs/common";
import type { Notification } from "../generated/prisma/client.js";
import type { NotificationType } from "./notification-types.js";

// skipped = can't reach this person here (no phone, window closed without a template) → the sender tries email instead
export type ChannelResult = { status: "sent" } | { status: "skipped"; reason: string } | { status: "error"; error: string };

export interface WhatsAppChannel {
    // Switched on for this company and this type?
    ready(company: { id: string; code: string }, type: NotificationType): Promise<boolean>;
    send(notification: Notification, companyCode: string): Promise<ChannelResult>;
}

export interface ReminderSource {
    readonly module: string;
    remind(company: { id: string; code: string }, now: Date): Promise<void>;
}

@Injectable()
export class NotificationRegistry {
    whatsapp: WhatsAppChannel | null = null;
    readonly reminders: ReminderSource[] = [];

    registerWhatsApp(channel: WhatsAppChannel) {
        this.whatsapp = channel;
    }

    registerReminder(source: ReminderSource) {
        this.reminders.push(source);
    }
}
