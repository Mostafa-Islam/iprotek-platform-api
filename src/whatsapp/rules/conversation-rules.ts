/**
 * File: src/whatsapp/rules/conversation-rules.ts
 * Purpose: THE WhatsApp conversation (Step 44) as a small state machine, pure and unit-tested (conversation-rules.spec.ts): the state so far +
 *          one message → the next state, the replies and at most one effect for the service to carry out.
 *          IDLE → "Hi" → menu: 1 Report a problem · 2 My requests · 3 Talk to the office
 *          REPORT_TEXT → REPORT_PHOTO (optional) → REPORT_PLACE (only with more than one place) → REPORT_CONFIRM → effect "create-request"
 *          OFFICE_TEXT → effect "office" · ACTION_CONFIRM (something the assistant prepared) → effect "confirm-action"
 *          "menu" / "0" / "cancel" always lead back to the menu. A half-finished conversation is forgotten after 2 hours.
 *          What people write is only ever DATA here: it fills a description, or it is one of the fixed answers.
 */
export type State = "IDLE" | "REPORT_TEXT" | "REPORT_PHOTO" | "REPORT_PLACE" | "REPORT_CONFIRM" | "OFFICE_TEXT" | "ACTION_CONFIRM";
export type Locale = "en" | "ar";

export type Data = {
    locale?: Locale;
    description?: string;
    photoMessageId?: string; // the WhatsAppMessage with the picture
    placeId?: string;
    action?: { id: string; conversationId: string };
};

export type Input = { kind: "text"; text: string } | { kind: "button"; id: string } | { kind: "image"; caption: string; messageId: string } | { kind: "other" };
export type Place = { id: string; label: string };
export type Facts = { places: Place[]; assistant: boolean; officeTalking: boolean };

export type TextKey = "menu" | "notUnderstood" | "askProblem" | "problemTooShort" | "askPhoto" | "askPlace" | "wrongPlace" | "confirm" | "cancelled" | "askOffice" | "officeTooShort" | "onlyTextAndPhotos" | "nowhere";
export type Reply = { key: TextKey; vars?: Record<string, string>; buttons?: ("report" | "status" | "office" | "skip" | "yes" | "no")[] };
export type Effect =
    | { type: "create-request"; description: string; placeId: string; photoMessageId?: string }
    | { type: "status" }
    | { type: "office"; text: string }
    | { type: "assistant"; text: string; photoMessageId?: string }
    | { type: "confirm-action"; action: { id: string; conversationId: string } }
    | { type: "leave-to-office" }; // somebody of the office is writing with them now: no automatic answer

export type Step = { state: State; data: Data; replies: Reply[]; effect?: Effect };

export const FORGET_MS = 2 * 60 * 60 * 1000;
const MIN_PROBLEM = 10;

// Arabic digits too: "١" = 1
const tidy = (text: string) => text.trim().toLowerCase().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[.!؟?]+$/, "");
const isArabic = (text: string) => /[؀-ۿ]/.test(text);

const HELLO = ["hi", "hello", "hey", "start", "menu", "0", "السلام عليكم", "مرحبا", "مرحباً", "أهلا", "اهلا", "هلا", "القائمة", "قائمة"];
const CANCEL = ["cancel", "stop", "exit", "إلغاء", "الغاء", "خروج"];
const YES = ["1", "yes", "y", "ok", "confirm", "نعم", "تأكيد", "تاكيد", "اوكي"];
const NO = ["2", "no", "n", "لا"];
const SKIP = ["skip", "no", "2", "1", "تخطي", "لا"];

const menu = (data: Data, first?: Reply): Step => ({ state: "IDLE", data: { locale: data.locale }, replies: [...(first ? [first] : []), { key: "menu", buttons: ["report", "status", "office"] }] });

