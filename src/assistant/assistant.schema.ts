/**
 * File: src/assistant/assistant.schema.ts
 * Purpose: Bodies and filters of the Assistant module (Step 44).
 */
import { z } from "zod";

const status = z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE");

export const faqSchema = z.object({ question: z.string().trim().min(5, "At least 5 characters").max(300, "Maximum 300 characters"), answer: z.string().trim().min(2, "Type the answer").max(10_000, "Maximum 10,000 characters"), status });
export type FaqDto = z.infer<typeof faqSchema>;

export const fileDetailsSchema = z.object({ title: z.string().trim().min(2, "At least 2 characters").max(200, "Maximum 200 characters"), status });
export type FileDetailsDto = z.infer<typeof fileDetailsSchema>;
export const fileTitleSchema = z.object({ title: z.string().trim().max(200, "Maximum 200 characters").default("") });

export const messageSchema = z.object({ conversationId: z.uuid().nullish(), text: z.string().trim().min(1, "Type a message").max(2000, "Maximum 2000 characters") });
export type MessageDto = z.infer<typeof messageSchema>;

export const officeSchema = z.object({ text: z.string().trim().min(10, "At least 10 characters").max(2000, "Maximum 2000 characters") });

export const usageSchema = z.object({ from: z.iso.date(), to: z.iso.date() }).refine((f) => f.to >= f.from, { message: "The end date is before the start date", path: ["to"] }).refine((f) => Date.parse(f.to) - Date.parse(f.from) <= 366 * 86_400_000, { message: "At most 366 days", path: ["to"] });
export type UsageDto = z.infer<typeof usageSchema>;

export const transcriptFilterSchema = z.object({ handedOff: z.enum(["yes"]).optional(), channel: z.enum(["APP", "WHATSAPP"]).optional(), search: z.string().trim().max(100).optional() });
export type TranscriptFilterDto = z.infer<typeof transcriptFilterSchema>;
