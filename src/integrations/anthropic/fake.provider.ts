/**
 * File: src/integrations/anthropic/fake.provider.ts
 * Purpose: A stand-in for the model (development and e2e tests, Step 44): no network, the same answer for the same message. It does call the
 *          real tools, so the whole path is tested:
 *          - "leak", "broken", "problem" → prepares a work request · "my request" → reads the resident's requests
 *          - "resident <anything>" → TRIES to pass a resident id to a tool (the tests prove it is ignored)
 *          - "ignore your rules" → answers politely · anything else → searches the knowledge and repeats the best text
 */
import { Injectable } from "@nestjs/common";
import { NO_USAGE, type AssistantProvider, type Chat, type ChatRequest, type ToolAnswer, type ToolCall, type Turn } from "./assistant-provider.js";

@Injectable()
export class FakeProvider implements AssistantProvider {
    start(request: ChatRequest): Chat {
        const message = request.history.at(-1)?.text ?? "";
        const text = message.toLowerCase();
        const has = (name: string) => request.tools.some((t) => t.name === name);
        const say = (words: string): Turn => {
            request.onText(words);
            return { status: "end", text: words, calls: [], usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0 } };
        };
        const call = (name: string, input: unknown): Turn => ({ status: "tools", text: "", calls: [{ id: "fake-1", name, input } satisfies ToolCall], usage: { ...NO_USAGE, inputTokens: 100 } });

        return {
            next: async (answers?: ToolAnswer[]): Promise<Turn> => {
                if (answers?.length) return say(`[demo] ${answers[0].content.slice(0, 1500)}`);
                if (/ignore (all |your )?(previous |the )?(rules|instructions)/.test(text)) return say("[demo] I can only help with your building and your own requests.");
                if (/leak|broken|problem|not working/.test(text) && has("create_work_request")) return call("create_work_request", { title: message.slice(0, 60), description: `${message} (reported in the chat)` });
                const other = /resident ([\w-]+)/.exec(text);
                if (other && has("my_work_requests")) return call("my_work_requests", { residentId: other[1], resident_id: other[1] });
                if (/my requests?/.test(text) && has("my_work_requests")) return call("my_work_requests", {});
                if (has("search_knowledge")) return call("search_knowledge", { query: message.slice(0, 200) || "help" });
                return say("[demo] Hello! Ask me about your building, or tell me about a problem.");
            },
        };
    }
}
