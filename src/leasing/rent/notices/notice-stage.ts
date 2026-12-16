/**
 * File: src/leasing/rent/notices/notice-stage.ts
 * Purpose: THE rule of the overdue rent notices (Step 41, #16 / #24), pure and unit-tested (notice-stage.spec.ts).
 *          The rent becomes overdue the day after the grace days (arrears-rules.ts). From that day:
 *          OVERDUE on day 0, REMINDER_1 after reminder1Days (7), REMINDER_2 after reminder2Days (14).
 *          - only the NEWEST stage reached is sent; an older one that was missed is not sent afterwards
 *          - a stage reached more than MAX_LATE_DAYS ago is skipped → switching the notices on sends nothing about old debts
 *          - each stage once per installment, and never an earlier stage after a later one
 *          - paid, waived and cancelled installments get nothing
 */
import { addDaysIso, daysBetween } from "../../contracts/lease-rules.js";
import { arrearsInfo } from "../arrears-rules.js";

export const NOTICE_STAGES = ["OVERDUE", "REMINDER_1", "REMINDER_2"] as const;
export type NoticeStage = (typeof NOTICE_STAGES)[number];

export const MAX_LATE_DAYS = 7;

export type NoticeSetting = { graceDays: number; reminder1Days: number; reminder2Days: number };

// The first day the rent is overdue
export const overdueSince = (dueDate: string, graceDays: number) => addDaysIso(dueDate, graceDays + 1);

// The stage to send today, or null
export function stageToSend(i: { status: string; dueDate: string }, sent: readonly NoticeStage[], today: string, s: NoticeSetting): NoticeStage | null {
    if (!arrearsInfo(i, today, s.graceDays).overdue) return null;
    const days = daysBetween(overdueSince(i.dueDate, s.graceDays), today);
    const starts = [0, s.reminder1Days, s.reminder2Days];
    const reached = starts.filter((start) => days >= start).length - 1;
    if (days - starts[reached] > MAX_LATE_DAYS) return null;
    const newestSent = Math.max(-1, ...sent.map((stage) => NOTICE_STAGES.indexOf(stage)));
    return reached > newestSent ? NOTICE_STAGES[reached] : null;
}

// Due dates worth looking at today: overdue, and the last stage not too old (first and last day included)
export const candidateDueDates = (today: string, s: NoticeSetting) => ({ from: addDaysIso(today, -(s.graceDays + 1 + s.reminder2Days + MAX_LATE_DAYS)), to: addDaysIso(today, -(s.graceDays + 1)) });
