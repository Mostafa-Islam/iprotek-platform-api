/**
 * File: src/communication/newsletters/newsletter.job.ts
 * Purpose: Sends the scheduled newsletters: NewsletterSenderService.runDue() on a timer inside the API (like the email job), 15 seconds
 *          after start-up, then every minute. NEWSLETTER_JOB=off turns it off (the e2e tests do). Safe to run twice: the
 *          newsletter is locked while it is sent.
 */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { NewsletterSenderService } from "./newsletter-sender.service.js";

const MINUTE_MS = 60_000;

@Injectable()
export class NewsletterJob implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger("Newsletters");
    private firstRun?: NodeJS.Timeout;
    private timer?: NodeJS.Timeout;
    private running = false; // a slow run is never started twice

    constructor(private readonly sender: NewsletterSenderService) { }

    onApplicationBootstrap() {
        if (process.env.NEWSLETTER_JOB === "off") {
            this.logger.log("Newsletter job is off (NEWSLETTER_JOB=off)");
            return;
        }
        this.firstRun = setTimeout(() => void this.tick(), 15_000);
        this.timer = setInterval(() => void this.tick(), MINUTE_MS);
        this.logger.log("Newsletter job runs every minute");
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
            const sent = await this.sender.runDue();
            if (sent) this.logger.log(`${sent} scheduled newsletter(s) sent`);
        } catch (e) {
            this.logger.error(e instanceof Error ? e.message : String(e));
        } finally {
            this.running = false;
        }
    }
}
