/**
 * File: src/leasing/monthly-reports/monthly-reports.job.ts
 * Purpose: Runs MonthlyReportsService.runAll() on a timer inside the API (like the PPM scheduler): 40 seconds after start-up, then
 *          every hour — the company's chosen day, its time zone and reports that were held are checked each time.
 *          OWNER_REPORT_JOB=off turns it off (the e2e tests do). Safe to run twice: one report per agreement and month.
 */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { MonthlyReportsService } from "./monthly-reports.service.js";

const HOUR_MS = 3_600_000;

@Injectable()
export class MonthlyReportsJob implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger("OwnerReports");
    private firstRun?: NodeJS.Timeout;
    private timer?: NodeJS.Timeout;
    private running = false; // a slow run is never started twice

    constructor(private readonly reports: MonthlyReportsService) { }

    onApplicationBootstrap() {
        if (process.env.OWNER_REPORT_JOB === "off") {
            this.logger.log("Owner report job is off (OWNER_REPORT_JOB=off)");
            return;
        }
        this.firstRun = setTimeout(() => void this.tick(), 40_000);
        this.timer = setInterval(() => void this.tick(), HOUR_MS);
        this.logger.log("Owner report job runs every hour");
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
            const queued = await this.reports.runAll();
            if (queued) this.logger.log(`${queued} monthly owner report(s) queued`);
        } catch (e) {
            this.logger.error(e instanceof Error ? e.message : String(e));
        } finally {
            this.running = false;
        }
    }
}
