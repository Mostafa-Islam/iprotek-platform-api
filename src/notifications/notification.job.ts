/**
 * File: src/notifications/notification.job.ts
 * Purpose: Timer of the notifications inside the API (Step 44, like the email job): deliveries every 15 seconds, reminders every 15
 *          minutes. NOTIFICATION_JOB=off turns it off (the e2e tests do). Safe to run twice: a delivery is claimed, reminders have a dedupeKey.
 */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { NotificationSenderService } from "./notification-sender.service.js";

const SEND_MS = 15_000;
const REMIND_EVERY = 60; // runs of SEND_MS = 15 minutes

@Injectable()
export class NotificationJob implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger("Notifications");
    private timer?: NodeJS.Timeout;
    private running = false; // a slow run is never started twice
    private runs = 0;

    constructor(private readonly sender: NotificationSenderService) { }

    onApplicationBootstrap() {
        if (process.env.NOTIFICATION_JOB === "off") {
            this.logger.log("Notification job is off (NOTIFICATION_JOB=off)");
            return;
        }
        this.timer = setInterval(() => void this.tick(), SEND_MS);
        this.logger.log("Notification job runs every 15 seconds");
    }

    onModuleDestroy() {
        clearInterval(this.timer);
    }

    private async tick() {
        if (this.running) return;
        this.running = true;
        try {
            if (this.runs++ % REMIND_EVERY === 0) await this.sender.remind();
            await this.sender.run();
        } catch (e) {
            this.logger.error(e instanceof Error ? e.message : String(e));
        } finally {
            this.running = false;
        }
    }
}
