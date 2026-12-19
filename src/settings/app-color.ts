/**
 * File: src/settings/app-color.ts
 * Purpose: Can white text be read on this colour? (Step 44) WCAG contrast of 4.5 or more. ⚠ Copy of the front end
 *          features/resident-app/app-look.ts (tested there and in app-color.spec.ts).
 */
export function isReadable(hex: string): boolean {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5;
}
