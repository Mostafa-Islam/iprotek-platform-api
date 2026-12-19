/**
 * File: prisma/seed-resident-experience.ts
 * Purpose: Demo data of Step 44 for IMS (called by prisma/seed.ts): the modules "privileges", "assistant" and "whatsapp".
 *          - Privileges: 3 tiers (Silver and Gold automatic in Pearl Tower, Platinum by hand), their cards, 4 partners with 6 offers (one
 *            Gold only, one with a limit), a few redemptions, 3 weekly classes with dates, seats, a full one with a waitlist, attendance
 *          - AI assistant: switched on with the DEMO provider (no network), 5 questions + one rules document, one conversation
 *          - WhatsApp: switched on with the DEMO provider (test page /dev/whatsapp), 3 conversations (the resident login with a request, a
 *            neighbour waiting for the office, an unknown number)
 *          - Notifications: three for the resident login. Push stays off: no keys, no devices
 *          The automatic tiers are only for Pearl Tower, and the cards follow tier-rules.ts: the daily job changes nothing.
 */
import type { PrismaClient, Prisma } from "../src/generated/prisma/client.js";
import { chunks } from "../src/assistant/knowledge/knowledge-text.js";
import { addDays } from "../src/common/time-zone.js";
import { localDay } from "../src/common/slots/slot-rules.js";
import { StorageService } from "../src/common/storage/storage.service.js";
import { seatFor, sessionWindows, type Schedule } from "../src/privileges/classes/class-rules.js";
import { pickTier, validUntil, type TierRule } from "../src/privileges/tiers/tier-rules.js";
import { SETTINGS } from "../src/settings/settings.registry.js";
import { confirmButtons, say } from "../src/whatsapp/rules/whatsapp-texts.js";
import { normalPhone } from "../src/whatsapp/rules/phone-match.js";

const TZ = "Asia/Qatar";
const HOUR = 3_600_000;
const toDay = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const code = (prefix: string, n: number, digits: number) => `${prefix}${String(n).padStart(digits, "0")}`;

export type SeedResident = { id: string; name: string; phone: string; userId: string; buildingId: string; unitId: string; levelId: string };

const RULES_TITLE = "Building rules — Pearl Tower";
const RULES_TEXT = `Building rules of Pearl Tower

Quiet hours
Please keep noise low between 22:00 and 07:00, and on Fridays until 10:00. Drilling and moving furniture are allowed from Saturday to Thursday between 08:00 and 17:00.

Moving in and out
Tell the building office at least two working days before. The service lift is reserved for you for four hours. Please protect the lift walls; damage is charged to the unit.

Waste
Use the garbage room on your floor. Cardboard goes to the recycling container in basement B1. Large furniture is collected free of charge: order "Bulky waste pick-up" in the app.

Parking
Every unit has one parking space in the basement. Visitors park on the ground floor for at most four hours. Cars without a permit may be towed.

Pets
Cats and small dogs are allowed. Dogs are kept on a lead in all common areas and may not enter the gym or the pool.

Balconies
No barbecues with charcoal or gas on balconies. Please don't hang laundry over the railing. Satellite dishes need the approval of the office.

Emergency
In a fire use the stairs, never the lift, and meet at the main gate. Call 999 first, then the security desk.`;

const FAQ: [string, string][] = [
    ["When is the swimming pool open?", "The pool is open every day. Children under 12 need an adult with them. See the exact hours and any closing days under Facilities in the app."],
    ["How do I get a second access card?", "Ask the building office with a copy of your QID. A second card is QAR 100 and is ready after one working day."],
    ["How do I pay my rent?", "By the cheques in your contract, or by bank transfer with your unit number as the reference. For questions about your own payments please contact the office."],
    ["Can my visitors park in the building?", "Yes, on the ground floor for at most four hours. Please tell the security desk the plate number."],
    ["ما هي ساعات الهدوء؟", "ساعات الهدوء من 22:00 إلى 07:00، ويوم الجمعة حتى الساعة 10:00. يُسمح بأعمال الحفر ونقل الأثاث من السبت إلى الخميس بين 08:00 و17:00."],
];

