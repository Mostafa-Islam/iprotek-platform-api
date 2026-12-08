/**
 * File: src/locations/levels/level-code.ts
 * Purpose: Level codes typed by people (bulk import) → the stored code and the level's order in the building.
 *          Same order rules as the front end features/locations/layout.ts (orderFor):
 *          B2 → -2, B1 → -1, G → 0, 01…NN → the floor number, R (roof) → above the highest level.
 */

// "b1" → "B1", "3" → "03", "g" → "G"; not a level code → null
export function normalizeLevelCode(text: string): string | null {
    const t = text.trim().toUpperCase();
    if (/^B\d{1,2}$/.test(t)) return `B${Number(t.slice(1))}`;
    if (t === "G" || t === "R") return t;
    if (/^\d{1,3}$/.test(t)) return String(Number(t)).padStart(2, "0");
    return null;
}

// Order of a new level from its code; existing = the orders already used in the building
export function levelOrder(code: string, existing: number[]): number {
    if (code.startsWith("B")) return -Number(code.slice(1));
    if (code === "G") return 0;
    if (code === "R") return Math.max(0, ...existing) + 1;
    return Number(code);
}

// Default name for a new level: "Basement 1", "Ground Floor", "Level 3", "Roof"
export function levelName(code: string): string {
    if (code.startsWith("B")) return `Basement ${Number(code.slice(1))}`;
    if (code === "G") return "Ground Floor";
    if (code === "R") return "Roof";
    return `Level ${Number(code)}`;
}
