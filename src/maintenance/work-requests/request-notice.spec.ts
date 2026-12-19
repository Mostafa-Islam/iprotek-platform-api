/**
 * File: src/maintenance/work-requests/request-notice.spec.ts
 * Purpose: Who is told what about a work request, once per state.
 */
import { requestNotice, type NoticeRequest } from "./request-notice.js";

const r: NoticeRequest = { id: "w1", companyId: "c1", requestNumber: "WR-000001", title: "Leak $& {reason}", requesterResidentId: "r1", requestedById: "u1" };

describe("requestNotice", () => {
    it("tells the resident, with the code and title exactly as typed", () => {
        const n = requestNotice(r, "rejected", "Not our unit")!;
        expect(n.to).toEqual({ residentId: "r1" });
        expect(n.text.body).toBe("WR-000001 “Leak $& {reason}” was not accepted: Not our unit");
        expect(n).toMatchObject({ href: "/work-requests/w1", dedupeKey: "request:w1:rejected", related: { type: "WorkRequest", id: "w1" } });
    });

    it("tells staff and admins by their login, nobody when there is none", () => {
        expect(requestNotice({ ...r, requesterResidentId: null }, "done")!.to).toEqual({ userId: "u1" });
        expect(requestNotice({ ...r, requesterResidentId: null, requestedById: null }, "done")).toBeNull();
    });
});
