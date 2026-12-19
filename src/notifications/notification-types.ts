/**
 * File: src/notifications/notification-types.ts
 * Purpose: Every kind of notification (CORE, Step 44), in ONE place — like the email types: a module's types are DATA here (no module
 *          code is imported). push / whatsapp / email = what a person gets before they choose; the in-app bell is always on.
 *          - module: the type is hidden from the settings page, and waiting messages are dropped, when the company doesn't have it
 *          - whatsapp: it may go out on WhatsApp (only types with approved templates)
 *          - ownEmail: its module already sends its own email with its own switch → no second, general one
 *          - resident: false = for the office, not on the residents' settings page
 *          ⚠ Keys are copied in the front end features/notifications/types.ts (labels in i18n/) — change both.
 */
export type NotificationTypeInfo = { module: string | undefined; push: boolean; whatsapp: boolean; email: boolean; ownEmail?: true; resident?: false };

export const NOTIFICATION_TYPES = {
    "request-status": { module: "maintenance", push: true, whatsapp: true, email: true },
    "booking-decision": { module: "facilities", push: true, whatsapp: false, email: true },
    "service-status": { module: "services", push: true, whatsapp: false, email: true },
    "class-seat": { module: "privileges", push: true, whatsapp: false, email: true },
    announcement: { module: "communication", push: true, whatsapp: false, email: false }, // important ones only
    "event-reminder": { module: "communication", push: true, whatsapp: false, email: false },
    "event-cancelled": { module: "communication", push: true, whatsapp: false, email: false, ownEmail: true },
    "rent-overdue": { module: "leasing", push: true, whatsapp: false, email: false, ownEmail: true },
    "office-reply": { module: "whatsapp", push: true, whatsapp: false, email: false },
    "low-rating": { module: undefined, push: false, whatsapp: false, email: false, ownEmail: true, resident: false },
} as const satisfies Record<string, NotificationTypeInfo>;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;
export const NOTIFICATION_TYPE_KEYS = Object.keys(NOTIFICATION_TYPES) as [NotificationType, ...NotificationType[]];

// A stored type (undefined = it doesn't exist any more)
export const notificationType = (type: string): NotificationTypeInfo | undefined => (Object.hasOwn(NOTIFICATION_TYPES, type) ? NOTIFICATION_TYPES[type as NotificationType] : undefined);
