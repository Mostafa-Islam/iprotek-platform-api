/**
 * File: src/integrations/smtp/smtp.transport.ts
 * Purpose: Hands one email to the mail server (nodemailer SMTP, Step 41). The only file that knows nodemailer: another provider
 *          later = another transport with the same send(). Like every integration it never throws: { ok: false, error }.
 *          .env: EMAIL_ENABLED=on (anything else = off: nothing is queued or sent), SMTP_HOST, SMTP_PORT (587), SMTP_USER,
 *          SMTP_PASS, SMTP_FROM. Port 465 = TLS from the start; other ports switch to TLS when the server offers it, and MUST
 *          do so when there is a login (a password never travels in clear text).
 *          Development: Mailpit of docker-compose.yml (localhost:1025, no login; mails at http://localhost:8025).
 */
import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { createTransport } from "nodemailer";

export type OutgoingEmail = {
    messageId: string; // the same for every try, so the receiver can drop a double
    from: { name: string; address: string };
    replyTo?: string;
    to: string;
    cc: string[];
    subject: string;
    html: string;
    attachments: { filename: string; content: Buffer; contentType: string }[];
};

@Injectable()
export class SmtpTransport implements OnModuleDestroy {
    private readonly logger = new Logger("Smtp");
    private transporter?: ReturnType<typeof connect>;

    // Is sending switched on and configured?
    get enabled(): boolean {
        return process.env.EMAIL_ENABLED === "on" && !!process.env.SMTP_HOST && !!process.env.SMTP_FROM;
    }

    get from(): string {
        return process.env.SMTP_FROM ?? "";
    }

    async send(email: OutgoingEmail): Promise<{ ok: true } | { ok: false; error: string }> {
        if (!this.enabled) return { ok: false, error: "Email sending is switched off (EMAIL_ENABLED / SMTP_HOST / SMTP_FROM)" };
        try {
            this.transporter ??= connect();
            await this.transporter.sendMail(email);
            return { ok: true };
        } catch (e) {
            const error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
            this.logger.warn(`Email not sent: ${error}`);
            return { ok: false, error };
        }
    }

    onModuleDestroy() {
        this.transporter?.close();
    }
}

// The connection settings, read once from .env
function connect() {
    const port = Number(process.env.SMTP_PORT || 587);
    const user = process.env.SMTP_USER;
    return createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        requireTLS: !!user && port !== 465,
        auth: user ? { user, pass: process.env.SMTP_PASS ?? "" } : undefined,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 60_000,
    });
}
