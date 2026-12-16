/**
 * File: src/communication/newsletters/newsletter.schema.spec.ts
 * Purpose: Unit tests of the total size of a newsletter's attachments (10 MB, the files it already has included).
 */
import { MB } from "../../common/storage/uploads.js";
import { totalSizeProblem } from "./newsletter.schema.js";

describe("totalSizeProblem", () => {
    it("allows exactly 10 MB together, not one byte more", () => {
        expect(totalSizeProblem([], [5 * MB, 5 * MB])).toBeNull();
        expect(totalSizeProblem([], [5 * MB, 5 * MB, 1])).toBe("All attachments together can't be larger than 10 MB");
    });

    it("counts the files it already has", () => {
        expect(totalSizeProblem([4 * MB, 3 * MB], [3 * MB])).toBeNull();
        expect(totalSizeProblem([4 * MB, 3.5 * MB], [3 * MB])).toBe("All attachments together can't be larger than 10 MB (it has 7.5 MB)");
    });
});
