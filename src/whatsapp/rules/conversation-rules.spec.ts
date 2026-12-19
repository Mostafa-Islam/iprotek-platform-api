/**
 * File: src/whatsapp/rules/conversation-rules.spec.ts
 * Purpose: The WhatsApp conversation step by step: menu, report (text, photo, place, confirm), status, office, the assistant's card,
 *          forgetting, languages — and that nothing is created without "yes".
 */
import { FORGET_MS, step, type Data, type Facts, type Input, type State, type Step } from "./conversation-rules.js";

const now = new Date("2026-12-17T10:00:00Z");
const two: Facts = { places: [{ id: "u1", label: "U-0301, Tower" }, { id: "a1", label: "Lobby P-G01, Tower" }], assistant: false, officeTalking: false };
const one: Facts = { ...two, places: [two.places[0]] };
const text = (t: string): Input => ({ kind: "text", text: t });
const press = (id: string): Input => ({ kind: "button", id });
const photo = (caption = ""): Input => ({ kind: "image", caption, messageId: "m1" });

// Plays several messages one after the other
function play(facts: Facts, ...inputs: Input[]): Step {
    let state: State = "IDLE";
    let data: Data = {};
    let last: Step | undefined;
    for (const input of inputs) {
        last = step(state, now, data, input, facts, now);
        ({ state, data } = last);
    }
    return last!;
}
const keys = (s: Step) => s.replies.map((r) => r.key);

describe("menu", () => {
    it("answers a greeting in both languages", () => {
        expect(keys(play(two, text("Hi!")))).toEqual(["menu"]);
        expect(play(two, text("السلام عليكم"))).toMatchObject({ state: "IDLE", data: { locale: "ar" }, replies: [{ key: "menu" }] });
        expect(keys(play(two, text("blah")))).toEqual(["notUnderstood", "menu"]);
    });

    it("starts the three topics by number (also Arabic digits) or button", () => {
        expect(play(two, text("1")).state).toBe("REPORT_TEXT");
        expect(play(two, text("١")).state).toBe("REPORT_TEXT");
        expect(play(two, press("report")).state).toBe("REPORT_TEXT");
        expect(play(two, text("2")).effect).toEqual({ type: "status" });
        expect(play(two, press("office")).state).toBe("OFFICE_TEXT");
    });
});

describe("report a problem", () => {
    it("asks text → photo → place → confirm, and only then creates the request", () => {
        const start = [text("1"), text("The AC in the bedroom is leaking"), press("skip")];
        expect(play(two, ...start)).toMatchObject({ state: "REPORT_PLACE", replies: [{ vars: { list: "1. U-0301, Tower\n2. Lobby P-G01, Tower" } }] });
        const asked = play(two, ...start, text("1"));
        expect(asked).toMatchObject({ state: "REPORT_CONFIRM", replies: [{ key: "confirm", vars: { place: "U-0301, Tower", photo: "0" } }] });
        expect(asked.effect).toBeUndefined();
        expect(play(two, ...start, text("1"), text("yes"))).toMatchObject({ state: "IDLE", data: {}, effect: { type: "create-request", description: "The AC in the bedroom is leaking", placeId: "u1" } });
    });

    it("doesn't ask for the place when there is only one", () => {
        expect(play(one, text("1"), text("The door lock is broken"), photo())).toMatchObject({ state: "REPORT_CONFIRM", data: { placeId: "u1", photoMessageId: "m1" } });
    });

    it("takes a picture with words as text and photo at once", () => {
        expect(play(one, photo("Water on the kitchen floor"))).toMatchObject({ state: "REPORT_CONFIRM", data: { description: "Water on the kitchen floor", photoMessageId: "m1" } });
        expect(play(one, photo())).toMatchObject({ state: "REPORT_TEXT", data: { photoMessageId: "m1" } });
    });

    it("asks again for short texts and wrong numbers, adds more words to the description", () => {
        expect(keys(play(two, text("1"), text("AC")))).toEqual(["problemTooShort"]);
        expect(keys(play(two, text("1"), text("The AC is leaking"), press("skip"), text("7")))).toEqual(["wrongPlace", "askPlace"]);
        expect(play(one, text("1"), text("The AC is leaking"), text("since yesterday")).data.description).toBe("The AC is leaking\nsince yesterday");
    });

    it("creates nothing on no, cancel, another word, or when the place isn't theirs any more", () => {
        const ready = [text("1"), text("The AC is leaking"), press("skip")];
        for (const answer of [text("no"), press("no"), text("cancel"), text("maybe"), text("إلغاء")]) expect(play(one, ...ready, answer).effect).toBeUndefined();
        const moved = step("REPORT_CONFIRM", now, { description: "The AC is leaking", placeId: "u1" }, press("yes"), { ...one, places: [{ id: "u9", label: "U-9" }] }, now);
        expect(moved.effect).toBeUndefined();
        expect(keys(play({ ...one, places: [] }, text("1")))).toEqual(["nowhere", "menu"]);
    });
});

describe("talk to the office", () => {
    it("passes on the message, once it says something", () => {
        expect(play(two, text("3"), text("Hello"))).toMatchObject({ replies: [{ key: "menu" }] }); // a greeting leads back to the menu
        expect(keys(play(two, text("3"), text("lease")))).toEqual(["officeTooShort"]);
        expect(play(two, text("3"), text("When does my lease end?")).effect).toEqual({ type: "office", text: "When does my lease end?" });
    });

    it("stays silent while somebody of the office is writing with them", () => {
        const s = play({ ...two, assistant: true, officeTalking: true }, text("Thank you, tomorrow is fine"));
        expect(s).toMatchObject({ replies: [], effect: { type: "leave-to-office" } });
        expect(keys(play({ ...two, officeTalking: true }, text("menu")))).toEqual(["menu"]);
    });
});

describe("the assistant", () => {
    const ai: Facts = { ...two, assistant: true };
    const card: Data = { action: { id: "act1", conversationId: "c1" } };

    it("gets free text only when it is switched on, never a menu number", () => {
        expect(play(ai, text("When is the pool open?")).effect).toEqual({ type: "assistant", text: "When is the pool open?" });
        expect(play(two, text("When is the pool open?")).effect).toBeUndefined();
        expect(play(ai, text("1")).effect).toBeUndefined();
    });

    it("a prepared action runs only on yes; anything else leaves it", () => {
        expect(step("ACTION_CONFIRM", now, card, text("1"), ai, now).effect).toEqual({ type: "confirm-action", action: card.action });
        expect(step("ACTION_CONFIRM", now, card, press("no"), ai, now).effect).toBeUndefined();
        const other = step("ACTION_CONFIRM", now, card, text("What about the gym?"), ai, now);
        expect(other).toMatchObject({ state: "IDLE", effect: { type: "assistant" } });
        expect(other.data.action).toBeUndefined();
    });
});

describe("old conversations", () => {
    it("are forgotten after two hours: a late yes creates nothing", () => {
        const data: Data = { locale: "ar", description: "The AC is leaking", placeId: "u1" };
        const late = step("REPORT_CONFIRM", new Date(now.getTime() - FORGET_MS - 1), data, press("yes"), one, now);
        expect(late.effect).toBeUndefined();
        expect(late).toMatchObject({ state: "IDLE", data: { locale: "ar" } });
    });

    it("other kinds of messages don't lose the place in the conversation", () => {
        expect(step("REPORT_TEXT", now, {}, { kind: "other" }, one, now)).toMatchObject({ state: "REPORT_TEXT", replies: [{ key: "onlyTextAndPhotos" }] });
    });
});
