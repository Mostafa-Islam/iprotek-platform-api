/**
 * File: src/whatsapp/whatsapp.schema.ts
 * Purpose: Bodies and filters of the WhatsApp module (Step 44).
 */
import { z } from "zod";

export const replySchema = z.object({ text: z.string().trim().min(1, "Type a message").max(4000, "Maximum 4000 characters") });

export const inboxFilterSchema = z.object({ needsReply: z.enum(["yes"]).optional(), search: z.string().trim().max(100).optional() });
export type InboxFilterDto = z.infer<typeof inboxFilterSchema>;

// The dev page: a message as if it came from WhatsApp
export const devMessageSchema = z.object({ phone: z.string().trim().min(5).max(30), name: z.string().trim().max(100).default("Demo"), text: z.string().trim().max(4000).default(""), buttonId: z.string().trim().max(50).optional() });
export type DevMessageDto = z.infer<typeof devMessageSchema>;
