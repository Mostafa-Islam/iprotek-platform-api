/**
 * File: src/notifications/notification-rules.spec.ts
 * Purpose: Preferences (defaults, saved choices, channels a type doesn't have), reach, push addresses, device names.
 */
import { channelsFor, deviceName, preferenceOf, pushEndpointProblem } from "./notification-rules.js";

const all = { push: true, whatsapp: true, email: true };
const none = { push: false, whatsapp: false, email: false };
const reachAll = { hasDevice: true, whatsappReady: true, emailReady: true };

describe("notification preferences", () => {
    it("use the defaults of the type until the person chooses", () => {
        expect(preferenceOf("request-status", undefined)).toEqual(all);
        expect(preferenceOf("announcement", undefined)).toEqual({ push: true, whatsapp: false, email: false });
    });

    it("follow the saved choice", () => {
        expect(preferenceOf("request-status", none)).toEqual(none);
        expect(preferenceOf("announcement", { ...none, email: true }).email).toBe(true);
    });

    it("never use a channel the type doesn't have, and no second email when the module sends its own", () => {
        expect(preferenceOf("booking-decision", all).whatsapp).toBe(false);
        expect(preferenceOf("rent-overdue", all).email).toBe(false);
        expect(preferenceOf("event-cancelled", all).email).toBe(false);
    });
});

describe("channels of one notification", () => {
    it("need the choice AND a way to reach the person", () => {
        expect(channelsFor("request-status", undefined, reachAll)).toEqual(all);
        expect(channelsFor("request-status", undefined, { hasDevice: false, whatsappReady: false, emailReady: false })).toEqual(none);
        expect(channelsFor("request-status", { ...all, push: false }, reachAll)).toEqual({ ...all, push: false });
    });
});

describe("push endpoints", () => {
    it("accept the known push services", () => {
        for (const ok of ["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/Q", "https://wns2-am3p.notify.windows.com/w/?token=1"]) expect(pushEndpointProblem(ok)).toBeNull();
    });

    it("refuse everything else (internal addresses, http, look-alikes, ports)", () => {
        for (const bad of ["http://fcm.googleapis.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://fcm.googleapis.com.evil.com/x", "https://evilpush.apple.com/x", "https://fcm.googleapis.com:8443/x", "https://a:b@fcm.googleapis.com/x", "nope"]) expect(pushEndpointProblem(bad)).not.toBeNull();
    });
});

describe("device names", () => {
    it("are short and readable", () => {
        expect(deviceName("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36")).toBe("Chrome on Android");
        expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605 Version/18.0 Safari/604.1")).toBe("Safari on iPhone");
        expect(deviceName(undefined)).toBe("Browser on another device");
    });
});
