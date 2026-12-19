/**
 * File: src/assistant/chat/action-rules.ts
 * Purpose: May this resident confirm this prepared action now? (Step 44), pure and unit-tested (action-rules.spec.ts). An action belongs to
 *          ONE resident and ONE conversation and can be confirmed for 15 minutes, once.
 */
export const ACTION_MINUTES = 15;
export const actionExpiry = (now: Date) => new Date(now.getTime() + ACTION_MINUTES * 60_000);

export type PreparedAction = { residentId: string; conversationId: string; status: string; expiresAt: Date };

// not-yours = answered as "not found" (no hint that it exists)
export type ActionProblem = { code: "not-yours" | "expired" | "done"; message: string };

export function actionProblem(action: PreparedAction, who: { residentIds: string[]; conversationId: string }, now: Date): ActionProblem | null {
    if (!who.residentIds.includes(action.residentId) || action.conversationId !== who.conversationId) return { code: "not-yours", message: "This card isn't there any more" };
    if (action.status === "DONE" || action.status === "RUNNING") return { code: "done", message: "This was already confirmed" };
    if (action.status !== "PENDING" || action.expiresAt <= now) return { code: "expired", message: "This card is too old — please ask again" };
    return null;
}
