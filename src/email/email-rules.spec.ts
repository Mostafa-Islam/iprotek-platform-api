/**
 * File: src/email/email-rules.spec.ts
 * Purpose: Unit tests of the outbox rules: retry times, resend, sending hours, sender address; and esc() of the templates.
 *          Run: npm test
 */
import { BULK_PER_MINUTE, bulkSlot, hourIn, inSendingHours, MAX_ATTEMPTS, resendProblem, retryAt, senderAddress } from "./email-rules.js";
import { newsletterEmail } from "./templates/newsletter.js";
import { rentNoticeEmail } from "./templates/rent-notice.js";

const NOW = new Date("2026-12-15T09:00:00.000Z"); // 12:00 in Doha

describe("retryAt", () => {
    it("waits 5 minutes, 30 minutes, 2 hours, then gives up", () => {
        const minutes = [1, 2, 3].map((n) => (retryAt(n, NOW)!.getTime() - NOW.getTime()) / 60_000);
        expect(minutes).toEqual([5, 30, 120]);
        expect(retryAt(MAX_ATTEMPTS, NOW)).toBeNull();
        expect(retryAt(MAX_ATTEMPTS + 1, NOW)).toBeNull();
    });
});

describe("resendProblem", () => {
    it("allows finished emails only", () => {
        expect(resendProblem({ nextAttemptAt: null })).toBeNull();
        expect(resendProblem({ nextAttemptAt: NOW })).toMatch(/still waiting/);
    });
});

describe("inSendingHours", () => {
    const at = (utc: string) => new Date(`2026-12-15T${utc}:00.000Z`);
    it("is 08:00–19:59 in the company time zone", () => {
        expect(inSendingHours("Asia/Qatar", at("04:59"))).toBe(false); // 07:59
        expect(inSendingHours("Asia/Qatar", at("05:00"))).toBe(true); // 08:00
        expect(inSendingHours("Asia/Qatar", at("16:59"))).toBe(true); // 19:59
        expect(inSendingHours("Asia/Qatar", at("17:00"))).toBe(false); // 20:00
        expect(hourIn("Asia/Qatar", at("21:30"))).toBe(0); // midnight is 0, not 24
    });
});

describe("bulkSlot", () => {
    it("spreads one big send, 25 emails a minute", () => {
        const now = new Date("2026-12-16T09:00:00Z");
        const minutes = (i: number) => (bulkSlot(now, i).getTime() - now.getTime()) / 60_000;
        expect([0, BULK_PER_MINUTE - 1, BULK_PER_MINUTE, 10 * BULK_PER_MINUTE].map(minutes)).toEqual([0, 0, 1, 10]);
    });
});

describe("newsletter template", () => {
    it("escapes the title and the name; only a test says so", () => {
        const email = newsletterEmail({ company: "IMS", phone: null, title: "<b>Pool</b>", residentName: "<script>", bodyHtml: "<p>ok</p>" });
        expect(email.subject).toBe("<b>Pool</b>"); // a subject is plain text
        expect(email.html).toContain("Dear &lt;script&gt;,");
        expect(email.html).toContain("&lt;b&gt;Pool&lt;/b&gt;");
        expect(newsletterEmail({ company: "IMS", phone: null, title: "Pool", residentName: "A", bodyHtml: "", test: true }).subject).toBe("[Test] Pool");
    });
});

describe("senderAddress", () => {
    it("keeps the platform address and uses the company's name", () => {
        expect(senderAddress("no-reply@iprotek.qa", "IMS")).toEqual({ name: "IMS", address: "no-reply@iprotek.qa" });
        expect(senderAddress("iProtek <no-reply@iprotek.qa>", "")).toEqual({ name: "iProtek", address: "no-reply@iprotek.qa" });
        expect(senderAddress('"iProtek" <no-reply@iprotek.qa>', "IMS")).toEqual({ name: "IMS", address: "no-reply@iprotek.qa" });
    });
});

describe("templates", () => {
    it("never let a typed name add HTML", () => {
        const { html } = rentNoticeEmail({
            company: "IMS",
            phone: null,
            tenantName: '<img src=x onerror="alert(1)">',
            stage: "OVERDUE",
            contractCode: "LSE-000001",
            unitNumber: "U-0301",
            buildingName: "Pearl <b>Tower</b>",
            period: "01 Dec 2026 – 31 Dec 2026",
            dueDate: "01 Dec 2026",
            balance: "QAR 9,000.00",
        });
        expect(html).not.toContain("<img");
        expect(html).not.toContain("<b>");
        expect(html).toContain("QAR 9,000.00");
    });
});
