/**
 * File: src/leasing/rent/amount-in-words.ts
 * Purpose: The amount of a receipt in English words (Step 39), pure and unit-tested (amount-in-words.spec.ts):
 *          9000.5 → "Nine thousand Qatari riyals and fifty dirhams only". Arabic words come later.
 */
import { toCents } from "./money.js";

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: [number, string][] = [
    [1_000_000_000, "billion"],
    [1_000_000, "million"],
    [1_000, "thousand"],
];

// 0–999
function small(n: number): string {
    if (n < 20) return ONES[n];
    if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
    return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` and ${small(n % 100)}` : ""}`;
}

export function numberInWords(n: number): string {
    const parts: string[] = [];
    let rest = n;
    for (const [size, name] of SCALES) {
        if (rest >= size) {
            parts.push(`${small(Math.floor(rest / size))} ${name}`);
            rest %= size;
        }
    }
    if (rest || !parts.length) parts.push(parts.length && rest < 100 ? `and ${small(rest)}` : small(rest));
    return parts.join(" ");
}

export function amountInWords(amount: number): string {
    const cents = toCents(amount);
    const riyals = Math.floor(cents / 100);
    const dirhams = cents % 100;
    const text = [
        riyals || !dirhams ? `${numberInWords(riyals)} Qatari riyal${riyals === 1 ? "" : "s"}` : "",
        dirhams ? `${numberInWords(dirhams)} dirham${dirhams === 1 ? "" : "s"}` : "",
    ]
        .filter(Boolean)
        .join(" and ");
    return `${text[0].toUpperCase()}${text.slice(1)} only`;
}
