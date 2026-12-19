/**
 * File: src/whatsapp/whatsapp.job.ts
 * Purpose: Works through waiting WhatsApp messages inside the API (Step 44): every 3 seconds, incoming first, then outgoing ones that failed
 *          before. WHATSAPP_JOB=off turns it off (the e2e tests do). Safe to run twice: each message is claimed.
 */
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { WhatsAppInboundService } from "./whatsapp-inbound.service.js";
import { WhatsAppSenderService } from "./whatsapp-sender.service.js";

const EVERY_MS = 3_000;

@Injectable()
export class WhatsAppJob implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly logger = new Logger("WhatsApp");
    private timer?: NodeJS.Timeout;
    private running = false; // one run at a time keeps a contact's messages in order

    constructor(
        private readonly inbound: WhatsAppInboundService,
        private readonly sender: WhatsAppSenderService,
    ) { }

    onApplicationBootstrap() {
        if (process.env.WHATSAPP_JOB === "off") {
            this.logger.log("WhatsApp job is off (WHATSAPP_JOB=off)");
            return;
        }
        this.timer = setInterval(() => void this.tick(), EVERY_MS);
        this.logger.log("WhatsApp job runs every 3 seconds");
    }

    onModuleDestroy() {
        clearInterval(this.timer);
    }

    private async tick() {
        if (this.running) return;
        this.running = true;
        try {
            await this.inbound.processDue();
            await this.sender.sendDue();
        } catch (e) {
            this.logger.error(e instanceof Error ? e.message : String(e));
        } finally {
            this.running = false;
        }
    }
}
