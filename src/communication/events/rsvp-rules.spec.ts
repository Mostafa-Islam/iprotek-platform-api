/**
 * File: src/communication/events/rsvp-rules.spec.ts
 * Purpose: Unit tests of the RSVP rules: when residents can answer, and the capacity with guests.
 */
import { capacityEditProblem, capacityProblem, placesTaken, rsvpClosedReason, type RsvpEvent } from "./rsvp-rules.js";

const now = new Date("2026-12-16T09:00:00Z");
const later = new Date("2026-12-20T15:00:00Z");
const event = (over: Partial<RsvpEvent> = {}): RsvpEvent => ({ status: "PUBLISHED", startsAt: later, rsvpEnabled: true, rsvpDeadline: null, ...over });

describe("rsvpClosedReason", () => {
    it("is open until the deadline, or until the start without one", () => {
        expect(rsvpClosedReason(event(), now)).toBeNull();
        expect(rsvpClosedReason(event({ rsvpDeadline: now }), now)).toBeNull();
        expect(rsvpClosedReason(event({ rsvpDeadline: new Date(now.getTime() - 1) }), now)).toMatch(/has passed/);
        expect(rsvpClosedReason(event({ startsAt: now }), now)).toMatch(/already started/);
    });

    it("is closed for drafts, cancelled events and events without answers", () => {
        expect(rsvpClosedReason(event({ status: "CANCELLED" }), now)).toMatch(/cancelled/);
        expect(rsvpClosedReason(event({ status: "DRAFT" }), now)).not.toBeNull();
        expect(rsvpClosedReason(event({ rsvpEnabled: false }), now)).not.toBeNull();
    });
});

describe("capacity", () => {
    it("counts the resident and the guests, only of people who are going", () => {
        expect(placesTaken([{ answer: "GOING", guests: 2 }, { answer: "NOT_GOING", guests: 3 }, { answer: "GOING", guests: 0 }])).toBe(4);
    });

    it("fills the last place, refuses one more", () => {
        expect(capacityProblem(10, 8, { answer: "GOING", guests: 1 })).toBeNull();
        expect(capacityProblem(10, 8, { answer: "GOING", guests: 2 })).toBe("Only 2 places are left (you and your guests)");
        expect(capacityProblem(10, 9, { answer: "GOING", guests: 1 })).toBe("Only 1 place is left (you and your guests)");
        expect(capacityProblem(10, 10, { answer: "GOING", guests: 0 })).toBe("This event is full");
    });

    it("never stops a 'not going', and no limit = always room", () => {
        expect(capacityProblem(1, 5, { answer: "NOT_GOING", guests: 0 })).toBeNull();
        expect(capacityProblem(null, 5_000, { answer: "GOING", guests: 9 })).toBeNull();
    });

    it("the office can't go below the places taken", () => {
        expect(capacityEditProblem(9, 10)).toMatch(/10 places/);
        expect(capacityEditProblem(10, 10)).toBeNull();
        expect(capacityEditProblem(null, 10)).toBeNull();
    });
});
