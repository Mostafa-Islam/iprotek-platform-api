/**
 * File: src/maintenance/ppm/ppm-scheduler.service.ts
 * Purpose: Runs the PPM generator on a timer inside the API (no extra package):
 *          10 seconds after start-up, then every PPM_SCHEDULER_MINUTES minutes (default 60), for every ACTIVE company
 *          that has the "maintenance" module today (PpmGeneratorService.runAll).
 *          PPM_SCHEDULER=off turns it off (the e2e tests do). Running often or on several API instances is safe:
 *          the generator claims each plan with a conditional update and ppmKey is unique.
 *          Later (several servers / heavy load): move to a real job queue.
 */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { PpmGeneratorService } from "./ppm-generator.service.js";

@Injectable()
export class PpmSchedulerService implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger("PpmScheduler");
    private firstRun?: NodeJS.Timeout;
    private timer?: NodeJS.Timeout;
    private running = false; // a slow run is never started twice

    constructor(private readonly generator: PpmGeneratorService) { }

    // Start the timer when the app is ready
    onApplicationBootstrap() {
        if (process.env.PPM_SCHEDULER === "off") {
            this.logger.log("PPM scheduler is off (PPM_SCHEDULER=off)");
            return;
        }
        const minutes = Number(process.env.PPM_SCHEDULER_MINUTES) || 60;
        this.firstRun = setTimeout(() => void this.tick(), 10_000);
        this.timer = setInterval(() => void this.tick(), minutes * 60_000);
        this.logger.log(`PPM scheduler runs every ${minutes} minute(s)`);
    }

    // Stop the timer on shutdown (and when a test closes the app)
    onModuleDestroy() {
        clearTimeout(this.firstRun);
        clearInterval(this.timer);
    }

    // One run for every company; errors are logged, the timer keeps going
    private async tick() {
        if (this.running) return;
        this.running = true;
        try {
            const result = await this.generator.runAll();
            if (result.workOrders.length) this.logger.log(`Created ${result.workOrders.length} work order(s) from ${result.plans} plan(s)`);
        } catch (e) {
            this.logger.error(e instanceof Error ? e.message : String(e));
        } finally {
            this.running = false;
        }
    }
}
