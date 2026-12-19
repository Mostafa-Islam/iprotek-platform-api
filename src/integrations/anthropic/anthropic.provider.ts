/**
 * File: src/integrations/anthropic/anthropic.provider.ts
 * Purpose: Claude through the official SDK (Step 44). One Chat = one answer to the resident, with as many tool turns as needed.
 *          - streaming; low effort (short chat answers); the rules and tools are cached, the resident's facts come after them
 *          - the model's own turns go back unchanged (they can hold thinking blocks)
 *          - a refusal, a cut-off or an API error becomes a "stopped" turn: never thrown, never shown as it is. Only the kind of error is
 *            logged — no message text, no key
 *          - Opus / Sonnet: the API may answer a declined request with its fallback model (Haiku has no server-side fallback)
 */
import { Injectable, Logger } from "@nestjs/common";
import Anthropic from "@anthropic-ai/sdk";
import { NO_USAGE, type AssistantProvider, type Chat, type ChatRequest, type ToolAnswer, type Turn } from "./assistant-provider.js";

const MAX_TOKENS = 8_000; // thinking counts too
const TIMEOUT_MS = 60_000;

@Injectable()
export class AnthropicProvider implements AssistantProvider {
    private readonly logger = new Logger("Assistant");

    start(request: ChatRequest): Chat {
        // Always the company's (or platform's) key given here — never a credential found in the environment
        const client = new Anthropic({ apiKey: request.apiKey, authToken: null, timeout: TIMEOUT_MS, maxRetries: 1 });
        const messages: Anthropic.Beta.BetaMessageParam[] = request.history.map((m) => ({ role: m.role, content: m.text }));
        const withFallback = !request.model.startsWith("claude-haiku");

        return {
            next: async (answers?: ToolAnswer[]): Promise<Turn> => {
                if (answers?.length) messages.push({ role: "user", content: answers.map((a) => ({ type: "tool_result" as const, tool_use_id: a.id, content: a.content, is_error: a.isError ?? false })) });
                try {
                    const stream = client.beta.messages.stream(
                        {
                            model: request.model,
                            max_tokens: MAX_TOKENS,
                            output_config: { effort: "low" },
                            system: [
                                { type: "text", text: request.rules, cache_control: { type: "ephemeral" } },
                                { type: "text", text: request.facts },
                            ],
                            tools: request.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema })),
                            messages,
                            ...(withFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
                        },
                        { signal: request.signal },
                    );
                    stream.on("text", request.onText);
                    const message = await stream.finalMessage();
                    messages.push({ role: "assistant", content: message.content });
                    const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
                    const calls = message.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : []));
                    const usage = { inputTokens: message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0), outputTokens: message.usage.output_tokens, cacheReadTokens: message.usage.cache_read_input_tokens ?? 0 };
                    if (message.stop_reason === "tool_use" && calls.length) return { status: "tools", text, calls, usage };
                    if (message.stop_reason === "end_turn" || message.stop_reason === "stop_sequence") return { status: "end", text, calls: [], usage };
                    this.logger.warn(`Stopped: ${message.stop_reason}`);
                    return { status: "stopped", text: "", calls: [], usage, reason: message.stop_reason ?? "unknown" };
                } catch (e) {
                    const reason = kindOf(e);
                    if (reason !== "aborted") this.logger.error(`The provider failed: ${reason}`);
                    return { status: "stopped", text: "", calls: [], usage: NO_USAGE, reason };
                }
            },
        };
    }
}

// Most specific first; only the kind goes into the log
function kindOf(e: unknown): string {
    if (e instanceof Anthropic.APIUserAbortError) return "aborted";
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return "the API key is not accepted";
    if (e instanceof Anthropic.NotFoundError) return "unknown model";
    if (e instanceof Anthropic.RateLimitError) return "rate limit";
    if (e instanceof Anthropic.APIConnectionError) return "no connection";
    if (e instanceof Anthropic.APIError) return `status ${e.status}`;
    return "unexpected error";
}
