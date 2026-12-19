/**
 * File: src/resident-tools/resident-tools.ts
 * Purpose: What a chat (AI assistant, WhatsApp) may do for a RESIDENT (CORE, Step 44; same idea as ModuleLinks): each module registers its
 *          tools when it starts, the assistant and WhatsApp use them without importing the module.
 *          SAFETY — the rules live here, in pure tested code (resident-tools.spec.ts):
 *          - a tool gets its ToolContext from the SERVER (login or matched phone). No tool has a resident id among its inputs, and
 *            unknown inputs are dropped, so a model can't ask for somebody else's data
 *          - toolsFor(): nobody living in a unit now (moved out) → NO tools; the company's modules and the login's permissions decide the rest
 *          - chooseHome(): a resident with two units may name one of THEIR units, nothing else
 *          - an "action" tool only PREPARES (checks + details for the confirm card, built by the server); execute() runs after the resident
 *            confirmed, with a fresh context
 *          - what a tool returns is data for the model, never instructions (asData in the assistant)
 */
import { Injectable } from "@nestjs/common";
import type { z } from "zod";
import type { ResidentHome } from "../residents/resident-home.js";

export type ToolContext = {
    companyCode: string;
    companyId: string;
    channel: "APP" | "WHATSAPP";
    homes: ResidentHome[]; // the units this person lives in NOW; [] = moved out
    userId: string | null; // their login; null = known only by phone
    permissions: string[] | null; // of that login; null = no login
    showAmounts: boolean; // company setting: may it tell residents their own amounts?
    timeZone: string;
    today: string; // "YYYY-MM-DD", company time zone
    photo?: { fileName: string; storedName: string; mimeType: string; size: number }; // a picture sent on WhatsApp, already stored
};

// One line of the confirm card. label = a key the app translates; value = text made by the server
export type DetailLabel = "type" | "title" | "description" | "place" | "facility" | "service" | "date" | "time" | "guests" | "price" | "note" | "plate" | "parking";
export type Detail = { label: DetailLabel; value: string };

type Base<I> = {
    name: string; // snake_case, unique
    description: string; // for the model
    module?: string; // sellable module; undefined = core
    permission?: string; // needed by a login (a person known only by phone has none to check)
    needsLogin?: boolean; // works only with the resident's own login
    input: z.ZodType<I>;
};
export type ReadTool<I = any> = Base<I> & { kind: "read"; run(ctx: ToolContext, input: I): Promise<unknown> };
export type ActionTool<I = any, P = any> = Base<I> & {
    kind: "action";
    // problem = told to the resident in the chat, nothing is prepared
    prepare(ctx: ToolContext, input: I): Promise<{ problem: string } | { payload: P; details: Detail[] }>;
    execute(ctx: ToolContext, payload: P): Promise<{ id: string; code: string }>;
};
export type ResidentTool = ReadTool | ActionTool;

// ---------- Pure rules ----------

export function toolsFor<T extends Pick<ResidentTool, "name" | "module" | "permission" | "needsLogin">>(all: T[], ctx: Pick<ToolContext, "homes" | "userId" | "permissions">, modules: string[]): T[] {
    if (ctx.homes.length === 0) return [];
    const may = (p: string) => ctx.permissions === null || ctx.permissions.includes("*") || ctx.permissions.includes(p);
    return all
        .filter((t) => (!t.module || modules.includes(t.module)) && (!t.needsLogin || ctx.userId !== null) && (!t.permission || may(t.permission)))
        .sort((a, b) => a.name.localeCompare(b.name)); // a stable order keeps the model's prompt cache
}

// The unit an action is for: the only one, or the one named by its number. Never a unit that isn't theirs
export function chooseHome(homes: ResidentHome[], unitNumber: string | undefined): { home: ResidentHome } | { problem: string } {
    if (homes.length === 0) return { problem: "This person doesn't live in a unit now" };
    const own = homes.map((h) => h.unitNumber).join(", ");
    if (!unitNumber?.trim()) return homes.length === 1 ? { home: homes[0] } : { problem: `Ask which unit it is for: ${own}` };
    const wanted = unitNumber.trim().toLowerCase();
    const home = homes.find((h) => h.unitNumber.toLowerCase() === wanted);
    return home ? { home } : { problem: `That isn't one of this person's units. Their units: ${own}` };
}

@Injectable()
export class ResidentToolRegistry {
    private readonly tools = new Map<string, ResidentTool>();

    register(...tools: ResidentTool[]) {
        for (const tool of tools) {
            if (this.tools.has(tool.name)) throw new Error(`Resident tool "${tool.name}" is registered twice`);
            this.tools.set(tool.name, tool);
        }
    }

    available(ctx: ToolContext, modules: string[]): ResidentTool[] {
        return toolsFor([...this.tools.values()], ctx, modules);
    }
}
