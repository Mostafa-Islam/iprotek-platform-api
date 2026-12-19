/**
 * File: src/notifications/notification.schema.ts
 * Purpose: Bodies of the notification routes (Step 44).
 */
import { z } from "zod";
import { NOTIFICATION_TYPE_KEYS } from "./notification-types.js";

export const readSchema = z.object({ ids: z.array(z.uuid()).max(100).optional() });

export const preferencesSchema = z.object({
    types: z.array(z.object({ type: z.enum(NOTIFICATION_TYPE_KEYS), push: z.boolean(), whatsapp: z.boolean(), email: z.boolean() })).min(1).max(50),
});
export type PreferencesDto = z.infer<typeof preferencesSchema>;

export const localeSchema = z.object({ locale: z.enum(["en", "ar"]) });

// What PushSubscription.toJSON() gives in the browser
export const pushSchema = z.object({
    endpoint: z.string().max(2000),
    keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}=*$/, "Wrong key"), auth: z.string().regex(/^[A-Za-z0-9_-]{20,30}=*$/, "Wrong key") }),
});
export type PushDto = z.infer<typeof pushSchema>;

export const unsubscribeSchema = z.object({ endpoint: z.string().max(2000).optional(), id: z.uuid().optional() }).refine((b) => !!b.endpoint !== !!b.id, "Give the endpoint or the id");
