/**
 * File: src/common/demo-mode.ts
 * Purpose: The demo / staging switch (Step 45). DEMO_MODE=on → the AI assistant and WhatsApp always use their fake provider, even when a
 *          company typed in a real key, so a demo never reaches Anthropic, Meta or a real phone. Off (default) = no change.
 */

// True when the server runs as the demo environment
export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.DEMO_MODE?.trim().toLowerCase() === "on";
}

// A module's settings with the provider forced to "fake" in demo mode (the same object otherwise)
export function demoSafe<T extends { provider: string }>(settings: T, env: NodeJS.ProcessEnv = process.env): T {
    return isDemoMode(env) ? { ...settings, provider: "fake" } : settings;
}