export function step(state: State, stateAt: Date, before: Data, input: Input, facts: Facts, now: Date): Step {
    const old = now.getTime() - stateAt.getTime() > FORGET_MS;
    const words = input.kind === "text" ? input.text : input.kind === "image" ? input.caption : "";
    // The language follows what they write; a number or a button keeps it
    const locale: Locale | undefined = isArabic(words) ? "ar" : /[a-z]{2}/i.test(words) ? "en" : before.locale;
    const data: Data = { ...(old ? {} : before), locale };
    const current: State = old ? "IDLE" : state;
    const text = input.kind === "text" ? tidy(input.text) : "";
    const pressed = input.kind === "button" ? input.id : null;

    if (CANCEL.includes(text) && current !== "IDLE") return menu(data, { key: "cancelled" });
    if (HELLO.includes(text)) return menu(data);
    // A menu button works at any time, also an old one further up in the chat
    if (pressed === "report") return startReport(data, facts);
    if (pressed === "status") return { state: "IDLE", data: { locale }, replies: [], effect: { type: "status" } };
    if (pressed === "office") return { state: "OFFICE_TEXT", data: { locale }, replies: [{ key: "askOffice" }] };
    if (input.kind === "other") return { state: current, data, replies: [{ key: "onlyTextAndPhotos" }] };

    switch (current) {
        case "IDLE":
            if (text === "1") return startReport(data, facts);
            if (text === "2") return { state: "IDLE", data: { locale }, replies: [], effect: { type: "status" } };
            if (text === "3") return { state: "OFFICE_TEXT", data: { locale }, replies: [{ key: "askOffice" }] };
            if (facts.officeTalking && input.kind !== "button") return { state: "IDLE", data: { locale }, replies: [], effect: { type: "leave-to-office" } };
            // A picture with words is a report that already has its text and photo
            if (input.kind === "image") return input.caption.trim().length >= MIN_PROBLEM ? afterPhoto({ locale, description: input.caption.trim(), photoMessageId: input.messageId }, facts) : facts.places.length ? { state: "REPORT_TEXT", data: { locale, photoMessageId: input.messageId }, replies: [{ key: "askProblem" }] } : menu(data, { key: "nowhere" });
            if (input.kind === "text" && text.length > 1 && facts.assistant) return { state: "IDLE", data: { locale }, replies: [], effect: { type: "assistant", text: input.text.trim() } };
            return menu(data, { key: "notUnderstood" });

        case "REPORT_TEXT": {
            const photoMessageId = input.kind === "image" ? input.messageId : data.photoMessageId;
            const description = words.trim();
            if (description.length < MIN_PROBLEM) return { state: "REPORT_TEXT", data: { ...data, photoMessageId }, replies: [{ key: "problemTooShort" }] };
            const next = { locale, description, photoMessageId };
            return photoMessageId ? afterPhoto(next, facts) : { state: "REPORT_PHOTO", data: next, replies: [{ key: "askPhoto", buttons: ["skip"] }] };
        }

        case "REPORT_PHOTO":
            if (input.kind === "image") return afterPhoto({ ...data, photoMessageId: input.messageId }, facts);
            if (pressed === "skip" || SKIP.includes(text)) return afterPhoto(data, facts);
            // More words instead of a picture belong to the description
            if (input.kind === "text" && text) return afterPhoto({ ...data, description: `${data.description}\n${input.text.trim()}` }, facts);
            return { state: "REPORT_PHOTO", data, replies: [{ key: "askPhoto", buttons: ["skip"] }] };

        case "REPORT_PLACE": {
            const n = /^\d{1,2}$/.test(text) ? Number(text) : 0;
            const place = facts.places[n - 1] ?? facts.places.find((p) => p.label.toLowerCase() === text);
            return place ? confirmStep({ ...data, placeId: place.id }, facts) : { state: "REPORT_PLACE", data, replies: [{ key: "wrongPlace" }, placeQuestion(facts)] };
        }

        case "REPORT_CONFIRM": {
            if (pressed === "no" || NO.includes(text)) return menu(data, { key: "cancelled" });
            if (pressed !== "yes" && !YES.includes(text)) return confirmStep(data, facts);
            // The place could have gone in between (moved out): never a request for a place that isn't theirs now
            if (!data.description || !facts.places.some((p) => p.id === data.placeId)) return menu(data, { key: "cancelled" });
            return { state: "IDLE", data: { locale }, replies: [], effect: { type: "create-request", description: data.description, placeId: data.placeId!, photoMessageId: data.photoMessageId } };
        }

        case "OFFICE_TEXT":
            if (words.trim().length < MIN_PROBLEM) return { state: "OFFICE_TEXT", data, replies: [{ key: "officeTooShort" }] };
            return { state: "IDLE", data: { locale }, replies: [], effect: { type: "office", text: words.trim() } };

        case "ACTION_CONFIRM":
            if (data.action && (pressed === "yes" || YES.includes(text))) return { state: "IDLE", data: { locale }, replies: [], effect: { type: "confirm-action", action: data.action } };
            if (pressed === "no" || NO.includes(text)) return menu(data, { key: "cancelled" });
            // They said something else: that is a new question, the old card is gone
            return step("IDLE", now, { locale }, input, facts, now);
    }
}

function startReport(data: Data, facts: Facts): Step {
    if (facts.places.length === 0) return menu(data, { key: "nowhere" });
    return { state: "REPORT_TEXT", data: { locale: data.locale }, replies: [{ key: "askProblem" }] };
}

const placeQuestion = (facts: Facts): Reply => ({ key: "askPlace", vars: { list: facts.places.map((p, i) => `${i + 1}. ${p.label}`).join("\n") } });

// One place needs no question
function afterPhoto(data: Data, facts: Facts): Step {
    if (facts.places.length === 0) return menu(data, { key: "nowhere" });
    if (facts.places.length === 1) return confirmStep({ ...data, placeId: facts.places[0].id }, facts);
    return { state: "REPORT_PLACE", data, replies: [placeQuestion(facts)] };
}

function confirmStep(data: Data, facts: Facts): Step {
    const place = facts.places.find((p) => p.id === data.placeId);
    if (!place) return menu(data, { key: "cancelled" });
    return { state: "REPORT_CONFIRM", data, replies: [{ key: "confirm", vars: { description: data.description!, place: place.label, photo: data.photoMessageId ? "1" : "0" }, buttons: ["yes", "no"] }] };
}
