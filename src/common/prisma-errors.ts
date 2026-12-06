/**
 * File: src/common/prisma-errors.ts
 * Purpose: Turns Prisma's "unique constraint failed" error (P2002) into a readable 409.
 *          Services check duplicates first; this only catches two saves at the same moment.
 */
import { ConflictException } from "@nestjs/common";
import { Prisma } from "../generated/prisma/client.js";

// Runs a write; a unique-index clash becomes 409 with the given message, other errors pass through
export async function withUniqueCheck<T>(write: () => Promise<T>, message: string): Promise<T> {
    try {
        return await write();
    } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
            throw new ConflictException(message);
        }
        throw e;
    }
}
