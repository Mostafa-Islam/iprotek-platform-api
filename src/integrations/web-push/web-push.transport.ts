/**
 * File: src/integrations/web-push/web-push.transport.ts
 * Purpose: Sends one browser push message (Step 44, package web-push). Keys only in .env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
 *          VAPID_SUBJECT ("mailto:…" or the site's address). Missing keys = push is off, nothing is queued.
 *          Never throws: the push service's answer becomes "sent", "gone" (the device unsubscribed → delete it) or an error.
 *          The text is encrypted for the device; titles and bodies are never logged.
 */
import { Injectable, Logger } from "@nestjs/common";
import { sendNotification, WebPushError } from "web-push";

export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushMessage = { title: string; body: string; href: string | null; tag: string };
export type PushResult = { status: "sent" } | { status: "gone" } | { status: "error"; error: string };

const TTL_SECONDS = 24 * 60 * 60; // a phone that is off for a day doesn't get yesterday's message
const TIMEOUT_MS = 10_000;

@Injectable()
export class WebPushTransport {
    private readonly logger = new Logger("Push");
    readonly publicKey = process.env.VAPID_PUBLIC_KEY?.trim() || null;
    private readonly privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || null;
    private readonly subject = process.env.VAPID_SUBJECT?.trim() || null;

    get enabled(): boolean {
        return !!(this.publicKey && this.privateKey && this.subject);
    }

    async send(target: PushTarget, message: PushMessage): Promise<PushResult> {
        if (!this.enabled) return { status: "error", error: "Push is switched off on this server" };
        try {
            await sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, JSON.stringify(message), {
                vapidDetails: { subject: this.subject!, publicKey: this.publicKey!, privateKey: this.privateKey! },
                TTL: TTL_SECONDS,
                timeout: TIMEOUT_MS,
            });
            return { status: "sent" };
        } catch (e) {
            if (e instanceof WebPushError && (e.statusCode === 404 || e.statusCode === 410)) return { status: "gone" };
            const error = e instanceof WebPushError ? `The push service answered ${e.statusCode}` : e instanceof Error ? e.message : String(e);
            this.logger.warn(error);
            return { status: "error", error: error.slice(0, 300) };
        }
    }
}
