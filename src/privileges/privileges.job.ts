/**
 * File: src/privileges/privileges.job.ts
 * Purpose: Brings the automatic cards of every company with this module up to date (Step 44): leases that started or ended, expired
 *          cards, imported residents. 2 minutes after start-up, then every 6 hours. PRIVILEGES_JOB=off turns it off (the e2e tests do).
 *          Safe to run twice: each resident is locked and compared with the rules; nothing to change → nothing is written.
 */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { CardsService } from "./cards/cards.service.js";

const EVERY_MS = 6 * 60 * 60 * 1000;

@Injectable()
export class PrivilegesJob implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger("Privileges");
    private firstRun?: NodeJS.Timeout;
    private timer?: NodeJS.Timeout;
    private running = false;

    constructor(
        private readonly prisma: PrismaService,
        private readonly subscriptions: SubscriptionsService,
        private readonly cards: CardsService,
    ) { }

    onApplicationBootstrap() {
        if (process.env.PRIVILEGES_JOB === "off") {
            this.logger.log("Privilege card job is off (PRIVILEGES_JOB=off)");
            return;
        }
        this.firstRun = setTimeout(() => void this.run(), 2 * 60_000);
        this.timer = setInterval(() => void this.run(), EVERY_MS);
    }

    onModuleDestroy() {
        clearTimeout(this.firstRun);
        clearInterval(this.timer);
    }

    async run() {
        if (this.running) return;
        this.running = true;
        try {
            for (const { code } of await this.prisma.company.findMany({ where: { status: "ACTIVE" }, select: { code: true } })) {
                try {
                    if (!(await this.subscriptions.hasModule(code, "privileges"))) continue;
                    const changed = await this.cards.syncCompany(code);
                    if (changed) this.logger.log(`${code}: ${changed} card(s) changed`);
                } catch (e) {
                    this.logger.error(`${code}: ${e instanceof Error ? e.message : String(e)}`);
                }
            }
        } finally {
            this.running = false;
        }
    }
}
