/**
 * File: src/notifications/notification-rules.ts
 * Purpose: THE notification rules (CORE, Step 44), pure and unit-tested (notification-rules.spec.ts):
 *          - preferenceOf(): the person's choice, or the defaults of the type
 *          - channelsFor(): which channels a new notification goes to
 *          - pushEndpointProblem(): only addresses of the known push services — the server posts to what a browser sent us, so anything
 *            else would let a user make it call internal addresses
 *          - deviceName(): "Chrome on Android" from a user agent
 */
import { notificationType, type NotificationType } from "./notification-types.js";

export type Choice = { push: boolean; whatsapp: boolean; email: boolean };

export function preferenceOf(type: NotificationType, saved: Choice | undefined): Choice {
    const info = notificationType(type)!;
    const wanted = saved ?? info;
    // A channel the type doesn't have stays off, whatever was saved
    return { push: wanted.push, whatsapp: wanted.whatsapp && info.whatsapp, email: wanted.email && !info.ownEmail };
}

// What is possible for this person now
export type Reach = { hasDevice: boolean; whatsappReady: boolean; emailReady: boolean };

export function channelsFor(type: NotificationType, saved: Choice | undefined, reach: Reach): Choice {
    const want = preferenceOf(type, saved);
    return { push: want.push && reach.hasDevice, whatsapp: want.whatsapp && reach.whatsappReady, email: want.email && reach.emailReady };
}

// ---------- Push devices ----------

const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

export function pushEndpointProblem(endpoint: string): string | null {
    const unknown = "This browser's push service isn't supported";
    let url: URL;
    try {
        url = new URL(endpoint);
    } catch {
        return unknown;
    }
    const plain = url.protocol === "https:" && !url.port && !url.username && !url.password;
    return plain && PUSH_HOSTS.some((h) => h.test(url.hostname)) ? null : unknown;
}

export function deviceName(userAgent: string | undefined): string {
    const ua = userAgent ?? "";
    const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "Browser";
    const system = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "another device";
    return `${browser} on ${system}`;
}
