/**
 * File: src/common/storage/storage.service.ts
 * Purpose: File storage (core). Local disk for now — the folder in UPLOAD_DIR (default: ./uploads,
 *          gitignored). Callers only see "stored names" like "work-requests/<company id>/<uuid>.jpg",
 *          so S3 can replace this later without touching them.
 *          Every path is checked to stay inside the upload folder (no "../" tricks).
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

@Injectable()
export class StorageService {
    // Absolute upload folder
    private readonly root = resolve(process.env.UPLOAD_DIR ?? "uploads");

    // Saves the bytes under "folder" with a new random name; returns the stored name
    async save(folder: string, bytes: Uint8Array, ext: string): Promise<string> {
        const storedName = `${folder}/${randomUUID()}.${ext}`;
        const path = this.pathOf(storedName);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, bytes);
        return storedName;
    }

    // Reads a stored file → 404 when it's gone
    async read(storedName: string): Promise<Buffer> {
        try {
            return await readFile(this.pathOf(storedName));
        } catch {
            throw new NotFoundException("File not found");
        }
    }

    // Deletes a stored file (already gone = fine)
    async remove(storedName: string): Promise<void> {
        await rm(this.pathOf(storedName), { force: true });
    }

    // Deletes several stored files and never throws — used AFTER a transaction committed (the rows are
    // gone; a file that can't be removed now only wastes disk space until a clean-up job exists)
    async removeQuietly(storedNames: string[]): Promise<void> {
        await Promise.allSettled(storedNames.map((name) => this.remove(name)));
    }

    // Stored name → absolute path, refusing anything outside the upload folder
    private pathOf(storedName: string): string {
        const path = resolve(this.root, storedName);
        if (!path.startsWith(this.root + sep)) throw new NotFoundException("File not found");
        return path;
    }
}
