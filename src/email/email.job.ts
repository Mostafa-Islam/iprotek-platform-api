/**
 * File: src/email/email.job.ts
 * Purpose: Runs EmailSenderService.run() on a timer inside the API (like the PPM scheduler): 10 seconds after start-up, then every
 *          minute. EMAIL_JOB=off turns it off (the e2e tests do). Safe to run twice: an email is claimed before it is sent.
 */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { EmailSenderService } from "./email-sender.service.js";

const MINUTE_MS = 60_000;

@Injectable()
export class EmailJob implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger("Email");
    private firstRun?: NodeJS.Timeout;
    private timer?: NodeJS.Timeout;
    private running = false; // a slow run is never started twice

    constructor(private readonly sender: EmailSenderService) { }

    onApplicationBootstrap() {
        if (process.env.EMAIL_JOB === "off") {
            this.logger.log("Email job is off (EMAIL_JOB=off)");
            return;
        }
        this.firstRun = setTimeout(() => void this.tick(), 10_000);
        this.timer = setInterval(() => void this.tick(), MINUTE_MS);
        this.logger.log("Email job runs every minute");
    }

    // Stop the timer on shutdown (and when a test closes the app)
    onModuleDestroy() {
        clearTimeout(this.firstRun);
        clearInterval(this.timer);
    }

    private async tick() {
        if (this.running) return;
        this.running = true;
        try {
            const { sent, failed, cancelled } = await this.sender.run();
            if (sent || failed || cancelled) this.logger.log(`${sent} sent, ${failed} failed, ${cancelled} cancelled`);
        } catch (e) {
            this.logger.error(e instanceof Error ? e.message : String(e));
        } finally {
            this.running = false;
        }
    }
}
