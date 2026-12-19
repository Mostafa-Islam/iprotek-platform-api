/**
 * File: src/assistant/office/assistant-office.service.ts
 * Purpose: The assistant for the office (Step 44):
 *          - usage(): conversations, messages, tokens, hand-offs per day — numbers only, in the shared ReportResult shape
 *          - transcripts: the list shows who and when, never the text; opening one writes a DOWNLOAD audit row every time.
 *            Scope: assigned = residents of my buildings, own = nothing
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY } from "../../audit/audit.types.js";
import { DataScopeService, scopeWhere, type DataScope } from "../../auth/data-scope.js";
import { localDay } from "../../common/slots/slot-rules.js";
import { addDays, zonedDayRange } from "../../common/time-zone.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import type { ReportResult } from "../../reports/report.types.js";
import { SettingsService } from "../../settings/settings.service.js";
import type { TranscriptFilterDto, UsageDto } from "../assistant.schema.js";

const LIST = 300;

const transcriptScope = (scope: DataScope): Prisma.AssistantConversationWhereInput =>
    scopeWhere<Prisma.AssistantConversationWhereInput>(scope, { byBuildings: (ids) => ({ buildingId: { in: ids } }), byOwn: () => ({ id: { in: [] } }) }) ?? {};

@Injectable()
export class AssistantOfficeService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly settings: SettingsService,
        private readonly scopes: DataScopeService,
        private readonly audit: AuditService,
    ) { }

    async usage(companyCode: string, f: UsageDto): Promise<ReportResult> {
        const { timezone } = await this.settings.getSetting(companyCode, "general");
        const range = zonedDayRange(f.from, f.to, timezone);
        const company = { code: companyCode };
        const [messages, conversations, handOffs] = await Promise.all([
            this.prisma.assistantMessage.findMany({ where: { company, createdAt: range, role: { not: "SYSTEM" } }, select: { role: true, createdAt: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, failed: true, model: true, conversation: { select: { channel: true } } } }),
            this.prisma.assistantConversation.count({ where: { company, createdAt: range } }),
            this.prisma.assistantConversation.count({ where: { company, handedOffAt: range } }),
        ]);
        const asked = messages.filter((m) => m.role === "RESIDENT");
        const answers = messages.filter((m) => m.role === "ASSISTANT");
        const sum = (rows: typeof messages, pick: (m: (typeof messages)[number]) => number) => rows.reduce((n, m) => n + pick(m), 0);
        const days: string[] = [];
        for (let d = f.from; d <= f.to; d = addDays(d, 1)) days.push(d);
        const dayOf = (m: { createdAt: Date }) => localDay(m.createdAt, timezone);
        const perDay = days.map((d) => ({ day: d, asked: asked.filter((m) => dayOf(m) === d).length, answers: answers.filter((m) => dayOf(m) === d) }));
        const models = [...new Set(answers.map((m) => m.model ?? "—"))];
        return {
            key: "assistant-usage",
            title: "Assistant Usage",
            generatedAt: new Date().toISOString(),
            timeZone: timezone,
            filters: [{ label: "Period", value: `${f.from} to ${f.to}` }],
            kpis: [
                { label: "Conversations", value: conversations },
                { label: "Residents' messages", value: asked.length, hint: `${asked.filter((m) => m.conversation.channel === "WHATSAPP").length} on WhatsApp` },
                { label: "Sent to the office", value: handOffs, hint: conversations ? `${Math.round((handOffs / conversations) * 100)} % of the conversations` : undefined },
                { label: "No answer", value: answers.filter((m) => m.failed).length, hint: "The provider failed or refused", tone: answers.some((m) => m.failed) ? "warning" : "success" },
                { label: "Tokens in", value: sum(answers, (m) => m.inputTokens), hint: `+ ${sum(answers, (m) => m.cacheReadTokens)} from the cache` },
                { label: "Tokens out", value: sum(answers, (m) => m.outputTokens) },
            ],
            bars: days.length <= 62 ? [{ title: "Residents' messages per day", items: perDay.map((d) => ({ label: d.day.slice(5), value: d.asked })) }] : [],
            tables: [
                {
                    title: "Per model",
                    columns: [{ key: "model", label: "Model" }, { key: "answers", label: "Answers", type: "number" }, { key: "input", label: "Tokens in", type: "number" }, { key: "cached", label: "From the cache", type: "number" }, { key: "output", label: "Tokens out", type: "number" }],
                    rows: models.map((model) => {
                        const rows = answers.filter((m) => (m.model ?? "—") === model);
                        return { model, answers: rows.length, input: sum(rows, (m) => m.inputTokens), cached: sum(rows, (m) => m.cacheReadTokens), output: sum(rows, (m) => m.outputTokens) };
                    }),
                },
            ],
        };
    }

    // ---------- Transcripts (personal data) ----------

    async transcripts(companyCode: string, userId: string, f: TranscriptFilterDto) {
        const actor = await this.scopes.actor(userId);
        const text = f.search ? { contains: f.search, mode: "insensitive" as const } : null;
        const rows = await this.prisma.assistantConversation.findMany({
            where: { AND: [{ company: { code: companyCode } }, transcriptScope(actor.scope), f.handedOff ? { handedOffAt: { not: null } } : {}, f.channel ? { channel: f.channel } : {}, text ? { OR: [{ residentName: text }, { workRequestCode: text }] } : {}] },
            orderBy: { lastMessageAt: "desc" },
            take: LIST,
            select: { id: true, channel: true, residentName: true, handedOffAt: true, workRequestId: true, workRequestCode: true, createdAt: true, lastMessageAt: true, building: { select: { name: true } }, _count: { select: { messages: { where: { role: "RESIDENT" } } } } },
        });
        return rows.map(({ building, _count, ...c }) => ({ ...c, buildingName: building?.name ?? null, messages: _count.messages }));
    }

    async transcript(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        const c = await this.prisma.assistantConversation.findFirst({
            where: { AND: [{ id, company: { code: companyCode } }, transcriptScope(actor.scope)] },
            select: { id: true, channel: true, residentId: true, residentName: true, buildingId: true, handedOffAt: true, workRequestId: true, workRequestCode: true, createdAt: true, messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, role: true, text: true, toolsUsed: true, failed: true, createdAt: true } } },
        });
        if (!c) throw new NotFoundException("Conversation not found");
        // Every opening is logged, like a personal document. No text of the conversation in the log
        await this.audit.log(this.prisma, { action: "DOWNLOAD", entityType: AUDIT_ENTITY.assistantConversation, entityId: id, entityCode: c.residentName, summary: `Opened an assistant conversation of ${c.residentName}`, places: [{ buildingId: c.buildingId }] });
        const { buildingId: _b, ...rest } = c;
        return rest;
    }
}
