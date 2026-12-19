/**
 * File: src/integrations/whatsapp/whatsapp-provider.ts
 * Purpose: What the WhatsApp module needs from the outside (Step 44). Two implementations, chosen by the company's setting: MetaCloudProvider
 *          (WhatsApp Cloud API) and FakeWhatsAppProvider (development and tests, no network).
 */
export type WhatsAppAccount = { phoneNumberId: string; accessToken: string };
export type ReplyButton = { id: string; title: string }; // title: at most 20 characters (WhatsApp's limit)

export type OutMessage =
    | { kind: "text"; text: string }
    | { kind: "buttons"; text: string; buttons: ReplyButton[] } // at most 3
    | { kind: "template"; name: string; language: string; values: string[] }; // the only kind allowed outside the 24-hour window

// permanent = trying again won't help (wrong number, template not approved…)
export type SendResult = { status: "sent"; metaId: string } | { status: "error"; error: string; permanent: boolean };

export interface WhatsAppProvider {
    // Never throws. to = "+97455123456"
    send(account: WhatsAppAccount, to: string, message: OutMessage): Promise<SendResult>;
    // A picture somebody sent; null = it can't be read (any more)
    media(account: WhatsAppAccount, mediaId: string): Promise<Buffer | null>;
}
