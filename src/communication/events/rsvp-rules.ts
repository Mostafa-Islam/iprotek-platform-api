/**
 * File: src/communication/events/rsvp-rules.ts
 * Purpose: THE rules of answering an event (Step 42), pure and unit-tested (rsvp-rules.spec.ts). Places = 1 + guests of every
 *          resident who is going. EventsService runs capacityProblem() AFTER locking the event row, with fresh numbers, so two
 *          answers at the same moment can't take the last place twice.
 */
export type RsvpAnswer = "GOING" | "NOT_GOING";
export type RsvpEvent = { status: "DRAFT" | "PUBLISHED" | "CANCELLED"; startsAt: Date; rsvpEnabled: boolean; rsvpDeadline: Date | null };

// One resident never brings more, also when the event has no limit (⚠ front features/communication/types.ts)
export const MAX_GUESTS = 10;

// Places used by the people who are going
export const placesTaken = (answers: { answer: RsvpAnswer; guests: number }[]) => answers.reduce((sum, a) => sum + (a.answer === "GOING" ? 1 + a.guests : 0), 0);

// Can residents answer now? null = yes
export function rsvpClosedReason(e: RsvpEvent, now: Date): string | null {
    if (e.status === "CANCELLED") return "This event is cancelled";
    if (e.status !== "PUBLISHED" || !e.rsvpEnabled) return "This event doesn't take answers";
    if (e.startsAt <= now) return "This event has already started";
    return e.rsvpDeadline && e.rsvpDeadline < now ? "The last day to answer has passed" : null;
}

// takenByOthers = places of everybody else (my earlier answer doesn't count against me). null = it fits
export function capacityProblem(capacity: number | null, takenByOthers: number, mine: { answer: RsvpAnswer; guests: number }): string | null {
    if (capacity === null || mine.answer === "NOT_GOING") return null;
    const left = Math.max(0, capacity - takenByOthers);
    if (1 + mine.guests <= left) return null;
    return left === 0 ? "This event is full" : `Only ${left} ${left === 1 ? "place is" : "places are"} left (you and your guests)`;
}

// The office lowers the capacity: never below what is already promised
export const capacityEditProblem = (capacity: number | null, taken: number) =>
    capacity !== null && capacity < taken ? `${taken} places are already taken — the capacity can't be lower` : null;
