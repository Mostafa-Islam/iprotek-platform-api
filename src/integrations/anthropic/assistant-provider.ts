/**
 * File: src/integrations/anthropic/assistant-provider.ts
 * Purpose: What the assistant needs from a language model (Step 44), without knowing which one: a conversation that answers in turns. Two
 *          implementations, chosen by the company's setting: AnthropicProvider (real) and FakeProvider (development and tests, no network).
 */
export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };
export type ToolCall = { id: string; name: string; input: unknown };
export type ToolAnswer = { id: string; content: string; isError?: boolean };
export type Usage = { inputTokens: number; outputTokens: number; cacheReadTokens: number };

// end = the answer is complete · tools = run the calls and continue · stopped = refused, cut off or failed: show the fixed text
export type Turn = { status: "end" | "tools" | "stopped"; text: string; calls: ToolCall[]; usage: Usage; reason?: string };

export type ChatRequest = {
    apiKey: string;
    model: string;
    rules: string; // fixed for the company → cached by the provider
    facts: string; // about this resident and today → after the cached part
    tools: ToolSpec[];
    history: { role: "user" | "assistant"; text: string }[]; // ends with the new message
    onText: (delta: string) => void;
    signal?: AbortSignal;
};

export interface Chat {
    // answers = the results of the last turn's calls (none on the first turn). Never throws: a failure is a "stopped" turn
    next(answers?: ToolAnswer[]): Promise<Turn>;
}

export interface AssistantProvider {
    start(request: ChatRequest): Chat;
}

export const NO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
