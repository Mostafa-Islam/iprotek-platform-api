/**
 * File: src/assistant/chat/assistant-chat.service.ts
 * Purpose: One message of a resident → one answer (Step 44), for the app and (through ModuleLinks) for WhatsApp.
 *          - who: the homes of the login or matched phone. Nobody living in a unit now → refused before the model is asked
 *          - limits: messages per resident and day, taken with a conditional update (parallel messages can't pass it); at most 6 tool turns
 *          - tools: core ResidentToolRegistry + search_knowledge + talk_to_office. Inputs are checked with the tool's own schema (unknown
 *            fields dropped); results go back as marked data
 *          - an action tool only makes an AssistantAction (15 minutes, this resident, this conversation). confirm() claims it with a
 *            conditional update and runs it with a FRESH context; the details shown come from the server
 *          - the provider fails or refuses → a fixed text that offers the office. Every message is stored with its tokens
 *          The stored conversation is the record of the chat → no audit row per message; what an action does writes its own
 */
import { ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, type OnModuleInit } from "@nestjs/common";
import { z } from "zod";
import { localDay, weekdayOf, WEEKDAY_NAMES } from "../../common/slots/slot-rules.js";
import { withCodeRetry } from "../../common/codes.js";
import type { AssistantAction, Prisma } from "../../generated/prisma/client.js";
import { AnthropicProvider } from "../../integrations/anthropic/anthropic.provider.js";
import { NO_USAGE, type AssistantProvider, type ToolAnswer, type ToolCall, type Usage } from "../../integrations/anthropic/assistant-provider.js";
import { FakeProvider } from "../../integrations/anthropic/fake.provider.js";
import { demoSafe } from "../../common/demo-mode.js";
import { ModuleLinks, type AssistantAsk, type AssistantLink, type AssistantReply } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { ResidentToolRegistry, type ActionTool, type Detail, type ReadTool, type ResidentTool, type ToolContext } from "../../resident-tools/resident-tools.js";
import { homeOfUser, type ResidentHome } from "../../residents/resident-home.js";
import { SecretsService } from "../../secrets/secrets.service.js";
import type { SettingValue } from "../../settings/settings.registry.js";
import { SettingsService } from "../../settings/settings.service.js";
import { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { KnowledgeService } from "../knowledge/knowledge.service.js";
import { actionExpiry, actionProblem } from "./action-rules.js";
import { asData, assistantFacts, assistantRules } from "./assistant-prompt.js";

const MAX_TURNS = 6;
const HISTORY = 20; // messages the model sees
const WHATSAPP_NEW_AFTER_MS = 24 * 60 * 60 * 1000;

// Shown instead of an answer (the app and WhatsApp translate nothing else)
const FIXED = {
    failed: { en: "Sorry, I can't answer right now. You can send your question to the office.", ar: "عذرًا، لا أستطيع الإجابة الآن. يمكنك إرسال سؤالك إلى المكتب." },
    done: { en: "Done: {code}. You can follow it in the app.", ar: "تم: {code}. يمكنك متابعته في التطبيق." },
    office: { en: "Your question was sent to the office ({code}). They will answer you.", ar: "تم إرسال سؤالك إلى المكتب ({code}). سيتواصلون معك." },
} as const;
type Locale = "en" | "ar";
const fixed = (key: keyof typeof FIXED, locale: Locale, code = "") => FIXED[key][locale].replace("{code}", code);

export type ActionCard = { id: string; tool: string; details: Detail[]; expiresAt: Date };
export type ChatEvents = { onText?: (delta: string) => void; signal?: AbortSignal };

const toCard = (a: AssistantAction): ActionCard => ({ id: a.id, tool: a.tool, details: a.details as Detail[], expiresAt: a.expiresAt });

type Person = { homes: ResidentHome[]; userId: string | null; permissions: string[] | null; locale: Locale; channel: "APP" | "WHATSAPP"; photo?: ToolContext["photo"] };
type Settings = SettingValue<"assistant">;

@Injectable()
export class AssistantChatService implements AssistantLink, OnModuleInit {
    private readonly logger = new Logger("Assistant");

    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly secrets: SecretsService,
        private readonly knowledge: KnowledgeService,
        private readonly registry: ResidentToolRegistry, // core: what the other modules offer
        private readonly links: ModuleLinks, // core: an enquiry for the office
        private readonly anthropic: AnthropicProvider,
        private readonly fake: FakeProvider,
    ) { }

    onModuleInit() {
        this.links.register("assistant", this);
    }

    // ---------- The app ----------

    // Is the chat switched on and usable for this login?
    async state(companyCode: string, userId: string) {
        const person = await this.person(companyCode, userId);
        const s = await this.settings.getSetting(companyCode, "assistant");
        const conversations = person.homes.length ? await this.prisma.assistantConversation.findMany({ where: { residentId: { in: ids(person) }, channel: "APP" }, orderBy: { lastMessageAt: "desc" }, take: 20, select: { id: true, createdAt: true, lastMessageAt: true, messages: { where: { role: "RESIDENT" }, orderBy: { createdAt: "asc" }, take: 1, select: { text: true } } } }) : [];
        return {
            resident: person.homes.length > 0,
            enabled: s.enabled && (await this.keyFor(companyCode, s)) !== null,
            canAskOffice: (await this.links.get("maintenance", companyCode)) !== null,
            conversations: conversations.map(({ messages, ...c }) => ({ ...c, title: messages[0]?.text.slice(0, 80) ?? "" })),
        };
    }

    async conversation(companyCode: string, userId: string, id: string) {
        const person = await this.requirePerson(companyCode, userId);
        await this.ownConversation(person, id);
        const messages = await this.prisma.assistantMessage.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200, select: { id: true, role: true, text: true, createdAt: true } });
        const pending = await this.prisma.assistantAction.findFirst({ where: { conversationId: id, status: "PENDING", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } });
        return { id, messages, action: pending && toCard(pending) };
    }

    async send(companyCode: string, userId: string, dto: { conversationId?: string | null; text: string }, events: ChatEvents) {
        const person = await this.requirePerson(companyCode, userId);
        if (dto.conversationId) await this.ownConversation(person, dto.conversationId);
        return this.ask(companyCode, person, dto.conversationId ?? null, dto.text, events);
    }

    async confirmOwn(companyCode: string, userId: string, conversationId: string, actionId: string) {
        return this.run(companyCode, await this.requirePerson(companyCode, userId), conversationId, actionId);
    }

    async declineOwn(companyCode: string, userId: string, conversationId: string, actionId: string) {
        const person = await this.requirePerson(companyCode, userId);
        await this.prisma.assistantAction.updateMany({ where: { id: actionId, conversationId, residentId: { in: ids(person) }, status: "PENDING" }, data: { status: "DECLINED", decidedAt: new Date() } });
        return { ok: true };
    }

    // "Talk to the office": the resident typed and sent it, so there is nothing to confirm
    async askOffice(companyCode: string, userId: string, conversationId: string | null, text: string) {
        const person = await this.requirePerson(companyCode, userId);
        if (conversationId) await this.ownConversation(person, conversationId);
        const id = conversationId ?? (await this.newConversation(person)).id;
        const result = await this.enquiry(await this.context(companyCode, person), id, text);
        return { conversationId: id, ...result, text: fixed("office", person.locale, result.code) };
    }

    // ---------- WhatsApp (ModuleLinks) ----------

    async ready(companyCode: string): Promise<boolean> {
        const s = await this.settings.getSetting(companyCode, "assistant");
        return s.enabled && (await this.keyFor(companyCode, s)) !== null;
    }

    async answer(input: AssistantAsk): Promise<AssistantReply> {
        const person: Person = { ...input, channel: "WHATSAPP" };
        if (person.homes.length === 0) return { text: fixed("failed", person.locale), conversationId: null, action: null };
        const open = await this.prisma.assistantConversation.findFirst({ where: { residentId: { in: ids(person) }, channel: "WHATSAPP", lastMessageAt: { gt: new Date(Date.now() - WHATSAPP_NEW_AFTER_MS) } }, orderBy: { lastMessageAt: "desc" }, select: { id: true } });
        const { conversationId, text, action } = await this.ask(input.companyCode, person, open?.id ?? null, input.text, {});
        return { conversationId, text, action: action && { id: action.id, tool: action.tool, details: action.details } };
    }

    async confirm(input: Omit<AssistantAsk, "text">, conversationId: string, actionId: string) {
        return this.run(input.companyCode, { ...input, channel: "WHATSAPP" }, conversationId, actionId);
    }

    // ---------- One message ----------

    private async ask(companyCode: string, person: Person, conversationId: string | null, text: string, events: ChatEvents) {
        // Demo environment: always the fake model (Step 45)
        const settings = demoSafe(await this.settings.getSetting(companyCode, "assistant"));
        const apiKey = settings.enabled ? await this.keyFor(companyCode, settings) : null;
        if (!apiKey) throw new ConflictException("The assistant is switched off — please contact the office");
        const ctx = await this.context(companyCode, person);
        await this.takeFromLimit(ctx, person.homes[0].residentId, settings.dailyLimit);

        const id = conversationId ?? (await this.newConversation(person)).id;
        await this.store(ctx.companyId, id, { role: "RESIDENT", text });

        const tools = await this.tools(ctx);
        const company = await this.prisma.company.findUniqueOrThrow({ where: { id: ctx.companyId }, select: { name: true } });
        const provider: AssistantProvider = settings.provider === "fake" ? this.fake : this.anthropic;
        const chat = provider.start({
            apiKey,
            model: settings.model,
            rules: assistantRules({ company: company.name, tone: settings.tone }),
            facts: assistantFacts({ firstName: person.homes[0].name.split(/\s+/)[0], homes: ctx.homes, today: ctx.today, weekday: WEEKDAY_NAMES[weekdayOf(ctx.today)], channel: person.channel }),
            tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: schemaOf(t) })),
            history: await this.history(id),
            onText: events.onText ?? (() => undefined),
            signal: events.signal,
        });

        // ---------- Turns: text, tool calls, results… until the answer is complete ----------
        const usage: Usage = { ...NO_USAGE };
        const used: string[] = [];
        let answer = "";
        let action: ActionCard | null = null;
        let failed = false;
        let answers: ToolAnswer[] | undefined;
        for (let turn = 1; ; turn++) {
            const t = await chat.next(answers);
            usage.inputTokens += t.usage.inputTokens;
            usage.outputTokens += t.usage.outputTokens;
            usage.cacheReadTokens += t.usage.cacheReadTokens;
            if (t.text) answer += (answer ? "\n" : "") + t.text;
            if (t.status === "end") break;
            if (t.status === "stopped" || turn === MAX_TURNS) {
                failed = true;
                break;
            }
            answers = [];
            for (const call of t.calls) {
                used.push(call.name.slice(0, 60));
                const result = await this.useTool(ctx, tools, id, call);
                if (result.action) action = result.action;
                answers.push({ id: call.id, content: result.content, isError: result.isError });
            }
        }
        if (failed || !answer.trim()) {
            failed = true;
            answer = fixed("failed", person.locale);
        }
        const message = await this.store(ctx.companyId, id, { role: "ASSISTANT", text: answer, model: settings.provider === "fake" ? "fake" : settings.model, ...usage, toolsUsed: [...new Set(used)], failed });
        return { conversationId: id, messageId: message.id, text: answer, failed, action };
    }

    // One call of the model → what it gets back. A wrong input or a problem is an answer for the model, never an exception
    private async useTool(ctx: ToolContext, tools: ResidentTool[], conversationId: string, call: ToolCall): Promise<{ content: string; isError?: boolean; action?: ActionCard }> {
        const tool = tools.find((t) => t.name === call.name);
        if (!tool) return { content: "Unknown tool", isError: true };
        const input = tool.input.safeParse(call.input);
        if (!input.success) return { content: asData(tool.name, { wrongInput: input.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }), isError: true };
        try {
            if (tool.kind === "read") return { content: asData(tool.name, await tool.run(ctx, input.data)) };
            const prepared = await tool.prepare(ctx, input.data);
            if ("problem" in prepared) return { content: asData(tool.name, { notPrepared: prepared.problem }) };
            const action = await this.prepareAction(ctx, conversationId, tool.name, prepared);
            return { content: asData(tool.name, { prepared: true, shown: "The resident now sees a card with these details and can confirm it. Nothing is sent yet.", details: prepared.details }), action };
        } catch (e) {
            // A rule of the module ("fully booked") is for the resident; anything else only for our log
            if (e instanceof HttpException) return { content: asData(tool.name, { problem: e.message }) };
            this.logger.error(`${tool.name}: ${e instanceof Error ? e.message : String(e)}`);
            return { content: asData(tool.name, { problem: "This doesn't work right now" }), isError: true };
        }
    }

    private async tools(ctx: ToolContext): Promise<ResidentTool[]> {
        const modules = await this.subscriptions.activeModules(ctx.companyCode);
        const search: ReadTool<{ query: string }> = {
            kind: "read",
            name: "search_knowledge",
            description: "Searches the building's own rules, guides and frequently asked questions. Use it for every question about the building",
            input: z.object({ query: z.string().trim().min(1).max(300).describe("A few important words, in the language of the documents") }),
            run: async (c, { query }) => {
                const found = await this.knowledge.search(c.companyId, query);
                return found.length ? found : { nothingFound: true };
            },
        };
        const office: ActionTool<{ question: string }, { question: string }> = {
            kind: "action",
            name: "talk_to_office",
            description: "Prepares a message to the people of the building office, when you can't help or the resident asks for a person. The resident confirms it.",
            module: "maintenance",
            input: z.object({ question: z.string().trim().min(10).max(2000).describe("The resident's question, complete and in their words") }),
            prepare: async (_c, { question }) => ({ payload: { question }, details: [{ label: "description", value: question }] }),
            execute: () => Promise.reject(new Error("Runs in run()")), // needs the conversation
        };
        // The module's own two follow the same rules: nobody without a home, only with the module
        const own = ctx.homes.length ? [search, ...(modules.includes("maintenance") ? [office] : [])] : [];
        return [...own, ...this.registry.available(ctx, modules)];
    }

    // ---------- Prepared actions ----------

    private prepareAction(ctx: ToolContext, conversationId: string, tool: string, p: { payload: unknown; details: Detail[] }): Promise<ActionCard> {
        return this.prisma.$transaction(async (tx) => {
            // One card at a time: an older one of this conversation can't be confirmed any more
            await tx.assistantAction.updateMany({ where: { conversationId, status: "PENDING" }, data: { status: "DECLINED", decidedAt: new Date() } });
            const payload = p.payload as { residentId?: string };
            const residentId = ctx.homes.find((h) => h.residentId === payload.residentId)?.residentId ?? ctx.homes[0].residentId;
            const row = await tx.assistantAction.create({ data: { companyId: ctx.companyId, conversationId, residentId, tool, payload: { ...(p.payload as object), ...(ctx.photo ? { photo: ctx.photo } : {}) } as Prisma.InputJsonValue, details: p.details as Prisma.InputJsonValue, expiresAt: actionExpiry(new Date()) } });
            return toCard(row);
        });
    }

    private async run(companyCode: string, person: Person, conversationId: string, actionId: string): Promise<{ code: string; text: string }> {
        const ctx = await this.context(companyCode, person);
        const action = await this.prisma.assistantAction.findFirst({ where: { id: actionId, companyId: ctx.companyId } });
        const problem = action ? actionProblem(action, { residentIds: ids(person), conversationId }, new Date()) : { code: "not-yours" as const, message: "This card isn't there any more" };
        if (problem) {
            if (problem.code === "not-yours") throw new NotFoundException(problem.message);
            throw new ConflictException(problem.message);
        }
        // Claim: pressing twice runs it once
        const claimed = await this.prisma.assistantAction.updateMany({ where: { id: actionId, status: "PENDING", expiresAt: { gt: new Date() } }, data: { status: "RUNNING", decidedAt: new Date() } });
        if (claimed.count === 0) throw new ConflictException("This was already confirmed");
        const { photo, ...payload } = action!.payload as { photo?: ToolContext["photo"] };
        try {
            let result: { id: string; code: string };
            if (action!.tool === "talk_to_office") result = await this.enquiry(ctx, conversationId, (payload as { question: string }).question);
            else {
                // Fresh context: modules, permissions and homes as they are NOW
                const tool = (await this.tools(ctx)).find((t): t is ActionTool => t.name === action!.tool && t.kind === "action");
                if (!tool) throw new ConflictException("This isn't possible any more");
                result = await tool.execute({ ...ctx, photo }, payload);
            }
            await this.prisma.assistantAction.update({ where: { id: actionId }, data: { status: "DONE", resultId: result.id, resultCode: result.code } });
            const text = fixed(action!.tool === "talk_to_office" ? "office" : "done", person.locale, result.code);
            if (action!.tool !== "talk_to_office") await this.store(ctx.companyId, conversationId, { role: "SYSTEM", text });
            return { code: result.code, text };
        } catch (e) {
            const message = e instanceof HttpException ? e.message : "This doesn't work right now — please try again";
            if (!(e instanceof HttpException)) this.logger.error(`${action!.tool}: ${e instanceof Error ? e.message : String(e)}`);
            await this.prisma.assistantAction.update({ where: { id: actionId }, data: { status: "FAILED", error: message.slice(0, 500) } });
            throw e instanceof HttpException ? e : new ConflictException(message);
        }
    }

    // A work request of the kind ENQUIRY: only what the resident typed for the office, never the conversation
    private async enquiry(ctx: ToolContext, conversationId: string, text: string): Promise<{ id: string; code: string }> {
        const maintenance = await this.links.get("maintenance", ctx.companyCode);
        if (!maintenance) throw new ConflictException("Please call the building office");
        const home = ctx.homes[0];
        const locale: Locale = /[؀-ۿ]/.test(text) ? "ar" : "en";
        return withCodeRetry(() =>
            this.prisma.$transaction(async (tx) => {
                const created = await maintenance.createWorkRequest(tx, { companyId: ctx.companyId, buildingId: home.buildingId, levelId: home.levelId, unitId: home.unitId, title: `Question: ${text.replace(/\s+/g, " ").slice(0, 80)}`, description: text, resident: { id: home.residentId, name: home.name, userId: home.userId }, requesterName: home.name, source: ctx.channel === "WHATSAPP" ? "WHATSAPP" : "ASSISTANT", kind: "ENQUIRY" });
                await tx.assistantConversation.update({ where: { id: conversationId }, data: { handedOffAt: new Date(), workRequestId: created.id, workRequestCode: created.code, lastMessageAt: new Date() } });
                await tx.assistantMessage.create({ data: { companyId: ctx.companyId, conversationId, role: "SYSTEM", text: fixed("office", locale, created.code) } });
                return created;
            }),
        );
    }

    // ---------- Who, limits, storage ----------

    private async person(companyCode: string, userId: string): Promise<Person> {
        const home = await homeOfUser(this.prisma, companyCode, userId);
        const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true, status: true, role: { select: { enabled: true, permissions: true } } } });
        return { homes: home ? [home] : [], userId, permissions: user?.status === "ACTIVE" && user.role?.enabled ? user.role.permissions : [], locale: user?.locale === "ar" ? "ar" : "en", channel: "APP" };
    }

    private async requirePerson(companyCode: string, userId: string): Promise<Person> {
        const person = await this.person(companyCode, userId);
        if (person.homes.length === 0) throw new ForbiddenException("The assistant is for residents who live in a unit now");
        return person;
    }

    private async context(companyCode: string, person: Person): Promise<ToolContext> {
        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        const { timezone } = await this.settings.getSetting(companyCode, "general");
        const { showAmounts } = await this.settings.getSetting(companyCode, "assistant");
        return { companyCode, companyId: company.id, channel: person.channel, homes: person.homes, userId: person.userId, permissions: person.permissions, showAmounts, timeZone: timezone, today: localDay(new Date(), timezone), photo: person.photo };
    }

    // The company's key; else iProtek's, only when the Super Admin allowed it for this company. null = not set up
    private async keyFor(companyCode: string, s: Settings): Promise<string | null> {
        if (s.provider === "fake") return "fake";
        const { id } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        const own = await this.secrets.read(id, "assistant.apiKey");
        if (own) return own;
        const allowed = await this.prisma.companySetting.findUnique({ where: { companyId_key: { companyId: id, key: PLATFORM_KEY_SETTING } }, select: { value: true } });
        return (allowed?.value as { allowed?: boolean } | undefined)?.allowed === true ? process.env.ANTHROPIC_API_KEY?.trim() || null : null;
    }

    private async takeFromLimit(ctx: ToolContext, residentId: string, limit: number) {
        const day = new Date(`${ctx.today}T00:00:00.000Z`);
        await this.prisma.assistantUsage.createMany({ data: [{ companyId: ctx.companyId, residentId, day }], skipDuplicates: true });
        const taken = await this.prisma.assistantUsage.updateMany({ where: { residentId, day, messages: { lt: limit } }, data: { messages: { increment: 1 } } });
        if (taken.count === 0) throw new HttpException(`You reached today's limit of ${limit} messages — please write again tomorrow, or talk to the office`, 429);
    }

    private newConversation(person: Person) {
        const home = person.homes[0];
        return this.prisma.assistantConversation.create({ data: { companyId: home.companyId, channel: person.channel, residentId: home.residentId, residentName: home.name, buildingId: home.buildingId }, select: { id: true } });
    }

    private async ownConversation(person: Person, id: string) {
        const found = await this.prisma.assistantConversation.findFirst({ where: { id, residentId: { in: ids(person) } }, select: { id: true } });
        if (!found) throw new NotFoundException("Conversation not found");
    }

    private async store(companyId: string, conversationId: string, data: Omit<Prisma.AssistantMessageUncheckedCreateInput, "companyId" | "conversationId">) {
        const message = await this.prisma.assistantMessage.create({ data: { ...data, companyId, conversationId }, select: { id: true } });
        await this.prisma.assistantConversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date() } });
        return message;
    }

    // The last messages, starting with one of the resident; notes of the app are told as such
    private async history(conversationId: string) {
        const rows = (await this.prisma.assistantMessage.findMany({ where: { conversationId, failed: false }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: HISTORY, select: { role: true, text: true } })).reverse();
        const list: { role: "user" | "assistant"; text: string }[] = [];
        for (const r of rows) {
            const role = r.role === "ASSISTANT" ? ("assistant" as const) : ("user" as const);
            const text = r.role === "SYSTEM" ? `(Note from the app: ${r.text})` : r.text;
            const last = list.at(-1);
            if (last?.role === role) last.text += `\n${text}`;
            else if (list.length || role === "user") list.push({ role, text });
        }
        return list;
    }
}

// CompanySetting row written only by the Super Admin portal (not a key of the settings registry: the company can't change it)
export const PLATFORM_KEY_SETTING = "platform.assistant";

const ids = (person: Person) => person.homes.map((h) => h.residentId);

// The tool's zod schema as JSON Schema, without the parts the API doesn't need
function schemaOf(tool: ResidentTool): Record<string, unknown> {
    const { $schema: _s, ...schema } = z.toJSONSchema(tool.input, { io: "input" }) as Record<string, unknown>;
    return schema;
}
