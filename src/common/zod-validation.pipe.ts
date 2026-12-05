/**
 * File: src/common/zod-validation.pipe.ts
 * Purpose: Validates a request body with a zod schema.
 *          Invalid → 400 with a list of readable messages.
 */
import { BadRequestException, type PipeTransform } from "@nestjs/common";
import type { ZodType } from "zod";

export class ZodValidationPipe implements PipeTransform {
    constructor(private readonly schema: ZodType) { }

    transform(value: unknown) {
        const result = this.schema.safeParse(value);

        // e.g. ["levels.0.code: Too small", "name: Required"]
        if (!result.success) {
            throw new BadRequestException(
                result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
            );
        }

        // Cleaned, typed data goes to the controller
        return result.data;
    }
}