// Files of an earlier seed (the rows go with the company)
export async function removeSeedFiles(prisma: PrismaClient, companyCode: string) {
    const docs = await prisma.knowledgeDocument.findMany({ where: { company: { code: companyCode }, storedName: { not: null } }, select: { storedName: true } });
    await new StorageService().removeQuietly(docs.map((d) => d.storedName!));
}

export async function seedResidentExperience(prisma: PrismaClient, companyId: string, resident: SeedResident) {
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const pearl = await prisma.building.findFirstOrThrow({ where: { companyId, code: "BLD-001" }, select: { id: true, name: true } });
    const stays = await prisma.residentStay.findMany({
        where: { companyId, buildingId: pearl.id, movedOutOn: null, resident: { is: { status: "ACTIVE" } } },
        orderBy: [{ residentName: "asc" }, { id: "asc" }],
        select: { residentId: true, residentName: true, type: true, unitId: true, unit: { select: { number: true } }, resident: { select: { phone: true } } },
    });
    const now = new Date();
    const today = localDay(now, TZ);
    const day = (n: number) => toDay(addDays(today, n));
    const by = { createdById: admin.id, createdByName: admin.name };
    const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);

    for (const [module, notes] of [["privileges", "Seed: privilege cards & classes demo"], ["assistant", "Seed: AI chat with the demo provider"], ["whatsapp", "Seed: WhatsApp with the demo provider"]]) {
        await prisma.companyModule.create({ data: { companyId, module, enabled: true, notes } });
    }

    // ---------- Tiers ----------
    const tier = (data: Omit<Prisma.PrivilegeTierCreateInput, "company" | "createdByName">) => prisma.privilegeTier.create({ data: { ...data, ...by, company: { connect: { id: companyId } } } });
    const inPearl = { automatic: true, autoBuildings: { connect: { id: pearl.id } } };
    const silver = await tier({ name: "Silver", nameAr: "فضي", color: "#8A94A6", rank: 1, benefits: "Offers of our partners\nCommunity classes", ...inPearl });
    const gold = await tier({ name: "Gold", nameAr: "ذهبي", color: "#B8860B", rank: 2, benefits: "Everything of Silver\nGold-only offers and the evening training class", ...inPearl, autoTypes: ["owner"] });
    const platinum = await tier({ name: "Platinum", nameAr: "بلاتيني", color: "#3B3F58", rank: 3, validMonths: 24, benefits: "Everything of Gold\nGiven by the building management" });
    const rules: TierRule[] = [silver, gold].map((t) => ({ ...t, autoBuildingIds: [pearl.id], autoMinRent: null }));

    // ---------- Cards: everybody who lives in Pearl Tower; one neighbour has Platinum by hand ----------
    const byHand = stays.find((s) => s.residentId !== resident.id && s.type !== "owner")?.residentId;
    const cards = new Map<string, { id: string; code: string; tierId: string; tierName: string }>();
    for (const s of stays) {
        const manual = s.residentId === byHand;
        const t = manual ? platinum : [silver, gold].find((x) => x.id === pickTier(rules, { type: s.type, buildingId: pearl.id, yearlyRent: null })?.id)!;
        const from = addDays(today, -60);
        const card = await prisma.privilegeCard.create({
            data: {
                companyId, code: code("PRV-", cards.size + 1, 6), tierId: t.id, residentId: s.residentId, residentName: s.residentName, unitNumber: s.unit.number, buildingId: pearl.id,
                source: manual ? "MANUAL" : "AUTO", validFrom: toDay(from), validUntil: toDay(validUntil(from, t.validMonths)), createdAt: ago(60 * 24),
                ...(manual ? by : { createdByName: "System" }),
            },
            select: { id: true, code: true, tierId: true },
        });
        cards.set(s.residentId!, { ...card, tierName: t.name });
    }

    // ---------- Partners and offers (invented names) ----------
    const partner = (n: number, data: Omit<Prisma.PrivilegePartnerUncheckedCreateInput, "companyId" | "code" | "createdByName" | "startsOn">) =>
        prisma.privilegePartner.create({ data: { ...data, ...by, companyId, code: code("PTR-", n, 4), startsOn: day(-90) }, select: { id: true } });
    const cafe = await partner(1, { name: "Corniche Corner Café", nameAr: "مقهى ركن الكورنيش", category: "DINING", contactName: "Huda", contactPhone: "+974 44110201", address: "Porto Arabia, The Pearl", endsOn: day(275) });
    const fit = await partner(2, { name: "Dune Fitness Studio", nameAr: "استوديو ديون للياقة", category: "FITNESS", contactPhone: "+974 44110202", address: "Lusail Marina" });
    const clinic = await partner(3, { name: "Bright Smile Dental", nameAr: "عيادة الابتسامة المشرقة", category: "HEALTH", contactPhone: "+974 44110203", address: "C Ring Road, Doha", endsOn: day(120) });
    const cleaners = await partner(4, { name: "Fresh Fold Laundry", nameAr: "مغسلة فريش فولد", category: "HOME_SERVICES", contactPhone: "+974 44110204", address: "Ground floor, Pearl Tower" });
    const offer = (partnerId: string, data: Omit<Prisma.PrivilegeOfferUncheckedCreateInput, "companyId" | "partnerId" | "createdByName" | "startsOn">) =>
        prisma.privilegeOffer.create({ data: { ...data, ...by, companyId, partnerId, startsOn: day(-90) }, select: { id: true, partnerId: true, title: true } });
    const coffee = await offer(cafe.id, { title: "Coffee of the day", titleAr: "قهوة اليوم", description: "Any hot coffee with a pastry.", discountText: "20% off" });
    const brunch = await offer(cafe.id, { title: "Weekend brunch for two", titleAr: "برانش نهاية الأسبوع لشخصين", description: "Friday and Saturday until 13:00.", discountText: "Buy 1 get 1", terms: "Please book a table first.", maxPerResident: 2, tiers: { connect: [{ id: gold.id }, { id: platinum.id }] } });
    const trial = await offer(fit.id, { title: "One free week", titleAr: "أسبوع مجاني", description: "Gym and group training for 7 days.", discountText: "7 days free", maxPerResident: 1 });
    await offer(fit.id, { title: "Yearly membership", titleAr: "عضوية سنوية", description: "For you and one family member.", discountText: "15% off" });
    await offer(clinic.id, { title: "Dental check-up", titleAr: "فحص الأسنان", description: "Check-up and cleaning.", discountText: "QAR 150 instead of 250", endsOn: day(120), maxPerResident: 2 });
    await offer(cleaners.id, { title: "Wash and iron", titleAr: "غسيل وكي", description: "Pick-up at your door.", discountText: "10% off" });

    // ---------- Redemptions: the resident login and neighbours with the right tier ----------
    const gold2 = stays.filter((s) => s.residentId !== resident.id && cards.get(s.residentId!)!.tierId === gold.id).slice(0, 2);
    const others = stays.filter((s) => s.residentId !== resident.id).slice(0, 4);
    const uses = [
        ...[-20, -9, -2].map((n) => ({ o: coffee, residentId: resident.id, n })),
        { o: trial, residentId: resident.id, n: -15 }, // used up: one per resident
        ...others.map((s, i) => ({ o: coffee, residentId: s.residentId!, n: -3 * (i + 1) })),
        ...gold2.map((s, i) => ({ o: brunch, residentId: s.residentId!, n: -7 * (i + 1) })),
    ];
    for (const [i, { o, residentId, n }] of uses.entries()) {
        const card = cards.get(residentId)!;
        await prisma.offerRedemption.create({ data: { companyId, offerId: o.id, partnerId: o.partnerId, cardId: card.id, residentId, tierName: card.tierName, requestKey: `seed-${companyId}-${i}`, day: day(n), createdAt: ago(-n * 24) } });
    }

    // ---------- Classes: weekly, from two weeks ago for three months ----------
    const gym = await prisma.unit.findFirst({ where: { companyId, buildingId: pearl.id, category: "AREA", type: "gym" }, select: { id: true, number: true } });
    const inGym = gym ? { placeUnitId: gym.id, placeText: `Gym (${gym.number}), ${pearl.name}` } : { placeText: `Gym, ${pearl.name}` };
    const series = { repeat: "WEEKLY" as const, startsOn: addDays(today, -14), endsOn: addDays(today, 90) };
    const specs = [
        { kind: "YOGA" as const, title: "Evening yoga", titleAr: "يوغا مسائية", instructor: "Leena", description: "For beginners. Please bring your own mat.", ...inGym, buildingId: pearl.id, weekdays: [0, 2], startTime: "18:00", durationMinutes: 60, capacity: 12, cutoffHours: 2, tierIds: [] as string[] },
        { kind: "KIDS" as const, title: "Kids art club", titleAr: "نادي الفنون للأطفال", instructor: "Samar", description: "Ages 5 to 10.", placeText: `Lobby, ${pearl.name}`, buildingId: pearl.id, weekdays: [6], startTime: "10:00", durationMinutes: 90, capacity: 8, price: 50, cutoffHours: 12, tierIds: [] as string[] },
        { kind: "GYM" as const, title: "Evening training", titleAr: "تدريب مسائي", instructor: "Marco", description: "Small group, high intensity.", ...inGym, buildingId: pearl.id, weekdays: [1, 3], startTime: "19:30", durationMinutes: 45, capacity: 3, cutoffHours: 4, tierIds: [gold.id, platinum.id] },
    ];
    let seats = 0;
    for (const [i, { tierIds, ...c }] of specs.entries()) {
        const schedule: Schedule = { ...series, weekdays: c.weekdays, startTime: c.startTime, durationMinutes: c.durationMinutes };
        const row = await prisma.communityClass.create({ data: { ...c, ...by, companyId, code: code("CLS-", i + 1, 4), repeat: series.repeat, startsOn: toDay(series.startsOn), endsOn: toDay(series.endsOn), tiers: { connect: tierIds.map((id) => ({ id })) } }, select: { id: true } });
        await prisma.classSession.createMany({ data: sessionWindows(schedule, TZ).map((w) => ({ companyId, classId: row.id, startsAt: w.startsAt, endsAt: w.endsAt, day: toDay(w.day), capacity: c.capacity })) });

        // Seats on the past dates (attendance marked) and on the next one. The small training class is full, the resident login waits
        const allowed = stays.filter((s) => !tierIds.length || tierIds.includes(cards.get(s.residentId!)!.tierId));
        const neighbours = allowed.filter((s) => s.residentId !== resident.id).slice(0, i === 2 ? 3 : 4 + i);
        const me = allowed.filter((s) => s.residentId === resident.id);
        const past = await prisma.classSession.findMany({ where: { classId: row.id, startsAt: { lt: now } }, orderBy: { startsAt: "asc" } });
        const next = await prisma.classSession.findFirstOrThrow({ where: { classId: row.id, startsAt: { gt: now } }, orderBy: { startsAt: "asc" } });
        for (const s of [...past, next]) {
            const coming = s.id === next.id;
            const people = coming ? (i === 1 ? neighbours : [...neighbours, ...me]) : neighbours;
            await prisma.classBooking.createMany({
                data: people.map((p, n) => {
                    const status = seatFor(c.capacity, n);
                    return {
                        companyId, sessionId: s.id, residentId: p.residentId, residentName: p.residentName, unitNumber: p.unit.number, buildingName: pearl.name, status, price: "price" in c ? c.price : null,
                        queuedAt: new Date(s.startsAt.getTime() - (200 - n) * HOUR), createdByName: p.residentName, attended: !coming && status === "BOOKED" ? n !== 1 : null,
                    };
                }),
            });
            seats += people.length;
        }
    }

    // ---------- Assistant: settings, knowledge, one conversation ----------
    await prisma.companySetting.create({ data: { companyId, key: "assistant", value: { ...SETTINGS.assistant.defaults, enabled: true, provider: "fake", tone: "Friendly and short. Use the first name." } } });
    const knowledge = async (data: Omit<Prisma.KnowledgeDocumentUncheckedCreateInput, "companyId" | "createdByName">, text: string) => {
        const doc = await prisma.knowledgeDocument.create({ data: { ...data, ...by, companyId }, select: { id: true } });
        await prisma.knowledgeChunk.createMany({ data: chunks(text).map((t, position) => ({ companyId, documentId: doc.id, position, text: t })) });
    };
    for (const [question, answer] of FAQ) await knowledge({ kind: "FAQ", title: question, content: answer }, `${question}\n${answer}`);
    const file = Buffer.from(RULES_TEXT, "utf8");
    const storedName = await new StorageService().save(`assistant/${companyId}`, file, "txt");
    await knowledge({ kind: "FILE", title: RULES_TITLE, content: RULES_TEXT, fileName: "building-rules.txt", storedName, mimeType: "text/plain", size: file.length }, RULES_TEXT);

    const me = { residentId: resident.id, residentName: resident.name, buildingId: resident.buildingId };
    const chat = await prisma.assistantConversation.create({ data: { ...me, companyId, channel: "APP", createdAt: ago(50), lastMessageAt: ago(49.9) }, select: { id: true } });
    const turns: Omit<Prisma.AssistantMessageCreateManyInput, "companyId" | "conversationId">[] = [
        { role: "RESIDENT", text: "Can I drill on Friday morning?", createdAt: ago(50) },
        { role: "ASSISTANT", text: "No. Drilling is allowed from Saturday to Thursday between 08:00 and 17:00 (Building rules — Pearl Tower).", model: "fake", inputTokens: 1840, outputTokens: 46, toolsUsed: ["search_knowledge"], createdAt: ago(49.98) },
        { role: "RESIDENT", text: "And where do visitors park?", createdAt: ago(49.95) },
        { role: "ASSISTANT", text: "On the ground floor, for at most four hours. Please tell the security desk the plate number.", model: "fake", inputTokens: 2010, outputTokens: 38, toolsUsed: ["search_knowledge"], createdAt: ago(49.9) },
    ];
    await prisma.assistantMessage.createMany({ data: turns.map((t) => ({ ...t, companyId, conversationId: chat.id })) });
    await prisma.assistantUsage.create({ data: { companyId, residentId: resident.id, day: toDay(localDay(ago(50), TZ)), messages: 2 } });

    // ---------- WhatsApp: settings, a request and a question made by message ----------
    await prisma.companySetting.create({ data: { companyId, key: "whatsapp", value: { ...SETTINGS.whatsapp.defaults, enabled: true, provider: "fake", phoneNumberId: "100000000000001", displayNumber: "+974 44123456", notifications: true } } });
    const numbers = await prisma.workRequest.findMany({ where: { companyId }, select: { requestNumber: true } });
    let last = Math.max(0, ...numbers.map((r) => Number(r.requestNumber.slice(3))));
    const asker = others[0];
    const askerLevel = await prisma.unit.findUniqueOrThrow({ where: { id: asker.unitId }, select: { levelId: true } });
    const request = (data: Omit<Prisma.WorkRequestUncheckedCreateInput, "companyId" | "requestNumber" | "buildingId">) =>
        prisma.workRequest.create({ data: { ...data, companyId, requestNumber: code("WR-", ++last, 6), buildingId: pearl.id, source: "WHATSAPP" }, select: { id: true, requestNumber: true } });
    const leak = "Water is dripping under the kitchen sink since this morning";
    const question = "Can I rent a second parking space from next month?";
    const wr = await request({ title: leak, description: leak, levelId: resident.levelId, unitId: resident.unitId, requestedById: resident.userId, requesterResidentId: resident.id, requesterName: resident.name, createdAt: ago(3) });
    const ask = await request({ kind: "ENQUIRY", title: `Question: ${question}`, description: question, levelId: askerLevel.levelId, unitId: asker.unitId, requesterResidentId: asker.residentId, requesterName: asker.residentName, createdAt: ago(1.5) });

    type Line = { from: "them" | "us"; text: string; buttons?: { id: string; title: string }[]; request?: { id: string; requestNumber: string } };
    const contact = async (phone: string, profileName: string, start: number, who: { residentId?: string | null; needsReply?: boolean }, lines: Line[]) => {
        const at = (i: number) => new Date(ago(start).getTime() + i * 60_000);
        const c = await prisma.whatsAppContact.create({ data: { companyId, phone, profileName, ...who, stateData: { locale: "en" }, stateAt: at(lines.length), lastInboundAt: at(lines.findLastIndex((l) => l.from === "them")), createdAt: at(0) }, select: { id: true } });
        await prisma.whatsAppMessage.createMany({
            data: lines.map((l, i) => {
                const kind = l.buttons ? "buttons" : "text";
                return {
                    companyId, contactId: c.id, direction: l.from === "them" ? ("IN" as const) : ("OUT" as const), metaId: `seed-${c.id}-${i}`, kind, body: l.text, status: l.from === "them" ? ("PROCESSED" as const) : ("READ" as const),
                    payload: l.from === "us" ? { kind, text: l.text, ...(l.buttons ? { buttons: l.buttons } : {}) } : undefined, nextAttemptAt: null, createdAt: at(i), workRequestId: l.request?.id, workRequestCode: l.request?.requestNumber,
                };
            }),
        });
    };
    await contact(normalPhone(resident.phone)!, resident.name.split(" ")[0], 3.2, { residentId: resident.id }, [
        { from: "them", text: "1" },
        { from: "us", text: say("askProblem", "en") },
        { from: "them", text: leak },
        { from: "us", text: say("askPhoto", "en"), buttons: [{ id: "skip", title: "Skip" }] },
        { from: "them", text: "Skip" },
        { from: "us", text: say("confirm", "en", { description: leak, place: "your unit", photo: "no" }), buttons: confirmButtons("en") },
        { from: "them", text: "Confirm", request: wr },
        { from: "us", text: say("created", "en", { code: wr.requestNumber }) },
    ]);
    await contact(normalPhone(asker.resident!.phone)!, asker.residentName.split(" ")[0], 1.6, { residentId: asker.residentId, needsReply: true }, [
        { from: "them", text: "3" },
        { from: "us", text: say("askOffice", "en") },
        { from: "them", text: question, request: ask },
        { from: "us", text: say("officeDone", "en", { code: ask.requestNumber }) },
    ]);
    await contact("+97430000001", "Visitor", 30, {}, [
        { from: "them", text: "Hello, do you have a free apartment?" },
        { from: "us", text: say("unknown", "en", { company: "IMS Facilities & Projects Management" }) },
    ]);

    // ---------- The bell of the resident login ----------
    const bell: Omit<Prisma.NotificationCreateManyInput, "companyId" | "userId" | "residentId">[] = [
        { type: "announcement", title: "Water tank cleaning", body: "There is a new important message from your building.", titleAr: "تنظيف خزان المياه", bodyAr: "هناك رسالة مهمة جديدة من المبنى.", href: "/messages", createdAt: ago(26) },
        { type: "class-seat", title: "You are on the waitlist", body: "Evening training is full. We will tell you when a seat is free.", titleAr: "أنت في قائمة الانتظار", bodyAr: "التدريب المسائي مكتمل. سنخبرك عند توفر مقعد.", href: "/my-classes", createdAt: ago(5) },
        { type: "request-status", title: "We got your request", body: `${wr.requestNumber}: our team will look at it soon.`, titleAr: "استلمنا طلبك", bodyAr: `${wr.requestNumber}: سينظر فيه فريقنا قريبًا.`, href: `/work-requests/${wr.id}`, createdAt: ago(3), readAt: ago(2) },
    ];
    await prisma.notification.createMany({ data: bell.map((b) => ({ ...b, companyId, userId: resident.userId, residentId: resident.id })) });

    return { tiers: 3, cards: cards.size, partners: 4, offers: 6, redemptions: uses.length, classes: specs.length, seats, documents: FAQ.length + 1, contacts: 3, requests: 2 };
}
