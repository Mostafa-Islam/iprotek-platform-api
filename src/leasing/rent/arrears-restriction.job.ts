/**
 * File: src/leasing/rent/arrears-restriction.job.ts
 * Purpose: Runs ArrearsRestrictionService.runAll() on a timer inside the API (like the PPM scheduler): 20 seconds after
 *          start-up, then every hour — so a new day in any company time zone, or a changed setting, counts within the hour.
 *          Then the overdue rent notices (notices/rent-notices.service.ts, Step 41); one failing doesn't stop the other.
 *          RENT_ARREARS_JOB=off turns both off (the e2e tests do). Safe to run twice: nothing changes → nothing is written.
 */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { ArrearsRestrictionService } from "./arrears-restriction.service.js";
import { RentNoticesService } from "./notices/rent-notices.service.js";

const HOUR_MS = 3_600_000;

@Injectable()
export class ArrearsRestrictionJob implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger("RentArrears");
    private firstRun?: NodeJS.Timeout;
    private timer?: NodeJS.Timeout;
    private running = false; // a slow run is never started twice

    constructor(
        private readonly restrictions: ArrearsRestrictionService,
        private readonly notices: RentNoticesService,
    ) { }

    onApplicationBootstrap() {
        if (process.env.RENT_ARREARS_JOB === "off") {
            this.logger.log("Rent arrears job is off (RENT_ARREARS_JOB=off)");
            return;
        }
        this.firstRun = setTimeout(() => void this.tick(), 20_000);
        this.timer = setInterval(() => void this.tick(), HOUR_MS);
        this.logger.log("Rent arrears job runs every hour");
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
            const { blocked, cleared } = await this.restrictions.runAll();
            if (blocked || cleared) this.logger.log(`Facility bookings: ${blocked} unit(s) blocked for overdue rent, ${cleared} allowed again`);
        } catch (e) {
            this.logger.error(e instanceof Error ? e.message : String(e));
        }
        try {
            const queued = await this.notices.runAll();
            if (queued) this.logger.log(`${queued} overdue rent notice(s) queued`);
        } catch (e) {
            this.logger.error(e instanceof Error ? e.message : String(e));
        } finally {
            this.running = false;
        }
    }
}
