/**
 * File: src/common/time-zone.ts
 * Purpose: Company-time-zone date maths for filters (pure, unit-tested in time-zone.spec.ts).
 *          A user picks plain dates ("2026-12-01" → "2026-12-09") in the company's time zone;
 *          localToInstant(): a typed local date + time ("2026-12-20T18:00") → the instant.
 *          zonedDayRange() turns them into UTC instants: [start of "from", start of the day after "to").
 */

// Offset of the time zone at one instant, in milliseconds (Asia/Qatar → +3 h)
function offsetMs(instant: Date, timeZone: string): number {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    }).formatToParts(instant);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

// Midnight of a plain date ("YYYY-MM-DD") in the time zone, as a UTC instant
export function zonedMidnight(date: string, timeZone: string): Date {
    const guess = new Date(`${date}T00:00:00.000Z`);
    // Twice: the second pass corrects days where the offset changes (summer time)
    const first = new Date(guess.getTime() - offsetMs(guess, timeZone));
    return new Date(guess.getTime() - offsetMs(first, timeZone));
}

// "YYYY-MM-DDTHH:MM" typed in the company time zone (a datetime-local field) → the instant
export function localToInstant(local: string, timeZone: string): Date {
    const [date, time] = local.split("T");
    const [h, m] = time.split(":").map(Number);
    return new Date(zonedMidnight(date, timeZone).getTime() + (h * 60 + m) * 60_000);
}

// "YYYY-MM-DD" + n days
export function addDays(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

// Plain-date filter → { gte, lt } on a timestamp column (either side optional)
export function zonedDayRange(from: string | undefined, to: string | undefined, timeZone: string): { gte?: Date; lt?: Date } {
    return {
        ...(from ? { gte: zonedMidnight(from, timeZone) } : {}),
        ...(to ? { lt: zonedMidnight(addDays(to, 1), timeZone) } : {}),
    };
}
