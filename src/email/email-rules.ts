/**
 * File: src/email/email-rules.ts
 * Purpose: THE outbox rules (Step 41), pure and unit-tested (email-rules.spec.ts):
 *          - retryAt(): when a failed email is tried again — 5 minutes, 30 minutes, 2 hours after the failure; then never (null)
 *          - resendProblem(): an email that is finished (sent, given up, cancelled) can be sent again by hand — the module's
 *            "still needed?" check runs before (a notice for rent that is paid stays cancelled)
 *          - inSendingHours(): automatic emails to owners and tenants are made from 08:00 to 20:00, company time
 *          - bulkSlot(): when email number N of one big send may go out (25 a minute, Step 42)
 *          - senderAddress(): "<company sender name>" + the platform's own address (SMTP_FROM)
 */
export const EMAIL_STATUSES = ["QUEUED", "SENT", "FAILED", "CANCELLED"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

// Minutes to wait after the 1st, 2nd and 3rd failure (3 retries = 4 tries in all)
export const RETRY_MINUTES = [5, 30, 120] as const;
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

// While one run sends an email no other run may take it; a run that died is picked up again after this time
export const CLAIM_MINUTES = 15;

export const addMinutes = (at: Date, minutes: number) => new Date(at.getTime() + minutes * 60_000);

// attempts = tries so far, the failed one included
export function retryAt(attempts: number, now: Date): Date | null {
    const wait = RETRY_MINUTES[attempts - 1];
    return wait === undefined ? null : addMinutes(now, wait);
}

// null = can be sent again by hand
export function resendProblem(e: { nextAttemptAt: Date | null }): string | null {
    return e.nextAttemptAt ? "This email is still waiting to be sent — it is tried again by itself" : null;
}

// Hour of the day in a time zone (0–23)
export const hourIn = (timeZone: string, now: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));

export const inSendingHours = (timeZone: string, now: Date) => {
    const hour = hourIn(timeZone, now);
    return hour >= 8 && hour < 20;
};

// One send to many residents is spread out, so it never fills a whole run of the job (rent notices still go out in between)
// and stays under the usual limit of mail providers (about 30 a minute)
export const BULK_PER_MINUTE = 25;
export const bulkSlot = (now: Date, index: number) => addMinutes(now, Math.floor(index / BULK_PER_MINUTE));

// SMTP_FROM may be "no-reply@x.qa" or "iProtek <no-reply@x.qa>": the address stays ours, the name is the company's
export function senderAddress(smtpFrom: string, senderName: string): { name: string; address: string } {
    const match = /^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/.exec(smtpFrom);
    return { name: senderName || match?.[1].trim() || "", address: (match?.[2] ?? smtpFrom).trim() };
}
