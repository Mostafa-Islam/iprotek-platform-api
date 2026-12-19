/**
 * File: src/maintenance/work-requests/request-notice.ts
 * Purpose: What the requester hears when their work request moves on (Step 44): approved, converted (planned), done, rejected — in both
 *          languages. Pure, unit-tested (request-notice.spec.ts). The dedupeKey ends with the state: each state is told once, and the
 *          WhatsApp module picks the approved template by it. Reopened and finished again = not told twice.
 */
import type { Notice } from "../../notifications/notification.service.js";

export type RequestStep = "approved" | "converted" | "done" | "rejected";
export type NoticeRequest = { id: string; companyId: string; requestNumber: string; title: string; requesterResidentId: string | null; requestedById: string | null };

const TEXT: Record<RequestStep, { en: string; ar: string; titleEn: string; titleAr: string }> = {
    approved: { titleEn: "Request approved", titleAr: "تمت الموافقة على الطلب", en: "{code} “{title}” was approved. We will plan the work.", ar: "تمت الموافقة على {code} «{title}». سنخطط للعمل." },
    converted: { titleEn: "Work is planned", titleAr: "تم التخطيط للعمل", en: "Our team will take care of {code} “{title}”.", ar: "سيتولى فريقنا {code} «{title}»." },
    done: { titleEn: "Work is done", titleAr: "اكتمل العمل", en: "The work for {code} “{title}” is done. Please tell us how it was.", ar: "اكتمل العمل على {code} «{title}». يسعدنا أن تخبرنا برأيك." },
    rejected: { titleEn: "Request not accepted", titleAr: "لم يُقبل الطلب", en: "{code} “{title}” was not accepted: {reason}", ar: "لم يُقبل {code} «{title}»: {reason}" },
};

// null = nobody to tell (the resident was deleted, or a person without a login and without a resident record)
export function requestNotice(r: NoticeRequest, step: RequestStep, reason = ""): Notice | null {
    const to = r.requesterResidentId ? { residentId: r.requesterResidentId } : r.requestedById ? { userId: r.requestedById } : null;
    if (!to) return null;
    // One pass: braces typed into a title stay as they are
    const values: Record<string, string> = { code: r.requestNumber, title: r.title, reason };
    const fill = (text: string) => text.replace(/\{(code|title|reason)\}/g, (_all, key: string) => values[key]);
    const t = TEXT[step];
    return { companyId: r.companyId, type: "request-status", to, text: { title: t.titleEn, body: fill(t.en), titleAr: t.titleAr, bodyAr: fill(t.ar) }, href: `/work-requests/${r.id}`, related: { type: "WorkRequest", id: r.id }, dedupeKey: `request:${r.id}:${step}` };
}
