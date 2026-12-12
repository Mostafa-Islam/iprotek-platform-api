/**
 * File: src/residents/stay-rules.ts
 * Purpose: THE rules of a resident's stay dates (pure, unit-tested in stay-rules.spec.ts). A stay = one ResidentStay
 *          row (move-in → move-out) in one unit; ResidentsService writes them and checks the dates here:
 *          - a move-out / move date is never in the future (company "today")
 *          - and never before the move-in date of the stay it closes
 *          Dates are plain "YYYY-MM-DD" strings in the company time zone (they compare correctly as strings).
 */

// Which date is checked (used in the messages)
export type StayDateKind = "move-out" | "move";

const LABEL: Record<StayDateKind, string> = { "move-out": "move-out date", move: "move date" };

// A problem with a move-out / move date, or null when it is fine
export function stayDateProblem(date: string, kind: StayDateKind, rule: { today: string; movedInOn?: string | null }): string | null {
    const label = LABEL[kind];
    if (date > rule.today) return `The ${label} can't be in the future`;
    if (rule.movedInOn && date < rule.movedInOn) return `The ${label} can't be before the move-in date (${rule.movedInOn})`;
    return null;
}

// Move-in date of a NEW stay: the date typed on the form, else today
export const newStayStart = (moveInDate: string | null | undefined, today: string) => moveInDate || today;

// "YYYY-MM-DD" ↔ UTC-midnight Date (Prisma @db.Date)
export const toPlainDate = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
export const fromPlainDate = (d: Date) => d.toISOString().slice(0, 10);
