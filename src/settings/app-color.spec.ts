/**
 * File: src/settings/app-color.spec.ts
 * Purpose: Same answers as the front end's app-look.test.mts.
 */
import { isReadable } from "./app-color.js";

it("accepts only colours that carry white text", () => {
    for (const ok of ["#2563EB", "#8A1538", "#000000"]) expect(isReadable(ok)).toBe(true);
    for (const light of ["#FFD700", "#FFFFFF", "#9CA3AF"]) expect(isReadable(light)).toBe(false);
});
