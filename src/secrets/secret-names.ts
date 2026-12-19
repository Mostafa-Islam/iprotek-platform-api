/**
 * File: src/secrets/secret-names.ts
 * Purpose: Every key of an external service a company can store (CORE, Step 44) — DATA, like the settings registry: "module" = the
 *          sellable module it belongs to (no module code is imported).
 */
export const SECRETS = {
    "assistant.apiKey": { label: "Anthropic API key", module: "assistant" },
    "whatsapp.accessToken": { label: "WhatsApp access token", module: "whatsapp" },
    "whatsapp.appSecret": { label: "Meta app secret", module: "whatsapp" },
    "whatsapp.verifyToken": { label: "Webhook verify token", module: "whatsapp" },
} as const;

export type SecretName = keyof typeof SECRETS;
export const isSecretName = (name: string): name is SecretName => Object.hasOwn(SECRETS, name);

// Module of a name in the URL (unknown → undefined: the service answers 404)
export const secretModule = (name: string): string | undefined => (isSecretName(name) ? SECRETS[name].module : undefined);

// What the browser may know. needs-reentry = stored, but INTEGRATIONS_KEY is missing or was changed
export type SecretStatus = "set" | "not-set" | "needs-reentry";
