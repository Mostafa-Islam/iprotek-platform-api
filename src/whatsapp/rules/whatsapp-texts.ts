/**
 * File: src/whatsapp/rules/whatsapp-texts.ts
 * Purpose: Everything the WhatsApp module says by itself, in English and Arabic (Step 44). Button titles: at most 20 characters.
 */
import type { DetailLabel } from "../../resident-tools/resident-tools.js";
import type { Locale, Reply, TextKey } from "./conversation-rules.js";

type Both = Record<Locale, string>;

const TEXTS: Record<TextKey | "unknown" | "statusNone" | "statusList" | "created" | "officeDone" | "failed" | "actionCard", Both> = {
    menu: { en: "{company}: how can we help?\n1. Report a problem\n2. My requests\n3. Talk to the office", ar: "{company}: كيف يمكننا مساعدتك؟\n1. الإبلاغ عن مشكلة\n2. طلباتي\n3. التحدث مع المكتب" },
    notUnderstood: { en: "Sorry, I didn't understand that.", ar: "عذرًا، لم أفهم ذلك." },
    askProblem: { en: "What is the problem? Please describe it in one message (what, and where exactly).", ar: "ما المشكلة؟ يرجى وصفها في رسالة واحدة (ما هي وأين بالتحديد)." },
    problemTooShort: { en: "Please tell us a little more, at least a few words.", ar: "يرجى إخبارنا بالمزيد، بضع كلمات على الأقل." },
    askPhoto: { en: "You can send one photo of it now, or skip.", ar: "يمكنك إرسال صورة واحدة الآن أو التخطي." },
    askPlace: { en: "Where is it? Answer with the number:\n{list}", ar: "أين المشكلة؟ أجب بالرقم:\n{list}" },
    wrongPlace: { en: "Please answer with one of the numbers.", ar: "يرجى الإجابة بأحد الأرقام." },
    confirm: { en: "Please check:\n\nProblem: {description}\nPlace: {place}\nPhoto: {photo}\n\n1. Send it\n2. Cancel", ar: "يرجى التحقق:\n\nالمشكلة: {description}\nالمكان: {place}\nصورة: {photo}\n\n1. إرسال\n2. إلغاء" },
    cancelled: { en: "Cancelled — nothing was sent.", ar: "تم الإلغاء، ولم يُرسل شيء." },
    askOffice: { en: "Please write your message for the office.", ar: "يرجى كتابة رسالتك إلى المكتب." },
    officeTooShort: { en: "Please write your question in a few words.", ar: "يرجى كتابة سؤالك في بضع كلمات." },
    onlyTextAndPhotos: { en: "I can only read text and photos. Write \"menu\" to see what I can do.", ar: "يمكنني قراءة النصوص والصور فقط. اكتب \"القائمة\" لمعرفة ما يمكنني فعله." },
    nowhere: { en: "We have no place in our records where you could report a problem. Please call the office.", ar: "لا يوجد لدينا مكان مسجل يمكنك الإبلاغ عن مشكلة فيه. يرجى الاتصال بالمكتب." },
    unknown: { en: "Hello! This number isn't registered with {company}. If you live in one of our buildings, please ask the building office to add your phone number.", ar: "مرحبًا! هذا الرقم غير مسجل لدى {company}. إذا كنت تسكن في أحد مبانينا، يرجى أن تطلب من مكتب المبنى إضافة رقم هاتفك." },
    statusNone: { en: "You have no open requests.", ar: "ليس لديك طلبات مفتوحة." },
    statusList: { en: "Your open requests:\n{list}", ar: "طلباتك المفتوحة:\n{list}" },
    created: { en: "Thank you! Your request {code} was sent. We will tell you when something changes.", ar: "شكرًا! تم إرسال طلبك {code}. سنخبرك عند حدوث أي تغيير." },
    officeDone: { en: "Your message was sent to the office ({code}). They will answer you here.", ar: "تم إرسال رسالتك إلى المكتب ({code}). سيجيبونك هنا." },
    failed: { en: "Sorry, this didn't work. Please try again later or call the office.", ar: "عذرًا، لم ينجح ذلك. يرجى المحاولة لاحقًا أو الاتصال بالمكتب." },
    actionCard: { en: "{details}\n\n1. Confirm\n2. Cancel", ar: "{details}\n\n1. تأكيد\n2. إلغاء" },
};

const BUTTONS: Record<NonNullable<Reply["buttons"]>[number], Both> = {
    report: { en: "Report a problem", ar: "الإبلاغ عن مشكلة" },
    status: { en: "My requests", ar: "طلباتي" },
    office: { en: "Talk to the office", ar: "التحدث مع المكتب" },
    skip: { en: "Skip", ar: "تخطي" },
    yes: { en: "Confirm", ar: "تأكيد" },
    no: { en: "Cancel", ar: "إلغاء" },
};

const YES_NO: Record<"1" | "0", Both> = { "1": { en: "yes", ar: "نعم" }, "0": { en: "no", ar: "لا" } };

const DETAILS: Record<DetailLabel, Both> = {
    type: { en: "Type", ar: "النوع" },
    title: { en: "Title", ar: "العنوان" },
    description: { en: "Description", ar: "الوصف" },
    place: { en: "Place", ar: "المكان" },
    facility: { en: "Facility", ar: "المرفق" },
    service: { en: "Service", ar: "الخدمة" },
    date: { en: "Date", ar: "التاريخ" },
    time: { en: "Time", ar: "الوقت" },
    guests: { en: "Guests", ar: "الضيوف" },
    price: { en: "Price", ar: "السعر" },
    note: { en: "Note", ar: "ملاحظة" },
    plate: { en: "Car plate", ar: "رقم اللوحة" },
    parking: { en: "Parking spot", ar: "موقف السيارة" },
};

// Request states in the status list (work request, work order and defect states)
const STATUS: Record<string, Both> = {
    SUBMITTED: { en: "received", ar: "تم الاستلام" },
    APPROVED: { en: "approved", ar: "تمت الموافقة" },
    OPEN: { en: "planned", ar: "مجدول" },
    IN_PROGRESS: { en: "in progress", ar: "قيد التنفيذ" },
    ON_HOLD: { en: "on hold", ar: "معلّق" },
};

const fill = (text: string, vars: Record<string, string>) => text.replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);

export const say = (key: keyof typeof TEXTS, locale: Locale, vars: Record<string, string> = {}) => fill(TEXTS[key][locale], vars);

// A reply of the rules → the text and its buttons
export function sayReply(reply: Reply, locale: Locale, company: string): { text: string; buttons: { id: string; title: string }[] } {
    const vars = { company, ...reply.vars, ...(reply.vars?.photo ? { photo: YES_NO[reply.vars.photo as "1" | "0"][locale] } : {}) };
    return { text: say(reply.key, locale, vars), buttons: (reply.buttons ?? []).map((id) => ({ id, title: BUTTONS[id][locale] })) };
}

export const confirmButtons = (locale: Locale) => (["yes", "no"] as const).map((id) => ({ id, title: BUTTONS[id][locale] }));
export const detailsText = (details: { label: DetailLabel; value: string }[], locale: Locale) => details.map((d) => `${DETAILS[d.label][locale]}: ${d.value}`).join("\n");
export const statusText = (status: string, locale: Locale) => STATUS[status]?.[locale] ?? status.toLowerCase().replace(/_/g, " ");
