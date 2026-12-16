/**
 * File: src/email/email-sender.service.spec.ts
 * Purpose: Unit tests of the outbox sender with a mocked database and mail server: sent; refused → tried again → given up with ONE
 *          audit row; not needed any more / module off → cancelled, nothing sent; taken by another run → not sent; a missing
 *          attachment is a failure; nothing happens while sending is switched off. Run: npm test
 */
import { NotFoundException } from "@nestjs/common";
import type { AuditService } from "../audit/audit.service.js";
import type { StorageService } from "../common/storage/storage.service.js";
import type { SmtpTransport } from "../integrations/smtp/smtp.transport.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import type { SettingsService } from "../settings/settings.service.js";
import type { SubscriptionsService } from "../subscriptions/subscriptions.service.js";
import { EmailRegistry } from "./email-registry.js";
import { EmailSenderService } from "./email-sender.service.js";

function setup(opts: { attempts?: number; error?: string; enabled?: boolean; hasModule?: boolean; reason?: string; claimed?: number; attachment?: boolean; fileMissing?: boolean } = {}) {
    const email = {
        id: "e1",
        companyId: "c1",
        buildingId: "b1",
        type: "rent-notice",
        to: "sara@mail.qa",
        cc: [],
        subject: "Your rent is overdue",
        html: "<p>Hi</p>",
        attachments: opts.attachment ? [{ storedName: "owner-reports/c1/x.pdf", fileName: "report.pdf", contentType: "application/pdf" }] : [],
        attempts: opts.attempts ?? 1, // after the claim
        lastError: null,
        relatedType: "RentNotice",
        relatedId: "n1",
        company: { code: "TNT-0001", name: "IMS Facilities" },
    };
    const update = vi.fn(async (_args: { data: Record<string, unknown> }) => email);
    const prisma = {
        emailMessage: { findMany: vi.fn(async () => [{ id: "e1", nextAttemptAt: new Date(0) }]), updateMany: vi.fn(async () => ({ count: opts.claimed ?? 1 })), findUniqueOrThrow: vi.fn(async () => email), update },
        $transaction: (work: (tx: unknown) => unknown) => work(prisma),
    };
    const audit = { log: vi.fn(async () => undefined) };
    const settings = { getSetting: async (_code: string, key: string) => (key === "email" ? { senderName: "IMS", replyTo: "office@ims.qa" } : { companyDisplayName: "" }) };
    const transport = { enabled: opts.enabled ?? true, from: "no-reply@iprotek.qa", send: vi.fn(async () => (opts.error ? { ok: false, error: opts.error } : { ok: true })) };
    const registry = new EmailRegistry();
    registry.register("RentNotice", async () => opts.reason ?? null);
    const storage = {
        read: async () => {
            if (opts.fileMissing) throw new NotFoundException();
            return Buffer.from("%PDF-");
        },
    };
    const sender = new EmailSenderService(
        prisma as unknown as PrismaService,
        audit as unknown as AuditService,
        settings as unknown as SettingsService,
        { hasModule: async () => opts.hasModule ?? true } as unknown as SubscriptionsService,
        storage as unknown as StorageService,
        transport as unknown as SmtpTransport,
        registry,
    );
    return { sender, transport, audit, update, prisma };
}

describe("EmailSenderService", () => {
    it("sends with the company's name on the platform's address, and its attachments", async () => {
        const s = setup({ attachment: true });
        expect(await s.sender.run()).toEqual({ sent: 1, failed: 0, cancelled: 0 });
        expect(s.transport.send).toHaveBeenCalledWith(
            expect.objectContaining({ messageId: "<e1@iprotek.qa>", from: { name: "IMS", address: "no-reply@iprotek.qa" }, replyTo: "office@ims.qa", to: "sara@mail.qa", attachments: [expect.objectContaining({ filename: "report.pdf" })] }),
        );
        expect(s.update.mock.calls[0][0].data).toMatchObject({ status: "SENT", nextAttemptAt: null, lastError: null });
        expect(s.audit.log).not.toHaveBeenCalled();
    });

    it("tries a refused email again later, then gives it up with one audit row (without the address)", async () => {
        const retry = setup({ error: "451 try later" });
        expect((await retry.sender.run()).failed).toBe(1);
        expect(retry.update.mock.calls[0][0].data).toMatchObject({ status: "FAILED", lastError: "451 try later", nextAttemptAt: expect.any(Date) });
        expect(retry.audit.log).not.toHaveBeenCalled();

        const last = setup({ error: "550 no such user sara@mail.qa", attempts: 4 });
        await last.sender.run();
        expect(last.update.mock.calls[0][0].data).toMatchObject({ status: "FAILED", nextAttemptAt: null });
        expect(last.audit.log).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(last.audit.log.mock.calls[0])).not.toContain("sara@mail.qa");
    });

    it("cancels what isn't needed any more, or whose module is off", async () => {
        for (const opts of [{ reason: "the rent was paid" }, { hasModule: false }]) {
            const s = setup(opts);
            expect(await s.sender.run()).toEqual({ sent: 0, failed: 0, cancelled: 1 });
            expect(s.transport.send).not.toHaveBeenCalled();
            expect(s.audit.log).toHaveBeenCalledTimes(1);
        }
    });

    it("leaves an email another run took, and does nothing while sending is off", async () => {
        const taken = setup({ claimed: 0 });
        expect(await taken.sender.run()).toEqual({ sent: 0, failed: 0, cancelled: 0 });
        expect(taken.transport.send).not.toHaveBeenCalled();
        const off = setup({ enabled: false });
        await off.sender.run();
        expect(off.prisma.emailMessage.findMany).not.toHaveBeenCalled();
    });

    it("a missing attachment is a failure, not an email without it", async () => {
        const s = setup({ attachment: true, fileMissing: true });
        expect((await s.sender.run()).failed).toBe(1);
        expect(s.transport.send).not.toHaveBeenCalled();
    });
});
