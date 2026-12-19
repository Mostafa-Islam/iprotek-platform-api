/**
 * File: src/assistant/chat/action-rules.spec.ts
 * Purpose: A prepared action: 15 minutes, its own resident, its own conversation, once.
 */
import { actionExpiry, actionProblem, type PreparedAction } from "./action-rules.js";

const now = new Date("2026-12-17T10:00:00Z");
const action: PreparedAction = { residentId: "r1", conversationId: "c1", status: "PENDING", expiresAt: actionExpiry(now) };
const me = { residentIds: ["r1"], conversationId: "c1" };

describe("actionProblem", () => {
    it("allows the same resident in the same conversation for 15 minutes", () => {
        expect(actionProblem(action, me, now)).toBeNull();
        expect(actionProblem(action, me, new Date(now.getTime() + 15 * 60_000 - 1))).toBeNull();
        expect(actionProblem(action, me, new Date(now.getTime() + 15 * 60_000))?.code).toBe("expired");
    });

    it("hides it from another resident and another conversation", () => {
        expect(actionProblem(action, { ...me, residentIds: ["r2"] }, now)?.code).toBe("not-yours");
        expect(actionProblem(action, { ...me, residentIds: [] }, now)?.code).toBe("not-yours");
        expect(actionProblem(action, { ...me, conversationId: "c2" }, now)?.code).toBe("not-yours");
    });

    it("runs once", () => {
        for (const status of ["DONE", "RUNNING"]) expect(actionProblem({ ...action, status }, me, now)?.code).toBe("done");
        for (const status of ["DECLINED", "EXPIRED", "FAILED"]) expect(actionProblem({ ...action, status }, me, now)?.code).toBe("expired");
    });
});
